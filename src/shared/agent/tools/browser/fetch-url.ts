import { isStandaloneMode, getPopupWindowId } from "@shared/standalone";
import type { AgentTool, AgentToolResult } from "../../types";
import { navigateTool } from "./navigate";
import { readDomTool, waitBeforeRead } from "./dom";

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

export const fetchUrlTool: AgentTool = {
	name: "fetch_url",
	description: "Open a URL in a tab and extract its rendered content. Use this when the page is not open yet — if the page you need is already the current tab, use `read_dom` instead, and if it is open in another tab, use `list_tabs` + `switch_tab`. Opens a new tab by default and keeps it open for follow-up tools (`read_dom`, `click`); set `afterLoad:\"close\"` for one-shot reads, or `newTab: false` to navigate the current tab. The result begins with the URL actually landed on: if it differs from the requested one the page redirected, so verify before trusting the content. `mode` supports `\"markdown\"` (default, main-article extraction), `\"html\"`, `\"readable_html\"`, and `\"outline\"`. On application UIs (consoles, dashboards) markdown extraction can return navigation chrome instead of the data — if the content looks like a site menu, retry with `mode: \"html\"`. Pass `selector` to extract only a matching subtree and `maxChars` to truncate. A HEAD request first checks the content type; binary files are refused unless `probeMime: false`.",
	parameters: {
		type: "object",
		properties: {
			url: { type: "string", description: "Absolute http(s) URL to fetch." },
			mode: { type: "string", enum: ["markdown", "html", "readable_html", "outline"], description: "Output mode: `markdown` (clean Markdown via Defuddle, default), `html` (raw markup), `readable_html` (clean HTML via Defuddle), or `outline` (headings, links, forms with CSS selectors)." },
			newTab: { type: "boolean", description: "Open in a new tab (default true). Set false to navigate the current tab." },
			afterLoad: { type: "string", enum: ["close", "open"], description: "Close the tab after reading ('close', one-shot) or leave it open ('open') so follow-up tools can use it. Only applies when newTab is true." },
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
	async execute(args, signal): Promise<AgentToolResult> {
		const url = String(args.url);
		const newTab = args.newTab !== false;
		const afterLoad = newTab ? (args.afterLoad === "close" ? "close" : "open") : "open";
		const mode = (args.mode as "markdown" | "html" | "readable_html" | "outline") ?? "markdown";
		const maxChars = typeof args.maxChars === "number" ? Math.max(100, Math.floor(args.maxChars)) : 200_000;
		const probeMime = args.probeMime !== false;

		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return { content: [{ type: "text", text: `Invalid URL: ${url}` }], isError: true };
		}
		if (!/^https?:$/i.test(parsed.protocol)) {
			return { content: [{ type: "text", text: `Unsupported URL scheme: ${parsed.protocol} (only http and https are allowed)` }], isError: true };
		}

		if (probeMime) {
			const contentType = await probeContentType(parsed.href, signal);
			if (contentType && !isTextualContentType(contentType)) {
				return {
					content: [{ type: "text", text: `fetch_url: unsupported content type. HEAD reports "${contentType}" — this is a binary file, not a page. Set probeMime: false to load it anyway (it likely won't render as text).` }],
					isError: true,
				};
			}
		}

		// Delegate navigation to navigate tool (handles chrome.tabs + timeout).
		let navResult: AgentToolResult;
		try {
			navResult = await navigateTool.execute({ url, newTab, waitForLoad: true }, signal);
		} catch (err) {
			return { content: [{ type: "text", text: `Navigation failed: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
		}
		if (signal?.aborted) throw new DOMException("aborted", "AbortError");

		// Extract tab ID from navigate result, or query by URL as fallback.
		const targetTabId = navResult.toolCallId
			? Number(navResult.toolCallId)
			: (await chrome.tabs.query({ url })).at(-1)?.id;

		// The tab's load event fires before SPA data arrives, so an explicit
		// selector wait is the only reliable way to read a client-rendered page.
		const waited = await waitBeforeRead(args);

		// Delegate content extraction to read_dom tool.
		const selector = typeof args.selector === "string" ? args.selector : undefined;
		const contentResult = await readDomTool.execute({ mode, maxChars, selector, tabId: targetTabId }, signal);

		// In standalone mode, switch back to the popup window after reading.
		if (isStandaloneMode()) {
			const popupId = getPopupWindowId();
			if (popupId) await chrome.windows.update(popupId, { focused: true }).catch(() => {});
		}

		// Close the target tab (not the active tab, which may be the popup window).
		if (afterLoad === "close" && targetTabId !== undefined) {
			chrome.tabs.remove(targetTabId).catch(() => {});
		}

		// Keep read_dom's metadata header. The landed URL is not always the
		// requested one (SPA routing, redirects, login walls), and without it the
		// model cannot tell it is reading a different page than it asked for.
		const textBlock = contentResult.content[0];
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
		if (afterLoad === "open" && targetTabId !== undefined) lines.push(`tabId: ${targetTabId}`);
		return { content: [{ type: "text", text: `${lines.join("\n")}\n\n${text}` }] };
	},
};
