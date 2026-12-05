/**
 * Authoring types for Culiq custom tools.
 *
 * A custom tool is a default-exported plain object with `name`, `description`,
 * `parameters`, and `execute`. Reference this module from your tool's JS with
 * `// @ts-check` + JSDoc:
 *
 *   // @ts-check
 *   /** @type {import("@culiq/sandbox").ToolDefinition} *\/
 *   export default {
 *     name: "my_tool",
 *     description: "...",
 *     parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
 *     execute: async (sandbox, { q }) => {
 *       const result = await sandbox.fetchUrl({ url: "https://example.com?q=" + q });
 *       return result;  // sandbox methods return strings
 *     },
 *   };
 *
 * The module body is evaluated before `execute` is called, in a scope that has
 * no `sandbox` binding: a top-level reference to `sandbox` throws a
 * `ReferenceError`. The module runs again on every invocation, so setup work
 * belongs inside `execute`, which is also the only place that receives the
 * agent's input.
 *
 * Sandbox bridge methods return strings (via toolText), not ToolResult objects.
 * Only `sandbox.fetch` returns a SandboxResponse.
 *
 * Types, like the runtime, are browser-grade: the sandbox runs in a browser
 * context, so every standard global (EventTarget, CustomEvent, console,
 * TextEncoder/TextDecoder, structuredClone, atob/btoa, queueMicrotask, timers,
 * AbortController/AbortSignal — the whole WinterTC minimum-common set and the
 * rest of DOM) exists at runtime.
 *
 * These are the runtime's globals, not this package's to declare. Set
 * `"lib": ["ES2022", "DOM"]` in your tsconfig, which is what the Culiq
 * scaffolder generates.
 */

// ── Shared enums ────────────────────────────────────────────────────────────

/** Output mode for readDom / fetchUrl. */
export type ReadDomMode = "markdown" | "html" | "readable_html" | "outline";

/** Whether to close or keep open the tab after fetchUrl. */
export type AfterLoad = "close" | "open";

/** JS world for evalInTab / evalInAllFrames. */
export type EvalWorld = "isolated" | "main";

/** Execution mode for custom tools. */
export type ExecutionMode = "parallel" | "sequential";

// ── Response types ──────────────────────────────────────────────────────────

/** Response-like proxy returned by sandbox.fetch. Body methods forward to SW via bridge. */
export interface Response {
	readonly status: number;
	readonly ok: boolean;
	readonly headers: Record<string, string>;
	text(): Promise<string>;
	json(): Promise<unknown>;
	arrayBuffer(): Promise<ArrayBuffer>;
}

/** Minimal Request type. */
export interface SandboxRequest {
	readonly url: string;
	readonly method: string;
}

// ── Sandbox interface ───────────────────────────────────────────────────────

/**
 * The sandbox object is a real `EventTarget`, and the sandbox environment
 * provides every WinterTC minimum-common interface natively (EventTarget,
 * CustomEvent, TextEncoder/TextDecoder, console, atob/btoa, structuredClone,
 * queueMicrotask, timers, AbortController/AbortSignal).
 *
 * Events dispatched on the sandbox are relayed to the host: the primary use
 * is emitting extra tool-output entries, which reach the conversation as
 * their own card each. `output(text)` is the convenience wrapper for that:
 *
 *   sandbox.output("done 1/3");
 *   // identical to:
 *   sandbox.dispatchEvent(new CustomEvent("output", { detail: "done 1/3" }));
 */
export interface CuliqSandbox extends EventTarget {
	// ── Filesystem (opfs-tools style) ─────────────────────────────────────────
	// ── Filesystem (opfs-tools style) ─────────────────────────────────────────

	/** Access a file. Returns { text(), remove() }. */
	file(path: string): {
		text(): Promise<string>;
		remove(): Promise<void>;
	};

	/** Access a directory. Returns { children(), remove(), create() }. */
	dir(path: string): {
		children(): Promise<Array<{ name: string; kind: string }>>;
		remove(): Promise<void>;
		create(): Promise<void>;
	};

	/** Write a string to a file. */
	write(path: string, content: string): Promise<void>;

	/** Recursively list all files and directories under a path. */
	tree(path?: string): Promise<string>;

	/**
	 * Read a file from OPFS and return it as a data URL (`data:<mime>;base64,...`).
	 * The result can be passed straight to `fetch()` in the isolated world.
	 * Returns null when the file does not exist. Do not log it — the URL can be very long.
	 */
	dataUrl(path: string, mime: string): Promise<string | null>;

	// ── Fetch (CORS-free via extension context) ─────────────────────────────

	/**
	 * Fetch a URL with CORS-free access.
	 * Returns a Response-like proxy with .text(), .json(), .arrayBuffer() methods.
	 * The body is lazy — methods forward calls to the SW via bridge.
	 */
	fetch(input: string | SandboxRequest, init?: unknown): Promise<Response>;

	/** Bridge to chrome.tabs.* / chrome.windows.* — positional mirrors of the real chrome APIs, returning raw results. */
	chrome: {
		tabs: {
			query(options: Record<string, unknown>): Promise<Array<{ id?: number; url?: string; active?: boolean; title?: string }>>;
			get(tabId: number): Promise<unknown>;
			update(tabId: number, props: Record<string, unknown>): Promise<unknown>;
			create(props: Record<string, unknown>): Promise<unknown>;
			duplicate(tabId: number): Promise<unknown>;
			reload(tabId?: number, props?: Record<string, unknown>): Promise<unknown>;
			waitForLoad(tabId: number, timeoutMs?: number): Promise<string>;
		};
		windows: {
			get(windowId: number, options?: Record<string, unknown>): Promise<unknown>;
			update(windowId: number, props: Record<string, unknown>): Promise<unknown>;
		};
	};

