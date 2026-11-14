import {
	type ContentEnvelope,
	type ContentResponse,
	isContentEnvelope,
} from "@shared/transport/content-rpc";
import {
	CONSOLE_MAGIC,
	isConsoleHandshakeMessage,
	isConsolePortLifecycle,
	isConsolePortMessage,
	type ConsoleRuntimeMessage,
} from "@shared/transport/console-rpc";
import { dispatch } from "./dom-driver";

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (r: ContentResponse) => void) => {
	if (!isContentEnvelope(message)) return false;
	const envelope = message as ContentEnvelope;
	void (async () => {
		try {
			const result = await dispatch(envelope.request);
			sendResponse({ ok: true, method: envelope.request.method, result } as ContentResponse);
		} catch (err) {
			sendResponse({
				ok: false,
				method: envelope.request.method,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	})();
	return true;
});

// Console capture runs over a private MessagePort, never the page's message
// bus: a page listener that logs the messages it sees would otherwise echo our
// own capture traffic back into the console, recursing forever. Only the
// handshake is public, and it carries no captured output.
let port: MessagePort | null = null;

const attachPort = (next: MessagePort): void => {
	next.onmessage = (event: MessageEvent) => {
		// The shim announces the port it settled on, and when it abandons one
		// (extension reload). Ports it did not take are released here, so a
		// raced handshake cannot leave entries going to a dead port.
		if (isConsolePortLifecycle(event.data)) {
			if (event.data.closed === true) {
				if (port === next) port = null;
				next.close();
				return;
			}
			if (port && port !== next) port.close();
			port = next;
			return;
		}
		if (!isConsolePortMessage(event.data)) return;
		const msg: ConsoleRuntimeMessage = { type: "console_entry", entry: event.data.entry };
		void chrome.runtime.sendMessage(msg).catch(() => {});
	};
};

// Each instance gets its own id so the shim can tell "the content script I am
// connected to" from "a newer content script that replaced it" (extension
// reload), and reconnects in the latter case.
const instanceId = crypto.randomUUID();

// Answer a port request from the shim. Sent on the page's bus, so a page that
// logs every message sees only this port-less handshake, never an entry.
const answerPortRequest = (): void => {
	const channel = new MessageChannel();
	attachPort(channel.port1);
	window.postMessage({ magic: CONSOLE_MAGIC, port: true, nonce: instanceId }, "*", [channel.port2]);
};

window.addEventListener("message", (event) => {
	if (event.source !== window) return;
	if (!isConsoleHandshakeMessage(event.data)) return;
	const handshake = event.data;
	if (handshake.requestPort !== true) return;
	// A request aimed at another instance (the shim reconnecting after an
	// extension reload) must not be answered by this one: the orphaned script
	// keeps listening, and whoever answers first would win the shim's port.
	if (handshake.nonce !== undefined && handshake.nonce !== instanceId) return;
	answerPortRequest();
});

// Announce this instance. A shim that loaded first asks for a port in reply; a
// shim still holding a port from a dead instance drops it and asks for a new one.
window.postMessage({ magic: CONSOLE_MAGIC, ping: "culiq", nonce: instanceId }, "*");
