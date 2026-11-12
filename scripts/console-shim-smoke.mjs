// @ts-nocheck
/**
 * Smoke test for the page-side console capture (public/console-shim.js).
 *
 * Regression: the shim used to ship entries over window.postMessage. A page
 * that logs the messages it receives (common in dev pages and SDKs) fed our own
 * entries back into console.*, which the shim captured and posted again — an
 * endless capture → echo → capture loop that never terminates, because each
 * echo is a new entry rather than a repeat of the same one.
 *
 * Capture now rides a MessagePort the content script transfers to the shim, so
 * page listeners cannot observe it at all. This test runs the real shim file in
 * a VM with a page that listens to the message bus, and pins:
 *   1. a listener that logs entries gets exactly one entry, not a storm
 *   2. capture still works when the shim loads before the content script
 *   3. re-injection of the shim does not double-wrap console methods
 *   4. a console call re-entered from serialization (toJSON) does not recurse
 *   5. a content-script reload reconnects the shim to the new instance
 *
 * Run: node scripts/console-shim-smoke.mjs
 */
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const SHIM = readFileSync(new URL("../public/console-shim.js", import.meta.url), "utf8");
const MAGIC = "culiq.console.v1";
const METHODS = [
	"log", "info", "warn", "error", "debug", "trace", "dir", "table",
	"group", "groupCollapsed", "groupEnd", "assert", "count", "countReset",
	"time", "timeEnd", "timeLog",
];

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

/** A page world: a fake window (async postMessage, MessageChannel handshake),
 *  a console the shim can wrap, and a page listener the test controls. */
function makePage() {
	const listeners = { message: [], error: [], unhandledrejection: [] };
	const tasks = [];
	const relayed = [];
	let pageConsoleCalls = 0;
	let runaway = false;
	const BUDGET = 5000;

	const consoleObj = {};
	for (const name of METHODS) {
		consoleObj[name] = () => {
			pageConsoleCalls++;
			// A real page would keep looping; cap it so a regression fails the
			// assertion instead of hanging the test run.
			if (pageConsoleCalls > BUDGET) runaway = true;
		};
	}

	// Stand-in for the isolated content script: answers port requests and
	// collects what arrives on the port.
	const channels = [];
	/** Ports the shim announced as live — exactly one may survive a race. */
	const readyPorts = new Set();
	const attachContentScript = (instanceId) => {
		let port = null;
		const answer = () => {
			const channel = new MessageChannel();
			channels.push(channel);
			// Mirror the real content script: the shim announces which port it
			// took, and the ones it did not take are released here.
			channel.port1.onmessage = (event) => {
				const data = event.data;
				if (data && data.magic === MAGIC && (data.ready === true || data.closed === true)) {
					if (data.closed === true) {
						if (port === channel.port1) port = null;
						readyPorts.delete(channel.port1);
						channel.port1.close();
						return;
					}
					if (port && port !== channel.port1) port.close();
					port = channel.port1;
					readyPorts.add(channel.port1);
					return;
				}
				if (data && data.magic === MAGIC && data.entry) relayed.push(data.entry);
			};
			windowObj.postMessage({ magic: MAGIC, port: true, nonce: instanceId }, "*", [channel.port2]);
		};
		listeners.message.push((event) => {
			if (event.source !== windowObj) return;
			if (!event.data || event.data.magic !== MAGIC) return;
			if (event.data.requestPort !== true) return;
			if (event.data.nonce !== undefined && event.data.nonce !== instanceId) return;
			answer();
		});
		windowObj.postMessage({ magic: MAGIC, ping: "culiq", nonce: instanceId }, "*");
	};

	const windowObj = {
		addEventListener(type, fn) {
			(listeners[type] ||= []).push(fn);
		},
		postMessage(data, _origin, transfer) {
			const ports = transfer ?? [];
			tasks.push(() => {
				const event = { source: windowObj, data, ports };
				for (const fn of [...listeners.message]) fn(event);
			});
		},
	};

	const context = createContext({
		window: windowObj,
		console: consoleObj,
		MessageChannel,
		Set,
		JSON,
		Date,
		Error,
		Array,
		Object,
		String,
		Symbol,
		setTimeout,
		clearTimeout,
		// The shim retries the handshake on an interval; unref it so a pending
		// retry never keeps the test process alive.
		setInterval: (fn, ms) => {
			const timer = setInterval(fn, ms);
			timer.unref?.();
			return timer;
		},
		clearInterval,
	});

	const page = {
		window: windowObj,
		console: consoleObj,
		relayed,
		attachContentScript,
		injectShim: () => runInContext(SHIM, context, { filename: "console-shim.js" }),
		/** Run queued message tasks until the queue drains. */
		drain() {
			let guard = 0;
			while (tasks.length > 0) {
				if (guard++ > 10_000) return false;
				tasks.shift()();
			}
			return true;
		},
		get pageConsoleCalls() {
			return pageConsoleCalls;
		},
		get runaway() {
			return runaway;
		},
		get readyPorts() {
			return readyPorts.size;
		},
		close() {
			for (const channel of channels) {
				channel.port1.close();
				channel.port2.close();
			}
			readyPorts.clear();
		},
		async flush() {
			for (let i = 0; i < 3; i++) {
				page.drain();
				await settle();
			}
		},
	};

	return page;
}

