import { getSystemPrompt } from "@shared/agent/system-prompt";
import { runSubagent } from "@shared/agent/subagent";
import type { AgentEventSink, AgentTool } from "@shared/agent/types";
import { getTools } from "./tool-registry";
import { defineTool } from "@shared/agent/tools/catalog";

/**
 * The model id the current turn runs with, keyed by the turn's AbortSignal —
 * same pattern as the sandbox per-turn context. Used when no explicit
 * sub-agent model is configured.
 */
const turnModels = new WeakMap<AbortSignal, string>();

export function setSubtaskTurnModel(signal: AbortSignal, modelId: string): void {
	turnModels.set(signal, modelId);
}

/**
 * The main turn's event sink, keyed the same way. The sub-agent's event stream
 * is forwarded into the main conversation, but tools only see `ToolOutput` —
 * not the raw event sink — so the sink travels through this registry instead
 * of the execute() parameter.
 */
const turnSinks = new WeakMap<AbortSignal, AgentEventSink>();

export function setSubtaskTurnSink(signal: AbortSignal, emit: AgentEventSink): void {
	turnSinks.set(signal, emit);
}

export const subtaskTool: AgentTool = defineTool("subtask", {
	parameters: {
		type: "object",
		properties: {
			task: {
				type: "string",
				description:
					"A self-contained instruction for the sub-agent. Should be specific and include any relevant context (e.g. 'read the page and list all form elements', 'click the login button and report what happens').",
			},
			maxTurns: {
				type: "number",
				description: "Maximum tool-calling turns the sub-agent may execute. Default 5.",
			},
		},
		required: ["task"],
		additionalProperties: false,
	},
	executionMode: "sequential",
	async execute(args, signal) {
		const task = String(args.task);
		const maxTurns = typeof args.maxTurns === "number" ? Math.max(1, Math.floor(args.maxTurns)) : 5;
		const tools = getTools().filter(
			(tool) => !tool.custom && tool.name !== "subtask" && tool.name !== "sandbox_exec",
		);
		const subtaskId = `subtask-${crypto.randomUUID().slice(0, 8)}`;
		const emit = signal ? turnSinks.get(signal) : undefined;
		const text = await runSubagent(task, tools, getSystemPrompt({}), signal, maxTurns, subtaskId, emit, signal ? turnModels.get(signal) : undefined);
		return { content: [{ type: "text", text }] };
	},
});
