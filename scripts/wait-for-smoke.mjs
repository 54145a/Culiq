/**
 * Smoke test for waitForElement (src/content/wait-for.ts).
 *
 * The point of this helper is that a page can report `status: complete` long
 * before its data exists — SPAs paint a shell and fill it from an API after. A
 * fixed settle delay cannot cover that, so reading waits on a concrete element.
 *
 * Run: node scripts/wait-for-smoke.mjs
 */
import { waitForElement, DEFAULT_WAIT_TIMEOUT_MS } from "../src/content/wait-for.ts";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

/**
 * Fake document with a controllable match set. MutationObserver is stubbed
 * because the real one needs a DOM; the interval and timeout paths are what
 * carry the logic here.
 */
function makeDoc() {
	let present = new Set();
	const observers = [];
	globalThis.MutationObserver = /** @type {any} */ (class {
		constructor(cb) {
			this.cb = cb;
			this.connected = false;
			observers.push(this);
		}
		observe() {
			this.connected = true;
		}
		disconnect() {
			this.connected = false;
		}
	});
	return /** @type {any} */ ({
		documentElement: {},
		querySelector(sel) {
			if (sel === ":::bad") throw new Error("not a valid selector");
			return present.has(sel) ? { tagName: "DIV" } : null;
		},
		add(sel) {
			present.add(sel);
			for (const o of observers) if (o.connected) o.cb([]);
		},
		get observerCount() {
			return observers.filter((o) => o.connected).length;
		},
	});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Already present: resolves immediately, and must not hit the TDZ that
//    touching observer/poll/timer before assignment would cause.
{
	const doc = makeDoc();
	doc.add("#ready");
	const t0 = Date.now();
	const out = await waitForElement(doc, { selector: "#ready" });
	check("already-present resolves", out.found === true, JSON.stringify(out));
	check("already-present is immediate", Date.now() - t0 < 100, `${Date.now() - t0}ms`);
	check("already-present leaves no observer attached", doc.observerCount === 0, `observers: ${doc.observerCount}`);
}

// 2. Appears while waiting (via the mutation callback).
{
	const doc = makeDoc();
	const p = waitForElement(doc, { selector: "#later", timeoutMs: 2000 });
	await sleep(50);
	doc.add("#later");
	const out = await p;
	check("appearing selector is detected", out.found === true, JSON.stringify(out));
	check("detected before the timeout", out.elapsed < 1500, `${out.elapsed}ms`);
	check("observer detached after match", doc.observerCount === 0);
}

// 3. Never appears: reports found:false at the deadline instead of hanging.
{
	const doc = makeDoc();
	const t0 = Date.now();
	const out = await waitForElement(doc, { selector: "#never", timeoutMs: 250 });
	const elapsed = Date.now() - t0;
	check("missing selector reports found:false", out.found === false, JSON.stringify(out));
	check("returns at the timeout, not later", elapsed >= 240 && elapsed < 800, `${elapsed}ms`);
	check("observer detached after timeout", doc.observerCount === 0);
}

// 4. Invalid selector rejects rather than waiting out the timeout.
{
	const doc = makeDoc();
	let err = null;
	try {
		await waitForElement(doc, { selector: ":::bad", timeoutMs: 5000 });
	} catch (e) {
		err = e;
	}
	check("invalid selector rejects", err !== null);
	check("invalid selector names the selector", Boolean(err && /:::bad/.test(err.message)), err?.message);
	check("invalid selector does not leave an observer", doc.observerCount === 0);
}

// 5. Default timeout is the documented one.
{
	check("default timeout is 10s", DEFAULT_WAIT_TIMEOUT_MS === 10_000, String(DEFAULT_WAIT_TIMEOUT_MS));
}

// 6. A selector that appears just before the deadline still counts.
{
	const doc = makeDoc();
	const p = waitForElement(doc, { selector: "#late", timeoutMs: 400 });
	setTimeout(() => doc.add("#late"), 250);
	const out = await p;
	check("late arrival still resolves as found", out.found === true, JSON.stringify(out));
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
