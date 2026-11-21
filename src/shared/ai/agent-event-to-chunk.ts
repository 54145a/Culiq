import type { AgentEvent } from "../agent/types";
import type { ImageContent } from "./types";

// Unique per event so the SDK's (type, id) merge cannot collapse distinct
// API calls into one badge.
let usageSeq = 0;

// Unique per output piece so the SDK's (type, id) merge cannot collapse
// distinct outputs into one part.
let outputSeq = 0;

// Bridge args are only known at bridge_execution_start; the end event
// carries just the result. Buffer them so the merged data-bridge part
// ends up with arguments and result together.
const bridgeArgs = new Map<string, unknown[]>();

/**
 * Maps an AgentEvent (from the background service worker) to a UIMessageChunk
 * that can be consumed by the AI SDK's useChat hook via processUIMessageStream.
 */
export function agentEventToChunk(event: AgentEvent): Record<string, unknown> | Record<string, unknown>[] | null {
	switch (event.type) {
		case "agent_start":
			return { type: "start" };

		// message_start/message_end are LLM-internal boundaries. They must NOT map
		// to UI-stream `start`: the agent loop emits them for every tool result
		// too, and a mid-run `start` makes the SDK open a new UIMessage, copying
		// already-completed tool parts into it (duplicate cards). Step boundaries
		// are expressed solely via turn_start/turn_end below.
		case "message_start":
			return null;

		case "message_update": {
			const delta = event.delta;
			if (delta.kind === "text") {
				if (!delta.text) return null;
				return { type: "text-delta", delta: delta.text, id: String(delta.contentIndex) };
			}
			if (delta.kind === "reasoning") {
				return {
					type: "reasoning-delta",
					id: delta.id,
					delta: delta.text,
					...(delta.signature ? { providerMetadata: { anthropic: { signature: delta.signature } } } : {}),
				};
			}
			return null;
		}

		case "message_end":
			return null;

		case "tool_execution_start": {
			const inputJson = JSON.stringify(event.args);
			return [
				{ type: "tool-input-start", toolCallId: event.toolCallId, toolName: event.toolName },
				{ type: "tool-input-delta", toolCallId: event.toolCallId, inputTextDelta: inputJson },
				{ type: "tool-input-available", toolCallId: event.toolCallId, toolName: event.toolName, input: event.args },
			];
		}

		case "tool_execution_end": {
			const text = event.result.content
				.filter((c) => c.type === "text")
				.map((c) => c.text)
				.join("\n");
			if (event.isError) {
				return {
					type: "tool-output-error",
					toolCallId: event.toolCallId,
					errorText: text,
				};
			}
			// A screenshot carries an image block; the panel renders `{ text, images }`,
			// so hand it that shape instead of flattening to text and dropping the image.
			const images = event.result.content
				.filter((c): c is ImageContent => c.type === "image")
				.map((c) => ({ mediaType: c.mediaType, data: c.data }));
			return {
				type: "tool-output-available",
				toolCallId: event.toolCallId,
				output: images.length > 0 ? { text, images } : text,
			};
		}

		case "tool_output":
			return {
				type: "data-output",
				id: `output-${++outputSeq}`,
				data: {
					source: { kind: "tool", name: event.toolName, toolCallId: event.toolCallId },
					time: event.time,
					text: event.text,
					...(event.images && event.images.length > 0 ? { images: event.images } : {}),
					...(event.isError ? { isError: true } : {}),
				},
			};

		case "tab_changed":
			return {
				type: "data-output",
				id: `output-${++outputSeq}`,
				data: {
					source: { kind: "system" },
					time: event.time,
					line: event.line,
					tab: {
						transition: event.transition,
						tabId: event.tabId,
						...(event.url ? { url: event.url } : {}),
						...(event.previousTabId !== undefined ? { previousTabId: event.previousTabId } : {}),
						...(event.fromUrl ? { fromUrl: event.fromUrl } : {}),
						...(event.toUrl ? { toUrl: event.toUrl } : {}),
					},
				},
			};

		case "bridge_execution_start": {
			bridgeArgs.set(event.toolCallId, event.args);
			return {
				type: "data-bridge",
				id: event.toolCallId,
				data: { name: event.toolName, arguments: event.args },
			};
		}

		case "bridge_execution_end": {
			const args = bridgeArgs.get(event.toolCallId);
			bridgeArgs.delete(event.toolCallId);
			const text = event.result.content
				.filter((c) => c.type === "text")
				.map((c) => c.text)
				.join("\n");
			return {
				type: "data-bridge",
				id: event.toolCallId,
				data: { name: event.toolName, arguments: args ?? [], result: text, isError: event.isError },
			};
		}

		case "turn_start":
			return { type: "start-step" };

		case "turn_end":
			return { type: "finish-step" };

		case "context_sent":
			return {
				type: "data-context",
				id: "context",
				data: event.text,
			};

		case "context_compressed":
			return {
				type: "data-compress",
				id: "compress",
				data: event.summary,
			};

		case "message_usage":
			return {
				type: "data-usage",
				id: `usage-${++usageSeq}`,
				data: {
					input: event.usage.inputTokens,
					output: event.usage.outputTokens,
					...(event.usage.cacheReadTokens !== undefined ? { cache: event.usage.cacheReadTokens } : {}),
					totalIn: event.cumulative.inputTokens,
					totalOut: event.cumulative.outputTokens,
					...(event.cumulative.cacheReadTokens !== undefined ? { totalCache: event.cumulative.cacheReadTokens } : {}),
				},
			};

		case "agent_end": {
			const finishReason = event.stopReason === "aborted"
				? "abort"
				: event.stopReason === "max_turns"
					? "max-steps"
					: event.stopReason === "error"
						? "error"
						: "stop";
			if (event.stopReason === "error" && event.errorMessage) {
				return [
					{ type: "data-error", id: "error", data: event.errorMessage },
					{ type: "finish", finishReason },
				];
			}
			if (event.stopReason === "max_turns") {
				return [
					{ type: "text-start", id: "max-turns" },
					{ type: "text-delta", delta: "Reached max turns. Send another message to continue.", id: "max-turns" },
					{ type: "finish", finishReason },
				];
			}
			return { type: "finish", finishReason };
		}

		default:
			return null;
	}
}
