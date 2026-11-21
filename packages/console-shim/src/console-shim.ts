/**
 * Injected into the page's MAIN world (via chrome.scripting as a bundled
 * plain file — never a module import: relative imports and page CSP would
 * break it). Wraps console methods in place (calls still reach the page's
 * original console, so page behavior is preserved) and forwards serialized
 * entries to the isolated content script over a MessagePort.
 *
 * Capture output must never travel over window.postMessage: that bus belongs
 * to the page, so a page listener that logs (or re-broadcasts) the messages it
 * receives would feed our own entries back into the console — a capture →
 * echo → capture loop that never terminates. A MessagePort is private to its
 * two ends, so page listeners cannot observe capture traffic at all. Only the
 * handshake uses the window bus, it carries no captured output, and both sides
 * cap how often they answer it.
 *
 * Idempotent: re-injection on the same page never double-wraps.
 *
 * Values are serialized with superjson (bundled into the IIFE — the injected
 * file must never import anything at runtime): Map/Set/Date/bigint/undefined/
 * NaN/RegExp and cyclic graphs all survive. Every entry is hard-bounded here
 * (TEXT_LIMIT) because the consumer is read_console text and a single page log
 * must never drive the conversation's size.
 */
import superjson from "superjson";

const win = window as ShimWindow;

interface ConsoleEntry {
	t: number;
	level: string;
	text: string;
	source?: string;
}

interface ShimWindow extends Window {
	__culiqConsoleShim?: boolean;
}

