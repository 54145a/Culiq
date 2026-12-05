import { estimateTokenCount, sliceByTokens } from "tokenx";
import { streamSimple } from "../ai";
import { pruneOldImages } from "../ai/history";
import { estimateImageTokens } from "../ai/image-tokens";
import type { AssistantMessage, ImageContent, Message, ModelUsage, ToolCallContent, ToolResultContent, ToolResultMessage, UserMessage } from "../ai/types";
import type { AgentContext, AgentEventSink, AgentLoopConfig, AgentTool, ToolOutput } from "./types";
import { toolToLlmSpec } from "./types";

function publicToolResult(message: ToolResultMessage): ToolResultMessage {
	return {
		...message,
		content: message.content.filter((block) => block.type === "text"),
	};
}

function publicMessages(messages: Message[]): Message[] {
	return messages.map((message) => (message.role === "toolResult" ? publicToolResult(message) : message));
}

/** One emitted output inside a tool's execution window, in emit order. */
interface OutputRecord {
	time: number;
	text: string;
	images?: ImageContent[];
}

function projectOutputs(outputs: OutputRecord[]): ToolResultContent[] {
	const content: ToolResultContent[] = [];
	for (const out of outputs) {
		if (out.text) content.push({ type: "text", text: out.text });
		for (const image of out.images ?? []) content.push(image);
	}
	return content;
}

export async function runAgentLoop(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal?: AbortSignal,
	/** Optional send-time context (e.g. open tabs / current page) surfaced to the UI as a "Context sent" card. */
	contextSent?: string,
): Promise<void> {
	emit({ type: "agent_start" });
	// Emit after agent_start so the message body already exists; a data part
	// arriving before the message starts is dropped by the streaming SDK.
	if (contextSent) emit({ type: "context_sent", text: contextSent });

	const maxTurns = config.maxTurns;
	let turnIndex = 0;
	const cumulative = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };

	while (true) {
		if (signal?.aborted) {
			emit({ type: "agent_end", messages: publicMessages(context.messages), stopReason: "aborted" });
			return;
		}
		if (maxTurns !== undefined && turnIndex >= maxTurns) {
			emit({ type: "agent_end", messages: publicMessages(context.messages), stopReason: "max_turns" });
			return;
		}

		emit({ type: "turn_start", turnIndex });

		const summary = await maybeCompressContext(context, config, signal);
		if (summary) emit({ type: "context_compressed", summary });

		// Project queued system outputs (tab changes) into the provider stream
		// before the request: they append to the previous turn's last tool
		// result. With no toolResult yet the lines stay queued for the next turn,
		// so the queue is only dropped after the append actually happened.
		const pendingOutput = config.flushOutput?.();
		if (pendingOutput) {
			const last = context.messages[context.messages.length - 1];
			if (last?.role === "toolResult") {
				last.content.push({ type: "text", text: pendingOutput.text });
				pendingOutput.commit();
			}
		}

		const assistantMessage = await streamAssistantResponse(context, config, emit, signal, cumulative);
		context.messages.push(assistantMessage);
		emit({ type: "message_end", message: assistantMessage });

		if (assistantMessage.stopReason === "error" || assistantMessage.stopReason === "aborted") {
			emit({ type: "turn_end", assistantMessage, toolResults: [] });
			emit({
				type: "agent_end",
				messages: publicMessages(context.messages),
				stopReason: assistantMessage.stopReason === "aborted" ? "aborted" : "error",
				errorMessage: assistantMessage.errorMessage,
			});
			return;
		}

		const toolCalls = assistantMessage.content.filter((c): c is ToolCallContent => c.type === "toolCall");
		const toolResults: ToolResultMessage[] = [];

		if (toolCalls.length > 0) {
			const hasSequential = toolCalls.some(
				(tc) => context.tools.find((t) => t.name === tc.name)?.executionMode === "sequential",
			);
			const results = hasSequential
				? await executeSequential(context.tools, toolCalls, emit, signal)
				: await executeParallel(context.tools, toolCalls, emit, signal);
			for (const r of results) {
				toolResults.push(r);
				context.messages.push(r);
				const publicResult = publicToolResult(r);
				emit({ type: "message_start", message: publicResult });
				emit({ type: "message_end", message: publicResult });
			}
		}

		emit({ type: "turn_end", assistantMessage, toolResults: toolResults.map(publicToolResult) });

		if (toolCalls.length === 0 || assistantMessage.stopReason !== "toolUse") {
			emit({ type: "agent_end", messages: publicMessages(context.messages), stopReason: "end" });
			return;
		}

		turnIndex++;
	}
}

