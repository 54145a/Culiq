import { isStandaloneMode, getPopupWindowId } from "@shared/standalone";
import type { AgentTool, AgentToolResult } from "../../types";
import { navigateTool } from "./navigate";
import { readDomTool, waitBeforeRead } from "./dom";
import { defineTool } from "../catalog";

/** Content types that count as textual (readable) for fetch_url. */
const TEXTUAL_CONTENT_TYPES = [
	"text/",
	"application/json",
	"application/xml",
	"application/xhtml+xml",
	"application/javascript",
	"application/x-javascript",
	"application/x-www-form-urlencoded",
	"image/svg+xml",
];

function isTextualContentType(contentType: string): boolean {
	const ct = contentType.split(";")[0].trim().toLowerCase();
	return TEXTUAL_CONTENT_TYPES.some((t) => (t.endsWith("/") ? ct.startsWith(t) : ct === t));
}

/** HEAD-probe a URL for its content type; returns undefined if the probe fails (proceed anyway). */
async function probeContentType(url: string, signal?: AbortSignal): Promise<string | undefined> {
	try {
		const res = await fetch(url, { method: "HEAD", redirect: "follow", signal });
		return res.headers.get("content-type") ?? undefined;
	} catch (err) {
		if (signal?.aborted) throw err;
		return undefined;
	}
}

export const fetchUrlTool: AgentTool = defineTool("fetch_url", {
	parameters: {
		type: "object",
		properties: {
			url: { type: "string", description: "Absolute http(s) URL to fetch." },
			mode: { type: "string", enum: ["markdown", "html", "readable_html", "outline"], description: "Output mode: `markdown` (clean Markdown via Defuddle, default), `html` (raw markup), `readable_html` (clean HTML via Defuddle), or `outline` (headings, links, forms with CSS selectors)." },
			newTab: { type: "boolean", description: "Open in a new tab (default true). Set false to navigate the current tab." },
			afterLoad: { type: "string", enum: ["close", "open"], description: "Leave the tab open after reading so follow-up tools (read_dom, click, eval_js) can use it. Default: the tab is closed once the content is extracted. Only applies when newTab is true." },
			maxChars: { type: "number", description: "Truncate the result to this many chars. Default 200000." },
			selector: { type: "string", description: "CSS selector: extract only that element's subtree instead of the whole page, e.g. '#main' or 'article'." },
			waitFor: { type: "string", description: "CSS selector to wait for before extracting, for client-rendered pages whose data arrives after load. Returns as soon as it matches, or after `waitTimeoutMs` (default 10s); extraction still runs on timeout and the result says it never appeared." },
			waitTimeoutMs: { type: "number", description: "How long to wait for `waitFor`. Default 10000." },
			probeMime: { type: "boolean", description: "HEAD-probe the URL first and refuse non-textual content types. Default true; set false to fetch anyway." },
		},
		required: ["url"],
		additionalProperties: false,
	},
	executionMode: "sequential",
	async execute(args, signal, output): Promise<AgentToolResult> {
		// Outputs go through the ToolOutput sink when the loop provides one;
		// direct callers without a sink (sandbox.fetchUrl) still get the legacy
		// content return.
		const finish = (text: string, isError?: boolean): AgentToolResult => {
			if (output) {
				output.text(text);
				return isError ? { isError: true } : {};
			}
			return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
		};
		const url = String(args.url);
		const newTab = args.newTab !== false;
		// newTab: false navigates the user's own tab, so it must never be closed.
		const afterLoad = newTab ? (args.afterLoad === "open" ? "open" : "close") : "open";
		const mode = (args.mode as "markdown" | "html" | "readable_html" | "outline") ?? "markdown";
		const maxChars = typeof args.maxChars === "number" ? Math.max(100, Math.floor(args.maxChars)) : 200_000;
		const probeMime = args.probeMime !== false;

		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return finish(`Invalid URL: ${url}`, true);
		}
		if (!/^https?:$/i.test(parsed.protocol)) {
			return finish(`Unsupported URL scheme: ${parsed.protocol} (only http and https are allowed)`, true);
		}

		if (probeMime) {
			const contentType = await probeContentType(parsed.href, signal);
			if (contentType && !isTextualContentType(contentType)) {
				return finish(`fetch_url: unsupported content type. HEAD reports "${contentType}" — this is a binary file, not a page. Set probeMime: false to load it anyway (it likely won't render as text).`, true);
			}
		}

		// Delegate navigation to navigate tool (handles chrome.tabs + timeout).
		let navResult: AgentToolResult;
		try {
			navResult = await navigateTool.execute({ url, newTab, waitForLoad: true }, signal);
		} catch (err) {
			return finish(`Navigation failed: ${err instanceof Error ? err.message : String(err)}`, true);
		}
		if (signal?.aborted) throw new DOMException("aborted", "AbortError");

		// Extract tab ID from navigate result, or query by URL as fallback.
		const targetTabId = navResult.toolCallId
			? Number(navResult.toolCallId)
			: (await chrome.tabs.query({ url })).at(-1)?.id;

		// The tab's load event fires before SPA data arrives, so an explicit
		// selector wait is the only reliable way to read a client-rendered page.
		// Extraction can throw (a wait that fails, a read that errors), and the
		// temporary tab must not survive that: closing happens in `finally`, so a
		// failed fetch does not leave a stray tab behind.
		const selector = typeof args.selector === "string" ? args.selector : undefined;
		let waited: string;
		let contentResult: AgentToolResult;
		try {
			waited = await waitBeforeRead(args);
			contentResult = await readDomTool.execute({ mode, maxChars, selector, tabId: targetTabId }, signal);
		} finally {
			// In standalone mode, switch back to the popup window after reading.
			if (isStandaloneMode()) {
				const popupId = getPopupWindowId();
				if (popupId) await chrome.windows.update(popupId, { focused: true }).catch(() => {});
			}
			// Close the target tab (not the active tab, which may be the popup window).
			if (afterLoad === "close" && targetTabId !== undefined) {
				chrome.tabs.remove(targetTabId).catch(() => {});
			}
		}

		// Keep read_dom's metadata header. The landed URL is not always the
		// requested one (SPA routing, redirects, login walls), and without it the
		// model cannot tell it is reading a different page than it asked for.
		const textBlock = contentResult.content?.[0];
		const raw = textBlock && "text" in textBlock ? textBlock.text : "";
		const headerEnd = raw.indexOf("\n\n");
		const header = headerEnd >= 0 ? raw.slice(0, headerEnd) : "";
		const text = headerEnd >= 0 ? raw.slice(headerEnd + 2) : raw;

		const landed = /^url: (.+)$/m.exec(header)?.[1]?.trim();
		const lines = [`fetched: ${url}`];
		if (landed && landed !== url) lines.push(`landed: ${landed} — the page redirected or routed elsewhere; this content is from that URL`);
		for (const line of header.split("\n")) {
			if (!line || line.startsWith("url:")) continue;
			lines.push(line);
		}
		if (waited) lines.push(waited);
		return finish(`${lines.join("\n")}\n\n${text}`);
	},
});