(function install() {
	"use strict";
	if (win.__culiqConsoleShim) return;
	win.__culiqConsoleShim = true;

	const MAGIC = "culiq.console.v1";
	const TEXT_LIMIT = 2000;
	/** Entries logged before the content script hands us a port. */
	const PENDING_LIMIT = 200;
	/** Handshake attempts, so a late content script still gets a port. */
	const HELLO_ATTEMPTS = 10;
	const HELLO_INTERVAL = 500;

	let port: MessagePort | null = null;
	/** Identity of the content-script instance that owns `port`. */
	let peer: string | null = null;
	let pending: ConsoleEntry[] = [];
	let hellos = 0;
	let helloTimer: ReturnType<typeof setInterval> | undefined;
	// A console call can re-enter the capture path: serializing an argument runs
	// page code (toJSON, getters), which may log again. Capture only the outer
	// call; the nested one still reaches the page's console untouched.
	let emitting = false;

	const bound = (text: string): string => (text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) + "…" : text);

	/** Errors take a hand branch before superjson: its Error transform keeps
	 *  name/message but drops the stack, which is the one thing worth reading
	 *  on a failure. */
	const serializeError = (value: Error): string => {
		const stack = typeof value.stack === "string" ? value.stack : "";
		const head = stack.split("\n").slice(0, 4).join("\n");
		return bound(head.length > 0 ? head : `${value.name}: ${value.message}`);
	};

	const serialize = (value: unknown): string => {
		if (value === null) return "null";
		if (value === undefined) return "undefined";
		if (typeof value === "string") return bound(value);
		if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
		if (typeof value === "function") return `[function ${(value as { name?: string }).name || "anonymous"}]`;
		if (typeof value === "symbol") return String(value);
		if (value instanceof Error) return serializeError(value);
		try {
			// Honor toJSON like JSON.stringify does; calling it runs page code,
			// which the emitting guard below keeps from re-entering capture.
			const withToJson = value as { toJSON?: () => unknown };
			if (typeof withToJson.toJSON === "function") value = withToJson.toJSON();
			// serialize() (not stringify()) — the {json, meta} envelope
			// superjson.stringify wraps around every value is round-trip
			// plumbing; the model reads the data, so only .json is shown.
			return bound(JSON.stringify(superjson.serialize(value).json));
		} catch {
			try {
				return bound(String(value));
			} catch {
				// Getters/toString on hostile page objects can throw; capture
				// degrades to a marker instead of ever reaching the page's call.
				return "[unserializable]";
			}
		}
	};

	const format = (args: unknown[]): string => args.map((a) => serialize(a)).join(" ").slice(0, TEXT_LIMIT);

	const deliver = (entry: ConsoleEntry): boolean => {
		if (!port) return false;
		try {
			port.postMessage({ magic: MAGIC, entry });
			return true;
		} catch {
			// A closed port throws — dropping one entry beats breaking the
			// page's console call.
			port = null;
			return false;
		}
	};

	const send = (entry: ConsoleEntry): void => {
		if (deliver(entry)) return;
		if (pending.length < PENDING_LIMIT) pending.push(entry);
	};

	const stopAsking = (): void => {
		if (helloTimer === undefined) return;
		clearInterval(helloTimer);
		helloTimer = undefined;
	};

	// Keep the first port of a given content-script instance: a duplicate reply
	// must not close the connection the backlog was already drained into. The
	// port is announced so the content script can release the ones it offered
	// but we did not take.
	const attach = (next: MessagePort, nonce: string | null): void => {
		if (port) return;
		port = next;
		peer = nonce;
		hellos = HELLO_ATTEMPTS;
		stopAsking();
		try {
			next.postMessage({ magic: MAGIC, ready: true, nonce: peer });
		} catch {
			port = null;
			return;
		}
		const backlog = pending;
		pending = [];
		for (let i = 0; i < backlog.length; i++) {
			if (!deliver(backlog[i])) {
				pending = backlog.slice(i);
				return;
			}
		}
	};

	const requestPort = (): void => {
		if (port) return;
		if (hellos >= HELLO_ATTEMPTS) {
			stopAsking();
			return;
		}
		hellos++;
		try {
			window.postMessage({ magic: MAGIC, requestPort: true, nonce: peer }, "*");
		} catch {
			// Nothing to do — capture stays unavailable on this page.
		}
	};

	// A different content-script instance means the extension reloaded: the port
	// we hold belongs to a dead script, so drop it and connect to the new one.
	const resetPeer = (nonce: string | null): void => {
		if (port) {
			try {
				port.postMessage({ magic: MAGIC, closed: true });
				port.close();
			} catch {
				// Already gone — nothing to release.
			}
		}
		port = null;
		peer = nonce;
		hellos = 0;
		requestPort();
	};

	const emit = (level: string, args: unknown[], source?: string): void => {
		if (emitting) return;
		emitting = true;
		try {
			const text = format(args);
			// Methods that print nothing on this call (groupEnd, countReset(),
			// time() start) would format as empty text — not worth a buffer slot.
			if (text.length === 0) return;
			const entry: ConsoleEntry = { t: Date.now(), level, text };
			if (source) entry.source = source;
			send(entry);
		} finally {
			emitting = false;
		}
	};

	// Level classification only — any console method not listed here is
	// recorded as "log", so future or nonstandard methods need no changes.
	const LEVELS: Record<string, string> = { debug: "debug", info: "info", warn: "warn", error: "error", trace: "trace" };

	// Enumerate instead of hardcoding method names: every function property of
	// the console object gets wrapped, whatever this browser provides.
	const names = Object.getOwnPropertyNames(console).filter(
		(name) => name !== "Console" && typeof (console as unknown as Record<string, unknown>)[name] === "function",
	);

	for (const name of names) {
		const original = (console as unknown as Record<string, (...args: unknown[]) => void>)[name].bind(console);
		const wrapped = (...args: unknown[]): void => {
			try {
				if (name === "assert") {
					// console.assert only prints on a failing condition — record
					// it the same way instead of on every call.
					if (!args[0]) {
						const rest = args.slice(1);
						emit("error", rest.length > 0 ? ["Assertion failed:", ...rest] : ["Assertion failed:"]);
					}
				} else {
					emit(LEVELS[name] || "log", args);
				}
			} catch {
				// Capture must never break the page's console call: swallow
				// anything the format path throws and still run the original.
			}
			original(...args);
		};
		Object.defineProperty(console, name, {
			value: wrapped,
			writable: true,
			enumerable: true,
			configurable: true,
		});
	}

	window.addEventListener("error", (event) => {
		const error = event.error instanceof Error ? event.error : new Error(event.message);
		emit("error", [error], "uncaught");
	});

	window.addEventListener("unhandledrejection", (event) => {
		emit("error", ["Unhandled rejection:", event.reason], "unhandled-rejection");
	});

	// Handshake only — never carries captured output. A port arrives in reply to
	// requestPort; a ping is the content script announcing itself, and a ping
	// from an instance we are not connected to means we must reconnect.
	window.addEventListener("message", (event) => {
		if (event.source !== window) return;
		const data = event.data as { magic?: string; nonce?: string; ping?: string } | undefined;
		if (!data || data.magic !== MAGIC) return;
		const next = event.ports && event.ports[0];
		if (next) {
			if (port && data.nonce !== peer) {
				resetPeer(data.nonce ?? null);
				return;
			}
			if (port) {
				// A surplus reply to an earlier request — release it, or the
				// content script keeps a port nothing will ever send on.
				try {
					next.close();
				} catch {
					// Already gone.
				}
				return;
			}
			attach(next, data.nonce ?? null);
			return;
		}
		if (data.ping === "culiq" && data.nonce !== peer) resetPeer(data.nonce ?? null);
	});

	requestPort();
	helloTimer = setInterval(requestPort, HELLO_INTERVAL);
})();