async function streamAssistantResponse(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal?: AbortSignal,
	cumulative?: Required<ModelUsage>,
): Promise<AssistantMessage> {
	const tools = context.tools.length > 0 ? context.tools.map(toolToLlmSpec) : undefined;

	const stream = streamSimple(
		config.model,
		{
			...(context.systemPrompt ? { systemPrompt: context.systemPrompt } : {}),
			messages: pruneOldImages(context.messages),
			...(tools ? { tools } : {}),
		},
		{
			...(config.maxTokens !== undefined ? { maxTokens: config.maxTokens } : {}),
			...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
			...(config.reasoning ? { reasoning: config.reasoning } : {}),
			...(signal ? { signal } : {}),
			...(config.sessionId ? { headers: { "x-opencode-session": config.sessionId } } : {}),
		},
	);

	let started = false;
	let usageEmitted = false;
	for await (const event of stream) {
		if (event.type === "start") {
			started = true;
			emit({ type: "message_start", message: event.partial });
		} else if (event.type === "text_delta") {
			emit({
				type: "message_update",
				message: event.partial,
				delta: { kind: "text", contentIndex: event.contentIndex, text: event.delta },
			});
		} else if (event.type === "reasoning_delta") {
			emit({
				type: "message_update",
				message: event.partial,
				delta: {
					kind: "reasoning",
					id: event.id,
					text: event.delta,
					...(event.signature ? { signature: event.signature } : {}),
				},
			});
		} else if (event.type === "usage") {
			usageEmitted = true;
			if (cumulative) {
				cumulative.inputTokens += event.usage.inputTokens;
				cumulative.outputTokens += event.usage.outputTokens;
				cumulative.cacheReadTokens += event.usage.cacheReadTokens ?? 0;
			}
			emit({
				type: "message_usage",
				usage: event.usage,
				cumulative: cumulative ?? { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens, cacheReadTokens: event.usage.cacheReadTokens ?? 0 },
			});
		} else if (event.type === "done" || event.type === "error") {
			if (!started) emit({ type: "message_start", message: event.message });
			// Fallback: if usage was set on the message but the usage event was never
			// pushed (e.g. the AI SDK's finish event lacked totalUsage), emit it now.
			if (event.type === "done" && !usageEmitted && event.message.usage && cumulative) {
				cumulative.inputTokens += event.message.usage.inputTokens;
				cumulative.outputTokens += event.message.usage.outputTokens;
				cumulative.cacheReadTokens += event.message.usage.cacheReadTokens ?? 0;
				emit({
					type: "message_usage",
					usage: event.message.usage,
					cumulative,
				});
			}
			return event.message;
		}
	}
	return stream.result();
}

async function executeParallel(
	tools: AgentTool[],
	toolCalls: ToolCallContent[],
	emit: AgentEventSink,
	signal?: AbortSignal,
): Promise<ToolResultMessage[]> {
	const tasks = toolCalls.map((tc) => runToolCall(tools, tc, emit, signal));
	return Promise.all(tasks);
}

async function executeSequential(
	tools: AgentTool[],
	toolCalls: ToolCallContent[],
	emit: AgentEventSink,
	signal?: AbortSignal,
): Promise<ToolResultMessage[]> {
	const out: ToolResultMessage[] = [];
	for (const tc of toolCalls) {
		out.push(await runToolCall(tools, tc, emit, signal));
	}
	return out;
}

