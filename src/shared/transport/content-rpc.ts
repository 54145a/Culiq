/** How to pick one element when a selector matches several. */
export interface TargetOptions {
	/** Pick the match whose visible text contains this string (case-insensitive). */
	targetText?: string;
	/** Pick the Nth match (0-based) when no `targetText` is given. */
	index?: number;
}

export type ContentRequest =
	| ({ method: "click"; selector: string } & TargetOptions)
	| ({ method: "type"; selector: string; text: string; submit?: boolean; clear?: boolean } & TargetOptions)
	| { method: "read_dom"; mode?: "markdown" | "html" | "readable_html" | "outline"; selector?: string; maxChars?: number }
	| { method: "wait_for"; selector: string; timeoutMs?: number };

export type ContentMethod = ContentRequest["method"];

export interface ElementSummary {
	tagName: string;
	id: string | null;
	classes: string[];
	role: string | null;
	text: string;
	attrs: Record<string, string>;
	rect: { x: number; y: number; width: number; height: number };
	visible: boolean;
	disabled: boolean;
	outerHtmlSnippet: string;
}

export interface ClickResult {
	selector: string;
	target: ElementSummary;
}

export interface TypeResult {
	selector: string;
	target: ElementSummary;
	submitted: boolean;
	finalValue: string;
}

export interface ReadDomResult {
	url: string;
	title: string;
	mode: "markdown" | "html" | "readable_html" | "outline";
	scope: "document" | "selector";
	content: string;
	chars: number;
	truncated: boolean;
}

export interface WaitForResult {
	selector: string;
	found: boolean;
	/** How long the wait actually took, in ms. */
	elapsed: number;
}

export type ContentResultMap = {
	click: ClickResult;
	type: TypeResult;
	read_dom: ReadDomResult;
	wait_for: WaitForResult;
};

/** Success carries the result for the request's own method; failure carries text. */
export type ContentSuccess<M extends ContentMethod> = { ok: true; method: M; result: ContentResultMap[M] };
export type ContentFailure = { ok: false; method: ContentMethod | "unknown"; error: string };
export type ContentResponse = ContentSuccess<ContentMethod> | ContentFailure;

export function isContentFailure(value: ContentResponse): value is ContentFailure {
	return value.ok === false;
}

export const CONTENT_ENVELOPE_MAGIC = "culiq.content.rpc";

export interface ContentEnvelope {
	magic: typeof CONTENT_ENVELOPE_MAGIC;
	request: ContentRequest;
}

export function isContentEnvelope(value: unknown): value is ContentEnvelope {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { magic?: unknown }).magic === CONTENT_ENVELOPE_MAGIC
	);
}
