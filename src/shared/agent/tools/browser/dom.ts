import { callContent } from "@shared/transport/tab-rpc";
import type { AgentTool } from "../../types";

export const clickTool: AgentTool = {
	name: "click",
	description: "Click the first element matching a CSS selector. Scrolls into view first. If multiple elements match, an error lists all matches so you can use a more specific selector. Obtain selectors from `read_dom` outline mode.",
	parameters: {
		type: "object",
		properties: {
			selector: { type: "string", description: "CSS selector. Obtain from `read_dom` outline mode — do not guess." },
			targetText: { type: "string", description: "Disambiguate when the selector matches several elements: pick the one whose visible text contains this string." },
			index: { type: "number", description: "Disambiguate by position (0-based) among the selector's matches, when `targetText` is not given." },
		},
		required: ["selector"],
		additionalProperties: false,
	},
	async execute(args) {
		const selector = String(args.selector);
		const result = await callContent({
			method: "click",
			selector,
			...(args.targetText !== undefined ? { targetText: String(args.targetText) } : {}),
			...(args.index !== undefined ? { index: Number(args.index) } : {}),
		});
		const el = result.target;
		const desc = `<${el.tagName}${el.id ? `#${el.id}` : ""}${el.classes.length ? `.${el.classes.slice(0, 3).join(".")}` : ""}>${el.text ? ` — ${el.text}` : ""}`;
		return { content: [{ type: "text", text: `clicked: ${desc}` }] };
	},
};

export const typeTool: AgentTool = {
	name: "type",
	description: "Type text into an <input>, <textarea>, or contenteditable element. Set `submit: true` to submit the form (or send Enter) after typing. Obtain selectors from `read_dom` outline mode.",
	parameters: {
		type: "object",
		properties: {
			selector: { type: "string", description: "CSS selector. Obtain from `read_dom` outline mode — do not guess." },
			text: { type: "string", description: "Text to type." },
			targetText: { type: "string", description: "Disambiguate when the selector matches several elements: pick the one whose visible text contains this string." },
			index: { type: "number", description: "Disambiguate by position (0-based) among the selector's matches, when `targetText` is not given." },
			submit: { type: "boolean", description: "Submit the form (or press Enter) after typing. Default false." },
			clear: { type: "boolean", description: "Clear existing value first. Default true." },
		},
		required: ["selector", "text"],
		additionalProperties: false,
	},
	async execute(args) {
		const selector = String(args.selector);
		const text = String(args.text);
		const result = await callContent({
			method: "type",
			selector,
			text,
			...(args.targetText !== undefined ? { targetText: String(args.targetText) } : {}),
			...(args.index !== undefined ? { index: Number(args.index) } : {}),
			...(args.submit !== undefined ? { submit: Boolean(args.submit) } : {}),
			...(args.clear !== undefined ? { clear: Boolean(args.clear) } : {}),
		});
		const submittedStr = result.submitted ? "submitted form" : "no submit";
		const el = result.target;
		const desc = `<${el.tagName}${el.id ? `#${el.id}` : ""}${el.classes.length ? `.${el.classes.slice(0, 3).join(".")}` : ""}>${el.text ? ` — ${el.text}` : ""}`;
		return {
			content: [
				{
					type: "text",
					text: `typed into ${desc}\nvalue: ${JSON.stringify(result.finalValue)}\n${submittedStr}`,
				},
			],
		};
	},
};

/**
 * Shared by read_dom and fetch_url: optionally wait for a selector, and report
 * what happened so a timeout is visible in the result rather than silent.
 */
export async function waitBeforeRead(args: Record<string, unknown>): Promise<string> {
	const waitFor = typeof args.waitFor === "string" ? args.waitFor : undefined;
	if (!waitFor) return "";
	const timeoutMs = typeof args.waitTimeoutMs === "number" ? Math.max(0, Math.floor(args.waitTimeoutMs)) : undefined;
	try {
		const result = await callContent({
			method: "wait_for",
			selector: waitFor,
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		});
		if (result.found) return `waited: ${waitFor} appeared after ${result.elapsed}ms`;
		return `waited: ${waitFor} did NOT appear within ${timeoutMs ?? 10000}ms — the page may still be loading, or the selector is wrong. Content below may be incomplete.`;
	} catch (err) {
		return `waited: could not wait for ${waitFor} (${err instanceof Error ? err.message : String(err)})`;
	}
}

export const readDomTool: AgentTool = {
	name: "read_dom",
	description: "Read page content. Modes: `markdown` (clean Markdown via Defuddle, default), `readable_html` (cleaned HTML via Defuddle), `html` (raw markup; only when attributes matter), `outline` (structural overview with CSS selectors for each element; best when orienting yourself on a new page; may be empty on bare pages with no headings/links/controls — use `markdown` for actual content). Optionally narrow with a CSS selector.",
	parameters: {
		type: "object",
		properties: {
			mode: { type: "string", enum: ["markdown", "html", "readable_html", "outline"], description: "Output mode: 'markdown' (clean Markdown via Defuddle, default), 'html' (raw markup), 'readable_html' (clean HTML via Defuddle), or 'outline' (headings, links, forms with CSS selectors; may be empty on bare pages with no headings/links/controls — use 'markdown' for actual content)." },
			selector: { type: "string", description: "Optional CSS selector to limit scope." },
			maxChars: { type: "number", description: "Truncate output to this many chars. Default 8000." },
			waitFor: { type: "string", description: "CSS selector to wait for before reading, for client-rendered pages whose data arrives after load. Returns as soon as it matches, or after `waitTimeoutMs` (default 10s) — the read still happens on timeout, and the result notes that it never appeared." },
			waitTimeoutMs: { type: "number", description: "How long to wait for `waitFor`. Default 10000." },
			tabId: { type: "number", description: "Read from a specific tab instead of the active tab. Used internally; not exposed to agents." },
		},
		additionalProperties: false,
	},
	async execute(args) {
		const targetTabId = args.tabId as number | undefined;
		let originalTabId: number | undefined;
		if (targetTabId !== undefined) {
			const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
			originalTabId = tabs[0]?.id;
			await chrome.tabs.update(targetTabId, { active: true });
		}
		try {
			const waited = await waitBeforeRead(args);
			const result = await callContent({
				method: "read_dom",
				...(args.mode !== undefined ? { mode: args.mode as "markdown" | "html" | "readable_html" | "outline" } : {}),
				...(args.selector !== undefined ? { selector: String(args.selector) } : {}),
				...(args.maxChars !== undefined ? { maxChars: Number(args.maxChars) } : {}),
			});
			const header = `url: ${result.url}\ntitle: ${result.title}\nmode: ${result.mode} · scope: ${result.scope} · chars: ${result.chars}${result.truncated ? " (truncated)" : ""}`;
			return {
				content: [{ type: "text", text: `${header}${waited ? `\n${waited}` : ""}\n\n${result.content}` }],
			};
		} finally {
			if (targetTabId !== undefined && originalTabId !== undefined) {
				await chrome.tabs.update(originalTabId, { active: true }).catch(() => {});
			}
		}
	},
};

export const domTools: AgentTool[] = [clickTool, typeTool, readDomTool];
