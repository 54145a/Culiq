import type { AssistantMessage, ImageContent, Message, ModelUsage, Tool, ToolResultContent, ToolResultMessage } from "../ai/types";
import type { ContextManagementConfig } from "../config";

export type ProviderId = string;
export interface AgentToolResult {
	/**
	 * Legacy channel: tools under migration still return content, and direct
	 * tool-to-tool callers (fetch_url → read_dom) read it. The loop converts
	 * it to outputs only when the tool emitted none; new code surfaces content
	 * through the `ToolOutput` sink instead.
	 */
	content?: ToolResultContent[];
	isError?: boolean;
	/** Optional identifier returned by navigate to pass the tab ID to fetch_url. */
	toolCallId?: string;
}

/**
 * The only channel a tool uses to surface content. The loop stamps each piece
 * with its source (tool call) and time; "cards" are purely how the UI renders
 * these outputs — tools never see them.
 */
export interface ToolOutput {
	text(text: string, images?: ImageContent[]): void;
}

export interface AgentToolDisplayResult {
	content: ToolResultContent[];
	isError?: boolean;
}

export type AgentToolExecutionMode = "parallel" | "sequential";

export interface AgentTool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
	executionMode?: AgentToolExecutionMode;
	/** True for user/built-in custom tools loaded from the sandbox-tool pipeline. Always enabled. */
	custom?: boolean;
	execute(args: Record<string, unknown>, signal?: AbortSignal, output?: ToolOutput): Promise<AgentToolResult>;
}

export interface AgentContext {
	systemPrompt?: string;
	messages: Message[];
	tools: AgentTool[];
}

export interface AgentLoopConfig {
	model: { id: string; provider: string };
	maxTokens?: number;
	temperature?: number;
	maxTurns?: number;
	contextManagement?: ContextManagementConfig;
	contextWindow?: number;
	sessionId?: string;
	reasoning?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
	/**
	 * Queued system output (tab transitions) awaiting projection, and a commit
	 * that drops them once they have been appended. They are separate calls so a
	 * turn with no tool result to append to leaves the lines queued instead of
	 * discarding them.
	 */
	flushOutput?: () => { text: string; commit: () => void } | undefined;
}

type WithSubtaskId<T> = T & { subtaskId?: string };

export type AgentEvent =
	| WithSubtaskId<{ type: "agent_start" }>
	| WithSubtaskId<{ type: "turn_start"; turnIndex: number }>
	| WithSubtaskId<{ type: "context_sent"; text: string }>
	| WithSubtaskId<{ type: "message_start"; message: Message }>
	| WithSubtaskId<{
			type: "message_update";
			message: AssistantMessage;
			delta: { kind: "text"; contentIndex: number; text: string } | { kind: "reasoning"; id: string; text: string; signature?: string };
	  }>
	| WithSubtaskId<{ type: "message_end"; message: Message }>
	| WithSubtaskId<{ type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }>
	| WithSubtaskId<{
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: AgentToolDisplayResult;
			isError: boolean;
	  }>
	| WithSubtaskId<{
			type: "tool_output";
			toolCallId: string;
			toolName: string;
			time: number;
			text: string;
			images?: ImageContent[];
			isError?: boolean;
	  }>
	| WithSubtaskId<{
			type: "tab_changed";
			time: number;
			/** Neutral English line for the provider projection, formatted once at the source. */
			line: string;
			transition: "created" | "removed" | "activated" | "url";
			tabId: number;
			url?: string;
			previousTabId?: number;
			fromUrl?: string;
			toUrl?: string;
	  }>
	| WithSubtaskId<{ type: "bridge_execution_start"; toolCallId: string; toolName: string; args: unknown[] }>
	| WithSubtaskId<{
			type: "bridge_execution_end";
			toolCallId: string;
			toolName: string;
			result: AgentToolDisplayResult;
			isError: boolean;
	  }>
	| WithSubtaskId<{ type: "turn_end"; assistantMessage: AssistantMessage; toolResults: ToolResultMessage[] }>
	| WithSubtaskId<{ type: "message_usage"; usage: ModelUsage; cumulative: ModelUsage }>
	| WithSubtaskId<{ type: "context_compressed"; summary: string }>
	| WithSubtaskId<{ type: "agent_end"; messages: Message[]; stopReason: "end" | "max_turns" | "error" | "aborted"; errorMessage?: string }>;

export type AgentEventSink = (event: AgentEvent) => void;

export function toolToLlmSpec(tool: AgentTool): Tool {
	return { name: tool.name, description: tool.description, parameters: tool.parameters };
}
