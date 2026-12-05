/**
 * Sandbox host for sandbox_exec, loaded as a hidden *sandboxed* iframe
 * (`sandbox="allow-scripts"`) in the active side panel. Runs agent code directly
 * in this page — NOT a Worker: a dedicated Worker inherits the extension_pages
 * CSP (no unsafe-eval), while this sandboxed page uses the manifest
 * `content_security_policy.sandbox` value (which allows eval). The iframe is
 * opaque-origin (no chrome.* access), so all traffic is relayed through the
 * parent panel via window.postMessage; the panel forwards it to the service
 * worker over chrome.runtime.
 *
 * Protocol:
 *   parent -> frame:  { __culiq: "sandbox", sessionId, data }   init / eval / bridge-result / close
 *   frame -> parent:  { __culiq: "sandbox", sessionId, data }   eval-result / bridge (request) / event (relayed sandbox.dispatchEvent)
 */

interface BridgePending {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
}

interface SandboxObject extends EventTarget {
	file(path: string): { text(): Promise<unknown>; remove(): Promise<void> };
	dir(path: string): { children(): Promise<unknown>; remove(): Promise<void>; create(): Promise<void> };
	write(path: string, content: string): Promise<void>;
	tree(path: string): Promise<string>;
	fetch(input: string, init?: unknown): Promise<unknown>;
	output(text: string): void;
	chrome: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
}

interface ResponseLike {
	status: number;
	ok: boolean;
	headers: Record<string, string>;
	id: string;
}

interface Sess {
	id: string;
	sandbox: SandboxObject;
	pending: Map<number, BridgePending>;
	nextBridgeId: number;
}

type ParentData =
	| { kind: "init"; paths: string[] }
	| { kind: "eval"; id: number; code: string }
	| { kind: "bridge-result"; id: number; ok: boolean; value?: unknown; error?: string }
	| { kind: "close" };

/** Create a proxy that exposes the response metadata and forwards method calls to the SW. */
function createResponseProxy(sess: Sess, response: ResponseLike): unknown {
	const metadata = { status: response.status, ok: response.ok, headers: response.headers };
	return new Proxy(metadata, {
		get(target, prop) {
			if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop as keyof typeof target];
			if (prop === "then") return undefined;
			if (prop === Symbol.toPrimitive) return () => `[Response ${response.id}]`;
			return (...args: unknown[]) => bridgeCall(sess, `response.${String(prop)}`, [response.id, ...args]);
		},
	});
}

/** One sandbox session = one agent turn. Each holds its own sandbox object and pending bridge calls. */
const sessions = new Map<string, Sess>();

function session(id: string): Sess {
	let s = sessions.get(id);
	if (!s) {
		// Two-step construction: createSandbox closes over the session, so the
		// session object must exist before the sandbox can be attached.
		const created = { id, sandbox: null as unknown as SandboxObject, pending: new Map<number, BridgePending>(), nextBridgeId: 1 };
		created.sandbox = createSandbox(created);
		s = created;
		sessions.set(id, s);
	}
	return s;
}

