/**
 * Guards the two places where page-controlled console data enters the service
 * worker: validation of the `console_entry` message, and the buffer's total
 * size budget.
 *
 * The shim runs in arbitrary pages, so `console_entry` messages are
 * attacker-controlled. An unchecked cast into `recordConsoleMessage` would let
 * a page write arbitrary records into `chrome.storage.session`, which
 * `read_console` later replays to the model as page output.
 *
 * The buffer also needs a *total* bound, not just a per-tab one: 20 tabs x 500
 * entries x 2,000 chars is ~20M characters before JSON overhead, well past the
 * 10MB session-storage quota. Once over quota the flush fails silently, so
 * captured logs stop surviving a service-worker restart.
 *
 * Run: node --import ./scripts/shared-alias-loader.mjs scripts/console-buffer-smoke.mjs
 */
import { isConsoleEntryMessage } from "../src/shared/transport/console-rpc.ts";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

// 1. Well-formed entries pass.
{
	const valid = { type: "console_entry", entry: { t: 1, level: "log", text: "hi" } };
	check("accepts a minimal valid entry", isConsoleEntryMessage(valid));
	check("accepts an uncaught error entry", isConsoleEntryMessage({ type: "console_entry", entry: { t: 1, level: "error", text: "boom", source: "uncaught" } }));
	check("accepts an unhandled-rejection entry", isConsoleEntryMessage({ type: "console_entry", entry: { t: 1, level: "error", text: "x", source: "unhandled-rejection" } }));
	for (const level of ["debug", "log", "info", "warn", "error", "trace"]) {
		check(`accepts level ${level}`, isConsoleEntryMessage({ type: "console_entry", entry: { t: 1, level, text: "x" } }));
	}
}

// 2. Malformed entries are rejected rather than coerced.
{
	const cases = [
		["null", null],
		["a string", "console_entry"],
		["wrong type tag", { type: "something_else", entry: { t: 1, level: "log", text: "x" } }],
		["missing entry", { type: "console_entry" }],
		["null entry", { type: "console_entry", entry: null }],
		["missing text", { type: "console_entry", entry: { t: 1, level: "log" } }],
		["non-string text", { type: "console_entry", entry: { t: 1, level: "log", text: 42 } }],
		["missing timestamp", { type: "console_entry", entry: { level: "log", text: "x" } }],
		["NaN timestamp", { type: "console_entry", entry: { t: Number.NaN, level: "log", text: "x" } }],
		["unknown level", { type: "console_entry", entry: { t: 1, level: "fatal", text: "x" } }],
		["non-string level", { type: "console_entry", entry: { t: 1, level: 3, text: "x" } }],
		["unknown source", { type: "console_entry", entry: { t: 1, level: "log", text: "x", source: "injected" } }],
		["text past the per-entry cap", { type: "console_entry", entry: { t: 1, level: "log", text: "x".repeat(2_001) } }],
	];
	for (const [label, value] of cases) {
		check(`rejects ${label}`, !isConsoleEntryMessage(value), JSON.stringify(value));
	}
}

// 3. The buffer keeps a total budget, not just a per-tab count.
{
	const source = await import("node:fs").then((fs) =>
		fs.readFileSync(new URL("../src/background/console-buffer.ts", import.meta.url), "utf8"),
	);
	const limit = Number(/const TOTAL_CHARS_LIMIT = ([\d_]+)/.exec(source)?.[1]?.replace(/_/g, "") ?? NaN);
	check("declares a total character budget", Number.isFinite(limit) && limit > 0, String(limit));

	// The budget must sit below the 10MB quota with room for JSON overhead, and
	// must actually be able to bind before the per-tab cap does.
	const worstCase = 20 * 500 * 2_000;
	check("the budget is smaller than the unbounded worst case", limit < worstCase, `${limit} vs ${worstCase}`);
	check("the budget leaves headroom under the 10MB quota", limit < 10 * 1024 * 1024, String(limit));
	check("trimming applies the budget", /TOTAL_CHARS_LIMIT/.test(source.slice(source.indexOf("function trimTabs"))));
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
