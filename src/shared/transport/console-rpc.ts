/** Wire protocol between the MAIN-world console shim, the isolated content
 *  script and the service worker (runtime message). Console capture is a push
 *  stream, not request/response — so it does not go through the ContentRequest
 *  envelope used by click/type/read_dom.
 *
 *  Entries travel over a MessagePort the content script transfers to the shim.
 *  Only the handshake uses window.postMessage: a page listener that logs the
 *  messages it sees must not be able to feed capture traffic back into the
 *  console, which recursed without end. */

export const CONSOLE_MAGIC = "culiq.console.v1";

export type ConsoleLevel = "debug" | "log" | "info" | "warn" | "error" | "trace";

export interface ConsoleEntry {
	/** Epoch ms, taken in the page (main world) at call time. */
	t: number;
	level: ConsoleLevel;
	/** Serialized arguments joined with a space. */
	text: string;
	/** `uncaught` / `unhandled-rejection` when the entry came from an error event. */
	source?: "uncaught" | "unhandled-rejection";
}

/** Lifecycle message on a port, so both ends agree which port is live when the
 *  handshake races and more than one is offered. */
export interface ConsolePortLifecycle {
	magic: typeof CONSOLE_MAGIC;
	/** The shim settled on this port; the content script releases the others. */
	ready?: true;
	/** The shim is abandoning this port (extension reload) and reconnecting. */
	closed?: true;
	nonce?: string;
}

/** Message on the private port: the shim's only way of shipping an entry. */
export interface ConsolePortMessage {
	magic: typeof CONSOLE_MAGIC;
	entry: ConsoleEntry;
}

/** Handshake on the page's message bus — never carries captured output. */
export interface ConsoleHandshakeMessage {
	magic: typeof CONSOLE_MAGIC;
	/** Shim → content script: "I have no port, send one." */
	requestPort?: true;
	/** Content script → shim: "a port rides along in event.ports". */
	port?: true;
	/** Content script → shim: "a content script is up; connect to me." */
	ping?: "culiq";
	/** Content-script instance id: routes a request to the live instance, so a
	 *  script orphaned by an extension reload cannot answer for it. */
	nonce?: string;
}

/** Message the content script forwards to the service worker. */
export interface ConsoleRuntimeMessage {
	type: "console_entry";
	tabId?: number;
	frame?: number;
	entry: ConsoleEntry;
}

/** Validates a port lifecycle message from the shim. */
export function isConsolePortLifecycle(value: unknown): value is ConsolePortLifecycle {
	if (typeof value !== "object" || value === null) return false;
	const msg = value as { magic?: unknown; ready?: unknown; closed?: unknown };
	if (msg.magic !== CONSOLE_MAGIC) return false;
	return msg.ready === true || msg.closed === true;
}

const CONSOLE_LEVELS: readonly ConsoleLevel[] = ["debug", "log", "info", "warn", "error", "trace"];
const CONSOLE_SOURCES = ["uncaught", "unhandled-rejection"] as const;

/**
 * Validates a `console_entry` runtime message. The shim is injected into
 * arbitrary pages, so anything arriving on this channel is attacker-controlled:
 * an unchecked cast would let a page write arbitrary records into the persisted
 * buffer, which is later replayed to the model as page console output.
 */
export function isConsoleEntryMessage(value: unknown): value is ConsoleRuntimeMessage {
	if (typeof value !== "object" || value === null) return false;
	const msg = value as { type?: unknown; entry?: unknown };
	if (msg.type !== "console_entry") return false;
	const entry = msg.entry as { t?: unknown; level?: unknown; text?: unknown; source?: unknown } | null;
	if (typeof entry !== "object" || entry === null) return false;
	if (typeof entry.t !== "number" || !Number.isFinite(entry.t)) return false;
	if (typeof entry.text !== "string" || entry.text.length > CONSOLE_TEXT_LIMIT) return false;
	if (!CONSOLE_LEVELS.includes(entry.level as ConsoleLevel)) return false;
	if (entry.source !== undefined && !CONSOLE_SOURCES.includes(entry.source as (typeof CONSOLE_SOURCES)[number])) return false;
	return true;
}

/** Validates a message arriving on the private console port. */
export function isConsolePortMessage(value: unknown): value is ConsolePortMessage {
	if (typeof value !== "object" || value === null) return false;
	const msg = value as { magic?: unknown; entry?: unknown };
	if (msg.magic !== CONSOLE_MAGIC || typeof msg.entry !== "object" || msg.entry === null) return false;
	const entry = msg.entry as { t?: unknown; level?: unknown; text?: unknown; source?: unknown };
	return (
		typeof entry.t === "number" && Number.isFinite(entry.t) &&
		typeof entry.level === "string" &&
		["debug", "log", "info", "warn", "error", "trace"].includes(entry.level) &&
		typeof entry.text === "string" && entry.text.length <= CONSOLE_TEXT_LIMIT &&
		(entry.source === undefined || entry.source === "uncaught" || entry.source === "unhandled-rejection")
	);
}

/** Validates a handshake message on the page's window bus. */
export function isConsoleHandshakeMessage(value: unknown): value is ConsoleHandshakeMessage {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { magic?: unknown }).magic === CONSOLE_MAGIC
	);
}

/** Ring-buffer bounds kept in the service worker (per tab). */
export const CONSOLE_BUFFER_LIMIT = 500;
/** Per-entry text cap applied in the page before posting. */
export const CONSOLE_TEXT_LIMIT = 2_000;