function createSandbox(sess: Sess): SandboxObject {
	// A real EventTarget (a WinterTC minimum-common interface — this browser
	// context has them all natively). Tool code dispatches ordinary events on
	// it, e.g. sandbox.dispatchEvent(new CustomEvent("output", { detail: "…" })),
	// and every CustomEvent is relayed to the service worker, where the
	// running tool call's listeners receive it.
	const sandbox = Object.assign(new EventTarget(), {
		// ── Filesystem (bridge to opfs.ts via SW) ──────────────────────────────
		file(path: string) {
			return {
				text: () => bridgeCall(sess, "fs.read", [path]),
				remove: () => bridgeCall(sess, "fs.delete", [path]),
			};
		},
		dir(path: string) {
			return {
				children: () => bridgeCall(sess, "fs.list", [path]),
				remove: () => bridgeCall(sess, "fs.delete", [path]),
				create: () => bridgeCall(sess, "fs.mkdir", [path]),
			};
		},
		write(path: string, content: string) {
			return bridgeCall(sess, "fs.write", [path, content]);
		},
		tree(path: string) {
			return bridgeCall(sess, "tree", [path || ""]);
		},
		// ── Fetch (bridge to extension context, CORS-free) ──────────────────────
		fetch(input: string, init?: unknown) {
			return bridgeCall(sess, "fetch", [input, init]).then((value) => {
				// If the SW returned a response marker, wrap it in a proxy
				if (value && (value as { __type?: string }).__type === "response") {
					return createResponseProxy(sess, value as ResponseLike);
				}
				return value;
			});
		},
	}) as SandboxObject;
	const nativeDispatch = EventTarget.prototype.dispatchEvent.bind(sandbox);
	// The relay override and the output wrapper extend the object beyond its
	// literal shape; assign them as members.
	sandbox.dispatchEvent = (event: Event): boolean => {
		if (event instanceof CustomEvent) {
			// Raw detail: postMessage structured-clones it, so strings and plain
			// objects reach the SW unchanged.
			send(sess, { kind: "event", name: event.type, detail: event.detail });
		}
		return nativeDispatch(event);
	};
	// Convenience wrapper over the dispatch idiom above — one call per output
	// piece, identical to sandbox.dispatchEvent(new CustomEvent("output", ...)).
	sandbox.output = (text: string): void => {
		sandbox.dispatchEvent(new CustomEvent("output", { detail: text }));
	};
	return sandbox;
}

function bridgeCall(sess: Sess, path: string, args: unknown[]): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const id = sess.nextBridgeId++;
		sess.pending.set(id, { resolve, reject });
		window.parent.postMessage({ __culiq: "sandbox", sessionId: sess.id, data: { kind: "bridge", id, path, args } }, "*");
	});
}

function buildShims(sess: Sess, paths: string[]): void {
	sess.sandbox.chrome = {};
	for (const path of paths) {
		const dot = path.indexOf(".");
		if (dot === -1) {
			if (path in sess.sandbox) continue;
			sess.sandbox[path as keyof SandboxObject] = ((...args: unknown[]) => bridgeCall(sess, path, args)) as never;
		} else {
			const ns = path.slice(0, dot);
			const method = path.slice(dot + 1);
			((sess.sandbox.chrome[ns] ??= {})[method] = (...args: unknown[]) => bridgeCall(sess, path, args)) as never;
		}
	}
}

function send(sess: Sess, data: Record<string, unknown>): void {
	window.parent.postMessage({ __culiq: "sandbox", sessionId: sess.id, data }, "*");
}

window.addEventListener("message", (e: MessageEvent) => {
	const msg = e.data as { __culiq?: string; sessionId: string; data?: ParentData } | undefined;
	if (!msg || msg.__culiq !== "sandbox") return;
	const sess = session(msg.sessionId);
	const data = msg.data;
	if (!data) return;

	if (data.kind === "init") {
		buildShims(sess, data.paths);
		return;
	}

	if (data.kind === "close") {
		sessions.delete(msg.sessionId);
		return;
	}

	if (data.kind === "bridge-result") {
		const pending = sess.pending.get(data.id);
		if (pending) {
			sess.pending.delete(data.id);
			if (data.ok) pending.resolve(data.value);
			else pending.reject(new Error(data.error || "bridge error"));
		}
		return;
	}

	if (data.kind === "eval") {
		void (async () => {
			try {
				const fn = new Function("sandbox", "return (async () => { " + data.code + " })()");
				const value = (await fn(sess.sandbox)) as unknown;
				// Only strings cross back. Custom tools are typed `string` at author
				// time and sandbox_exec no longer reads the return value, so a
				// non-string return is a contract violation — dropped, not rescued.
				send(sess, { kind: "eval-result", id: data.id, ok: true, value: typeof value === "string" ? value : undefined });
			} catch (err) {
				const errorText = err instanceof Error ? (err.stack ?? err.message) : String(err);
				send(sess, { kind: "eval-result", id: data.id, ok: false, error: errorText });
			}
		})();
	}
});