/** MessagePort delivery is its own task, so a macrotask tick is needed between
 *  a postMessage drain and reading what arrived on the port. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// 1. A page listener that logs every captured entry it sees. Before the fix
//    this recursed until the budget blew; now the page never sees an entry.
{
	const page = makePage();
	page.attachContentScript("cs-1");
	page.injectShim();
	await page.flush();
	page.window.addEventListener("message", (event) => {
		if (event.data && event.data.entry) page.console.log(event.data.entry);
	});
	page.console.log("page logs once");
	await page.flush();
	await settle();
	await page.flush();
	check("echoing listener does not recurse", !page.runaway && page.pageConsoleCalls === 1, `console calls: ${page.pageConsoleCalls}`);
	check("echoing listener still captures the entry", page.relayed.length === 1 && page.relayed[0].text === "page logs once", JSON.stringify(page.relayed));
	page.close();
}

// 2. The shim installs before the content script (registration gap): the entry
//    logged in between must not be lost once the port arrives.
{
	const page = makePage();
	page.injectShim();
	await page.flush();
	page.console.log("before content script");
	await page.flush();
	page.attachContentScript("cs-2");
	await page.flush();
	check("early entries survive until the port arrives", page.relayed.some((e) => e.text === "before content script"), JSON.stringify(page.relayed));
	page.console.log("after content script");
	await page.flush();
	check("capture continues after the port arrives", page.relayed.some((e) => e.text === "after content script"), JSON.stringify(page.relayed));
	page.close();
}

// 3. Re-injection (the SW calls ensureConsoleShim on tabs that predate it) must
//    not wrap the already-wrapped methods again.
{
	const page = makePage();
	page.attachContentScript("cs-3");
	page.injectShim();
	page.injectShim();
	await page.flush();
	page.console.log("once");
	await page.flush();
	const texts = page.relayed.map((e) => e.text);
	check("re-injection does not double-wrap", texts.filter((t) => t === "once").length === 1, JSON.stringify(texts));
	page.close();
}

// 4. Serializing an argument runs page code; if that code logs, the nested call
//    must not re-enter capture (which would recurse through JSON.stringify).
{
	const page = makePage();
	page.attachContentScript("cs-4");
	page.injectShim();
	await page.flush();
	const evil = {
		toJSON() {
			page.console.log("nested log from toJSON");
			return 1;
		},
	};
	page.console.log("payload", evil);
	await page.flush();
	check("serialization re-entrancy is bounded", !page.runaway, `console calls: ${page.pageConsoleCalls}`);
	check("outer call is captured", page.relayed.some((e) => e.text === "payload 1"), JSON.stringify(page.relayed));
	check("nested call reaches the page's console", page.pageConsoleCalls >= 2, `console calls: ${page.pageConsoleCalls}`);
	page.close();
}

// 5. Extension reload: a new content-script instance pings, the shim drops its
//    dead port and reconnects, and the orphaned instance cannot steal the port.
{
	const page = makePage();
	page.attachContentScript("cs-old");
	page.injectShim();
	await page.flush();
	page.console.log("from old instance");
	await page.flush();
	const beforeReload = page.relayed.length;

	page.attachContentScript("cs-new");
	await page.flush();
	page.console.log("after reload");
	await page.flush();
	const after = page.relayed.slice(beforeReload).map((e) => e.text);
	check("shim reconnects to a reloaded content script", after.includes("after reload"), JSON.stringify(after));
	page.close();
}

// 6. A port request answered twice (the ping and a retry racing) must leave both
//    ends on the same port, or entries would go to a port the content script
//    already released.
{
	const page = makePage();
	// Two content scripts on the same instance id (a reload that reused the id)
	// both answer every request: the shim takes one port, so the other must be
	// released rather than left as a black hole for entries.
	page.attachContentScript("cs-race");
	page.attachContentScript("cs-race");
	page.injectShim();
	await page.flush();
	page.console.log("after race");
	await page.flush();
	check("a doubly answered handshake keeps capture working", page.relayed.some((e) => e.text === "after race"), JSON.stringify(page.relayed));
	check("a doubly answered handshake announces exactly one live port", page.readyPorts === 1, `live ports: ${page.readyPorts}`);
	page.close();
}

// 7. Level classification still holds.
{
	const page = makePage();
	page.attachContentScript("cs-6");
	page.injectShim();
	await page.flush();
	page.console.warn("careful");
	page.console.assert(false, "must hold");
	page.console.assert(true, "not logged");
	await page.flush();
	const byLevel = page.relayed.map((e) => `${e.level}:${e.text}`);
	check("levels are classified", byLevel.includes("warn:careful"), JSON.stringify(byLevel));
	check("failing assert is captured", byLevel.some((t) => t.startsWith("error:Assertion failed:")), JSON.stringify(byLevel));
	check("passing assert is not captured", !byLevel.some((t) => t.includes("not logged")), JSON.stringify(byLevel));

	page.close();
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