async function runToolCall(
	tools: AgentTool[],
	toolCall: ToolCallContent,
	emit: AgentEventSink,
	signal?: AbortSignal,
): Promise<ToolResultMessage> {
	emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments });

	const tool = tools.find((t) => t.name === toolCall.name);
	// Everything the model and the UI see is projected from these outputs; the
	// tool's return value is just a status (plus the legacy content channel).
	const outputs: OutputRecord[] = [];
	const emitOutput = (text: string, images?: ImageContent[], isError?: boolean) => {
		const time = Date.now();
		outputs.push({ time, text, ...(images ? { images } : {}) });
		emit({
			type: "tool_output",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			time,
			text,
			...(images ? { images } : {}),
			...(isError ? { isError: true } : {}),
		});
	};
	const output: ToolOutput = { text: (text, images) => emitOutput(text, images) };

	let isError = false;
	if (!tool) {
		isError = true;
		emitOutput(`Tool not found: ${toolCall.name}`, undefined, true);
	} else {
		try {
			const result = await tool.execute(toolCall.arguments, signal, output);
			isError = result.isError === true;
			// Migration compat: a tool that still returns content instead of
			// emitting gets its blocks converted one-for-one.
			if (outputs.length === 0 || result.isError === true) {
				for (const block of result.content ?? []) {
					if (block.type === "text") emitOutput(block.text, undefined, result.isError);
					else emitOutput("", [block], result.isError);
				}
			}
		} catch (err) {
			isError = true;
			emitOutput(err instanceof Error ? err.message : String(err), undefined, true);
		}
	}

	const content = projectOutputs(outputs);
	emit({
		type: "tool_execution_end",
		toolCallId: toolCall.id,
		toolName: toolCall.name,
		result: { content, isError },
		isError,
	});

	return {
		role: "toolResult",
		toolCallId: toolCall.id,
		content,
		...(isError ? { isError: true } : {}),
	};
}

// ---------------------------------------------------------------------------
// Context compression (hybrid: LLM summary of old turns + recent-turn window)
// ---------------------------------------------------------------------------

const SUMMARY_MAX_TOKENS = 2048;
const SUMMARY_INPUT_TOKEN_CAP = 32000;
const DEFAULT_CONTEXT_WINDOW = 64000;

const SUMMARY_PROMPT = `You are compressing the early part of a browser-agent conversation. The transcript below lists tool interactions and model replies from a session that drives a browser on behalf of a user.

Write a concise, information-dense summary that preserves:
- The user's original goal and any later instructions that still apply.
- Every meaningful action taken: URLs opened, content read, elements clicked, text typed, JavaScript evaluated, and notable results.
- Key facts about the pages visited (structure, values, state) that may still matter.
- Any errors encountered and what was learned.
- Any unresolved or in-progress threads the agent should continue.

Omit per-turn filler and repeated narration. Do not add commentary or markdown. Output only the summary text.`;

function resolveContextWindow(override?: number, providerWindow?: number): number {
	if (override !== undefined && override > 0) return override;
	if (providerWindow !== undefined && providerWindow > 0) return providerWindow;
	return DEFAULT_CONTEXT_WINDOW;
}

function estimateMessagesTokens(messages: Message[]): number {
	let sum = 0;
	for (const m of messages) {
		if (m.role === "user") {
			sum +=
				typeof m.content === "string"
					? estimateTokenCount(m.content)
					: m.content.reduce((s, c) => s + (c.type === "text" ? estimateTokenCount(c.text) : estimateImageTokens(c)), 0);
		} else if (m.role === "assistant") {
			for (const c of m.content) {
				if (c.type === "text") sum += estimateTokenCount(c.text);
				else if (c.type === "thinking") sum += estimateTokenCount(c.thinking);
				else if (c.type === "toolCall") sum += estimateTokenCount(JSON.stringify(c.arguments));
			}
		} else if (m.role === "toolResult") {
			for (const c of m.content) {
				sum += c.type === "text" ? estimateTokenCount(c.text) : estimateImageTokens(c);
			}
		}
	}
	return sum;
}

