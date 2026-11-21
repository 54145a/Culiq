import type { Capability } from "@shared/config";
import { t, type MessageKey } from "@shared/i18n";
import type { AgentTool } from "../types";

/**
 * Everything about a tool that is not its implementation.
 *
 * Kept in a dependency-free module so the side panel can read the user-facing
 * labels without pulling in `chrome.*` code, Defuddle, or tokenx. The tool
 * objects import from here, so the model-facing and human-facing wording live
 * side by side and change in the same edit.
 */
export interface ToolCatalogEntry {
	/**
	 * Sent to the model as the function description. Never localized: the system
	 * prompt is English, and a description that changed with the UI language would
	 * change model behaviour for the same tool.
	 */
	description: string;
	/** Shown to the user in settings. May say things the model does not need. */
	uiLabel: MessageKey;
}

/** The name a tool must have to be covered by the catalog. */
export type CatalogName = Capability;

/**
 * Every tool must appear here, and the `Record<Capability, …>` type makes a
 * missing entry a compile error rather than a runtime surprise. The `satisfies`
 * keeps the literal keys so `TOOL_CATALOG.read_dom` is typed, while still
 * checking completeness.
 */
export const TOOL_CATALOG = {
	navigate: {
		description:
			"Navigate to a URL. Available via the sandbox bridge. **Requires a `url` parameter**. When the current page is a browser-internal page (chrome://, chrome-extension://), always use `newTab: true`. Waits for the page to load by default (`waitForLoad: true`).",
		uiLabel: "tool_label_navigate",
	},
	read_dom: {
		description:
			"Read page content. Modes: `markdown` (clean Markdown via Defuddle, default), `readable_html` (cleaned HTML via Defuddle), `html` (raw markup; only when attributes matter), `outline` (structural overview with CSS selectors for each element; best when orienting yourself on a new page; may be empty on bare pages with no headings/links/controls — use `markdown` for actual content). " +
			"Optionally narrow with a CSS selector.",
		uiLabel: "tool_label_read_dom",
	},
	screenshot: {
		description:
			"Capture the active tab's currently visible viewport for visual analysis. Use it for images, canvas, charts, layout, colors, or visual state; prefer `read_dom` for text and structure. Scroll and capture again to inspect another area.",
		uiLabel: "tool_label_screenshot",
	},
	click: {
		description:
			"Click the first element matching a CSS selector. Scrolls into view first. If multiple elements match, an error lists all matches so you can use a more specific selector. Obtain selectors from `read_dom` outline mode.",
		uiLabel: "tool_label_click",
	},
	type: {
		description:
			"Type text into an <input>, <textarea>, or contenteditable element. Set `submit: true` to submit the form (or send Enter) after typing. Obtain selectors from `read_dom` outline mode.",
		uiLabel: "tool_label_type",
	},
	eval_js: {
		description:
			"Execute JavaScript in the active tab. Always set `world` explicitly: use `world: 'main'` for reverse engineering, page globals, framework internals, or fetch/XHR hooks; use `world: 'isolated'` only for DOM-only operations that do not need page JavaScript state. " +
			"Use `return X` to send a value back. Top-level await is supported.",
		uiLabel: "tool_label_eval_js",
	},
	list_tabs: {
		description: "List open browser tabs (id, url, title, active state). Use when the task spans multiple tabs.",
		uiLabel: "tool_label_list_tabs",
	},
	switch_tab: {
		description:
			"Activate a tab by id from `list_tabs` and focus its window; subsequent tools operate on that tab.",
		uiLabel: "tool_label_switch_tab",
	},
	reload_tab: {
		description: "Reload a tab (default the active tab); `bypassCache: true` forces a hard reload.",
		uiLabel: "tool_label_reload_tab",
	},
	fetch_url: {
		description:
			"Open a URL in a tab and extract its rendered content. Use this when the page is not open yet — if the page you need is already the current tab, use `read_dom` instead, and if it is open in another tab, use `list_tabs` + `switch_tab`. " +
			"For several pages, batch them in one `sandbox_exec` (loop `sandbox.fetchUrl` with `await`) instead of repeated `fetch_url` calls — one round trip instead of N. " +
			"Opens a new tab and closes it after extraction; pass `afterLoad:\"open\"` to keep it for follow-up tools (`read_dom`, `click`), or `newTab: false` to navigate the current tab (never closed). " +
			"The result begins with the URL actually landed on: if it differs from the requested one the page redirected, so verify before trusting the content. " +
			"`mode` supports `\"markdown\"` (default, main-article extraction), `\"html\"`, `\"readable_html\"`, and `\"outline\"`. On application UIs (consoles, dashboards) markdown extraction can return navigation chrome instead of the data — if the content looks like a site menu, retry with `mode: \"html\"`. " +
			"Pass `selector` to extract only a matching subtree and `maxChars` to truncate. A HEAD request first checks the content type; binary files are refused unless `probeMime: false`.",
		uiLabel: "tool_label_fetch_url",
	},
	read_console: {
		description:
			"Read the page's console output (log/warn/error/uncaught exceptions) captured since the console hook was installed on that tab. Use it after `navigate`, `click` or `eval_js` to check what a page logged — errors and stack traces land here. " +
			"`level` filters by severity, `clear` empties the buffer after reading. Entries from before the hook was installed (or from a tab opened before the extension loaded) are not captured.",
		uiLabel: "tool_label_read_console",
	},
	use_skill: {
		description:
			"Access a skill's files (see <available_skills>): omit `file` for the skill index (truncated instructions + file listing), or pass `file` to read a specific file. Skills encode reusable workflows — browse and read files as needed.",
		uiLabel: "tool_label_use_skill",
	},
	sandbox_exec: {
		description:
			"Run JavaScript in a restricted sandbox worker hosted in the panel's hidden iframe. " +
			"Exposes `sandbox.file(path).text()/.remove()`, `sandbox.dir(path).children()/.remove()/.create()`, `sandbox.write(path, content)`, `sandbox.tree(path)`, and `sandbox.fetch(input, init)` (CORS-free). " +
			"Top-level helpers take one options object, e.g. `sandbox.click({ selector: \"#submit\" })`, `sandbox.type({ selector, text })`, `sandbox.navigate({ url })`, `sandbox.fetchUrl({ url, mode })`, `sandbox.readDom({ mode })`, `sandbox.evalInTab({ tabId, world, code })`; the positional chrome bridge is `sandbox.chrome.tabs.*` / `sandbox.chrome.windows.*`. Call `sandbox.docs(name)` for the full declarations. " +
			"No DOM and no direct chrome.* inside the worker; all calls are proxied through the background. " +
			"Do NOT call multiple sandbox tools concurrently (e.g. via Promise.all) — sandbox tools operate on the same tab and must be called sequentially. For batch operations (several pages or queries), write the loop inside the sandbox_exec code so everything comes back together in one round trip. " +
			"Deliver results with `sandbox.output(text)` — each call becomes its own entry in the conversation, and the code's `return` value is not read. " +
			"State persists within the turn. Top-level await supported.",
		uiLabel: "tool_label_sandbox_exec",
	},
	subtask: {
		description:
			"Delegate a simple, well-defined task (e.g. 'find the submit button', 'summarize the page', 'extract all links') to a small sub-agent that runs autonomously using the same browser tools. " +
			"The sub-agent has up to `maxTurns` turns and returns its final answer. Use for single-purpose tasks where one model roundtrip would suffice but the sub-agent handles multi-step tool usage internally.",
		uiLabel: "tool_label_subtask",
	},
	noop: {
		description: "Echoes input. For testing only.",
		uiLabel: "tool_label_noop",
	},
} satisfies Record<CatalogName, ToolCatalogEntry>;

/**
 * Builds a tool whose description comes from the catalog.
 *
 * The description is not a parameter here on purpose: a tool cannot carry its
 * own copy of the text, so the model-facing and user-facing wording can never
 * drift apart. `name` is typed as `CatalogName`, so a tool that is missing from
 * the catalog fails to compile.
 */
export function defineTool<N extends CatalogName>(
	name: N,
	impl: Omit<AgentTool, "name" | "description">,
): AgentTool {
	return { name, description: TOOL_CATALOG[name].description, ...impl };
}

/** User-facing label for a capability, for settings and other UI. */
export function toolLabel(name: CatalogName): string {
	return t(TOOL_CATALOG[name].uiLabel);
}