	/**
	 * Evaluate JS in a tab. Returns the eval result as a string.
	 * @param options.tabId - Tab to evaluate in.
	 * @param options.world - "isolated" (default) or "main".
	 * @param options.code - JS code to evaluate.
	 */
	evalInTab(options: { tabId: number; world?: EvalWorld; code: string }): Promise<string>;

	/** Evaluate JS in every frame of a tab. Returns one entry per frame. */
	evalInAllFrames(options: { tabId: number; world?: EvalWorld; code: string }): Promise<string>;

	/**
	 * Read DOM content from the active tab.
	 * @param options.mode - Output mode: "markdown" (default), "html", "readable_html", or "outline".
	 * @param options.selector - CSS selector to limit scope.
	 * @param options.maxChars - Truncate output.
	 * @param options.waitFor - CSS selector to wait for before reading, for client-rendered pages whose data arrives after load.
	 * @param options.waitTimeoutMs - How long to wait for `waitFor`. Default 10000.
	 */
	readDom(options?: {
		mode?: ReadDomMode;
		selector?: string;
		maxChars?: number;
		waitFor?: string;
		waitTimeoutMs?: number;
	}): Promise<string>;

	/**
	 * Click an element on the active page.
	 * @param options.selector - CSS selector.
	 * @param options.targetText - Pick the match whose visible text contains this string, when the selector matches several elements.
	 * @param options.index - Pick the Nth match (0-based), when `targetText` is not given.
	 */
	click(options: { selector: string; targetText?: string; index?: number }): Promise<string>;

	/**
	 * Type text into an input on the active page.
	 * @param options.text - The text to type.
	 * @param options.targetText - Pick the match whose visible text contains this string, when the selector matches several elements.
	 * @param options.index - Pick the Nth match (0-based), when `targetText` is not given.
	 */
	type(options: {
		selector: string;
		text: string;
		targetText?: string;
		index?: number;
		submit?: boolean;
		clear?: boolean;
	}): Promise<string>;

	/** Navigate to a URL. */
	navigate(options: { url: string; newTab?: boolean; waitForLoad?: boolean }): Promise<string>;

	/** Read a skill's instructions. */
	useSkill(options: { name: string; maxChars?: number }): Promise<string>;

	/**
	 * Fetch a URL, load in a tab, and extract content.
	 * @param options.url - The URL to fetch.
	 * @param options.mode - Output mode: "markdown" (default), "html", "readable_html", or "outline".
	 * @param options.newTab - Open in a new tab (default true). Set false to navigate the current tab.
	 * @param options.afterLoad - "close" for a one-shot read, "open" (default) to keep the tab for follow-up calls.
	 * @param options.maxChars - Truncate output.
	 * @param options.selector - CSS selector to limit content scope.
	 * @param options.waitFor - CSS selector to wait for before extracting, for client-rendered pages.
	 * @param options.waitTimeoutMs - How long to wait for `waitFor`. Default 10000.
	 * @param options.probeMime - HEAD-probe the URL and refuse non-textual content types. Default true.
	 */
	fetchUrl(options: {
		url: string;
		mode?: ReadDomMode;
		newTab?: boolean;
		afterLoad?: AfterLoad;
		maxChars?: number;
		selector?: string;
		waitFor?: string;
		waitTimeoutMs?: number;
		probeMime?: boolean;
	}): Promise<string>;

	/** List open tabs. */
	listTabs(options?: { max?: number }): Promise<string>;

	/**
	 * Resolve the tab the agent is operating on — the one beside the panel,
	 * not merely the focused window's active tab. Returns null when no usable
	 * tab exists. Use its `id` with `evalInTab`: querying for the active tab
	 * yourself returns Culiq's own popup in pop-out mode.
	 */
	activeTab(): Promise<{ id?: number; url?: string; title?: string } | null>;

	/** Switch to a tab. */
	switchTab(options: { tabId: number }): Promise<string>;

	/**
	 * Reload a tab (defaults to the active tab).
	 * @param options.bypassCache - Force a hard reload that skips the cache.
	 * @param options.waitForLoad - Wait for the page to finish loading. Default true.
	 */
	reloadTab(options?: { tabId?: number; bypassCache?: boolean; waitForLoad?: boolean }): Promise<string>;

	/** Run a subtask. */
	subtask(options: { task: string }): Promise<string>;

	/** Get sandbox API docs. */
	docs(options?: { name?: string }): Promise<string>;

	/**
	 * Emit a piece of tool output. Each emitted piece reaches the conversation
	 * as its own entry (visible to the user and the model), so a long-running
	 * tool can report progress or deliver results incrementally instead of one
	 * big return value.
	 */
	output(text: string): void;
}

/**
 * The definition a custom tool exports. `execute` receives the sandbox as its
 * first argument and the agent-supplied input as its second. It must return a
 * string; to emit extra output entries along the way, dispatch on the sandbox
 * (see CuliqSandbox).
 */
export interface ToolDefinition {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
	executionMode?: ExecutionMode;
	execute(sandbox: CuliqSandbox, input: Record<string, unknown>): string | Promise<string>;
}

/**
 * Multi-tool package: a single file exports multiple tools via a `tools` array.
 * Each tool has its own `toolName`, `description`, `parameters`, and `execute`.
 */
export interface MultiToolDefinition {
	name: string;
	tools: Array<{
		toolName: string;
		description: string;
		parameters: Record<string, unknown>;
		executionMode?: ExecutionMode;
		execute(sandbox: CuliqSandbox, input: Record<string, unknown>): string | Promise<string>;
	}>;
}
