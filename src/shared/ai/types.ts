export type ProviderId = string;
export type StopReason = "end" | "toolUse" | "length" | "error" | "aborted";

export interface TextContent {
	type: "text";
	text: string;
}

export interface ImageContent {
	type: "image";
	mediaType: "image/png" | "image/webp";
	encoding: "base64";
	data: string;
}

export type ToolResultContent = TextContent | ImageContent;

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
	signature?: string;
}

export interface ToolCallContent {
	type: "toolCall";
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

/**
 * A sandbox bridge invocation (sandbox.fetchUrl, sandbox.tabs.query,
 * ...) surfaced as a card for visibility. It is not an LLM tool call:
 * it never maps to a provider message, so it must not be stored as a
 * ToolCallContent.
 */
export interface BridgeCallContent {
	type: "bridgeCall";
	id: string;
	name: string;
	arguments: unknown;
	result?: string;
	isError?: boolean;
}

export interface ContextContent {
	type: "context";
	text: string;
}

/**
 * One piece of tool or system output, rendered as its own card. Tool outputs
 * carry the text the provider projection also holds; tab outputs carry the
 * transition fields the UI localizes plus the neutral English `line` the
 * provider history was built with. Display-only: never provider content.
 */
export interface OutputContent {
	type: "output";
	id: string;
	time: number;
	source: { kind: "tool" | "system"; name?: string; toolCallId?: string };
	text?: string;
	isError?: boolean;
	line?: string;
	tab?: {
		transition: "created" | "removed" | "activated" | "url";
		tabId: number;
		url?: string;
		previousTabId?: number;
		fromUrl?: string;
		toUrl?: string;
	};
}

export interface ErrorContent {
	type: "error";
	text: string;
}

export type AssistantContent =
	| TextContent
	| ThinkingContent
	| ToolCallContent
	| BridgeCallContent
	| ContextContent
	| ErrorContent
	| OutputContent;

export interface UserMessage {
	role: "user";
	content: string | Array<TextContent | ImageContent>;
}

/** Per-message token accounting. `cacheReadTokens` counts how much of
 *  `inputTokens` was served from the provider's prompt cache (a subset of
 *  input, not an extra bucket); only some providers report it. */
export interface ModelUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens?: number;
}

export interface AssistantMessage {
	role: "assistant";
	content: AssistantContent[];
	stopReason: StopReason;
	errorMessage?: string;
	usage?: ModelUsage;
	reasoningContent?: string;
}

export interface ToolResultMessage {
	role: "toolResult";
	toolCallId: string;
	content: ToolResultContent[];
	isError?: boolean;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

export interface Tool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export interface Model {
	id: string;
	provider: ProviderId;
}

export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

export interface StreamOptions {
	signal?: AbortSignal;
	maxTokens?: number;
	temperature?: number;
	headers?: Record<string, string>;
	reasoning?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
}

export type StreamEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "text_end"; contentIndex: number; partial: AssistantMessage }
	| { type: "reasoning_delta"; id: string; delta: string; signature?: string; partial: AssistantMessage }
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "toolcall_delta"; contentIndex: number; argsDelta: string; partial: AssistantMessage }
	| { type: "toolcall_end"; contentIndex: number; partial: AssistantMessage }
	| { type: "usage"; usage: ModelUsage; partial: AssistantMessage }
	| { type: "done"; message: AssistantMessage }
	| { type: "error"; error: string; message: AssistantMessage };