function estimateContextTokens(context: Pick<AgentContext, "systemPrompt" | "tools" | "messages">): number {
	let total = 0;
	if (context.systemPrompt) total += estimateTokenCount(context.systemPrompt);
	for (const tool of context.tools) total += estimateTokenCount(JSON.stringify(toolToLlmSpec(tool)));
	return total + estimateMessagesTokens(context.messages);
}

function splitTurns(messages: Message[]): { turns: Message[][]; tail: Message[] } {
	const turns: Message[][] = [];
	let current: Message[] = [];
	for (const m of messages) {
		if (m.role === "user") {
			if (current.length > 0) turns.push(current);
			current = [m];
		} else {
			current.push(m);
		}
	}
	if (current.length === 0) return { turns, tail: [] };
	if (current[0].role === "user") {
		turns.push(current);
		return { turns, tail: [] };
	}
	return { turns, tail: current };
}

function messageToPlainText(m: Message): string {
	if (m.role === "user") {
		return typeof m.content === "string"
			? m.content
			: m.content
					.filter((c) => c.type === "text")
					.map((c) => c.text)
					.join("\n");
	}
	if (m.role === "assistant") {
		const parts: string[] = [];
		for (const c of m.content) {
			if (c.type === "text") parts.push(c.text);
			else if (c.type === "toolCall") parts.push(`[tool_call] ${c.name}(${JSON.stringify(c.arguments)})`);
		}
		return parts.join("\n");
	}
	if (m.role === "toolResult") {
		return m.content
			.filter((c) => c.type === "text")
			.map((c) => c.text)
			.join("\n");
	}
	return "";
}

async function summarizeTurns(turns: Message[][], config: AgentLoopConfig, signal?: AbortSignal): Promise<string> {
	const text = turns.flat().map(messageToPlainText).filter(Boolean).join("\n");
	if (text.length === 0) return "";
	const capped = sliceByTokens(text, 0, SUMMARY_INPUT_TOKEN_CAP);

	const stream = streamSimple(
		config.model,
		{
			systemPrompt: SUMMARY_PROMPT,
			messages: [{ role: "user", content: capped }],
		},
		{
			maxTokens: SUMMARY_MAX_TOKENS,
			...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
			...(signal ? { signal } : {}),
			...(config.sessionId ? { headers: { "x-opencode-session": config.sessionId } } : {}),
		},
	);

	let out = "";
	for await (const event of stream) {
		if (event.type === "text_delta") out += event.delta;
		else if (event.type === "error") return "";
	}
	return out.trim();
}

async function maybeCompressContext(
	context: AgentContext,
	config: AgentLoopConfig,
	signal?: AbortSignal,
): Promise<string | null> {
	const cm = config.contextManagement;
	if (!cm?.enabled || context.messages.length < 2) return null;

	const beforeTokens = estimateContextTokens(context);
	const window = resolveContextWindow(cm.windowOverride, config.contextWindow);
	const threshold = Math.floor(window * cm.thresholdRatio);
	if (beforeTokens <= threshold) return null;

	const { turns, tail } = splitTurns(context.messages);
	if (turns.length <= 1) return null;

	let keep = Math.min(cm.keepTurns, turns.length);
	while (keep > 1) {
		const kept = turns.slice(-keep).flat();
		if (estimateContextTokens({ ...context, messages: [...kept, ...tail] }) <= threshold) break;
		keep--;
	}

	const oldTurns = turns.slice(0, -keep);
	if (oldTurns.length === 0) return null;

	const summary = await summarizeTurns(oldTurns, config, signal);
	if (!summary) return null;

	// A provider-valid history must open with a user turn (Anthropic rejects an
	// assistant-first history, and every provider would read the summary as its
	// own earlier answer). Phrase it as context the model was handed, not as a
	// fresh instruction.
	const summaryMessage: UserMessage = {
		role: "user",
		content: [
			{
				type: "text",
				text: `[Summarized context from earlier in this conversation — background only, not a new request]\n\n${summary}`,
			},
		],
	};

	const kept = turns.slice(-keep).flat();
	context.messages = [summaryMessage, ...kept, ...tail];

	return summary;
}
