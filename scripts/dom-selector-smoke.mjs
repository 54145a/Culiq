/**
 * Smoke test for outline selector generation and click/type disambiguation
 * (src/content/selector.ts).
 *
 * Regression: cssSelector() returned `tag.class1.class2` whenever an element had
 * classes, without checking that it matched one element. CSS-in-JS pages reuse
 * hashed class names across unrelated nodes, so the outline printed the same
 * selector for five different links. The system prompt tells the agent to take
 * selectors from the outline and never guess, so the agent complied and every
 * click failed with "matched 5 elements".
 *
 * Run: node scripts/dom-selector-smoke.mjs
 */
import { createSelectorBuilder, resolveTarget } from "../src/content/selector.ts";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

// ---------------------------------------------------------------------------
// Minimal DOM. Selector matching covers exactly what the builder emits:
// `tag`, `tag#id`, `tag.c1.c2`, `tag:nth-of-type(n)`, and `a > b` chains.
// ---------------------------------------------------------------------------

/**
 * @param {string} tag
 * @param {{ id?: string, classes?: string[], text?: string }} [opts]
 * @returns {any}
 */
function makeEl(tag, { id = "", classes = [], text = "" } = {}) {
	const el = {
		tagName: tag.toUpperCase(),
		id,
		_ownText: text,
		children: [],
		parentElement: null,
		get textContent() {
			return this._ownText + this.children.map((c) => c.textContent).join("");
		},
	};
	el._classes = classes;
	el.classList = classes;
	el.classList.length = classes.length;
	return el;
}

const append = (parent, child) => {
	child.parentElement = parent;
	parent.children.push(child);
	return child;
};

function parseSelector(sel) {
	return sel.split(" > ").map((part) => {
		const m = /^([a-z0-9]+)(?:#([\w-]+))?((?:\.[\w-]+)*)(?::nth-of-type\((\d+)\))?$/i.exec(part.trim());
		if (!m) throw new Error(`unsupported selector in test engine: ${part}`);
		return {
			tag: m[1].toLowerCase(),
			id: m[2],
			classes: m[3] ? m[3].split(".").filter(Boolean) : [],
			nth: m[4] ? Number(m[4]) : undefined,
		};
	});
}

const matchesSimple = (el, s) => {
	if (el.tagName.toLowerCase() !== s.tag) return false;
	if (s.id && el.id !== s.id) return false;
	for (const c of s.classes) if (!el._classes.includes(c)) return false;
	return true;
};

function matchChain(el, chain) {
	const last = chain[chain.length - 1];
	if (!matchesSimple(el, last)) return false;
	if (last.nth !== undefined) {
		const sibs = el.parentElement ? el.parentElement.children.filter((c) => c.tagName === el.tagName) : [el];
		if (sibs.indexOf(el) + 1 !== last.nth) return false;
	}
	let cur = el;
	for (let i = chain.length - 2; i >= 0; i--) {
		let p = cur.parentElement;
		let found = null;
		while (p) {
			if (matchesSimple(p, chain[i])) {
				found = p;
				break;
			}
			p = p.parentElement;
		}
		if (!found) return false;
		cur = found;
	}
	return true;
}

/**
 * A partial Document: only the members the selector code touches. Callers cast,
 * because the point of the stub is that it is not a real DOM.
 * @param {any} root
 * @returns {any}
 */
function makeDoc(root) {
	const all = () => {
		const out = [];
		(function walk(e) {
			out.push(e);
			for (const c of e.children) walk(c);
		})(root);
		return out;
	};
	const doc = {
		documentElement: root,
		querySelectorAll: (sel) => {
			const chain = parseSelector(sel);
			return all().filter((e) => matchChain(e, chain));
		},
		querySelector: (sel) => doc.querySelectorAll(sel)[0] ?? null,
	};
	return doc;
}

// The module uses the global CSS.escape; provide it for Node.
globalThis.CSS = /** @type {any} */ ({ escape: (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c}`) });

// ---------------------------------------------------------------------------
// Fixture shaped like the Alibaba console that exposed the bug
// ---------------------------------------------------------------------------

function alibabaConsole() {
	const root = makeEl("html");
	const body = append(root, makeEl("body"));
	const nav = append(body, makeEl("div", { classes: ["nav"] }));
	const labels = ["大模型服务平台百炼", "云服务器 ECS", "专有网络VPC", "云效", "访问控制"];
	const links = labels.map((t) => append(nav, makeEl("a", { classes: ["sc-CB-brCFrO", "CB-eKhFDN"], text: t })));
	const wrap = append(body, makeEl("div", { id: "unique-wrap" }));
	const btn = append(wrap, makeEl("button", { classes: ["btn-primary"], text: "唯一按钮" }));
	return { root, links, btn };
}

// ---------------------------------------------------------------------------
// 1. Every outline selector must be unique
// ---------------------------------------------------------------------------

{
	const { root, links, btn } = alibabaConsole();
	const doc = makeDoc(root);
	const { cssSelector } = createSelectorBuilder(doc);

	const seen = new Set();
	for (const link of links) {
		const sel = cssSelector(link);
		const matched = doc.querySelectorAll(sel);
		check(`selector for "${link._ownText}" is unique`, matched.length === 1 && matched[0] === link, `${sel} matched ${matched.length}`);
		check(`selector for "${link._ownText}" is distinct`, !seen.has(sel), `duplicate selector ${sel}`);
		seen.add(sel);
	}

	const btnSel = cssSelector(btn);
	check("a genuinely unique class selector stays short", btnSel === "button.btn-primary", `got ${btnSel}`);
	check("unique class selector still matches", doc.querySelectorAll(btnSel).length === 1);
}

// ---------------------------------------------------------------------------
// 2. Already-unique short forms must not gain noise
// ---------------------------------------------------------------------------

{
	const root = makeEl("html");
	const body = append(root, makeEl("body"));
	const sole = append(body, makeEl("button", { id: "submit", classes: ["primary"], text: "Go" }));
	const doc = makeDoc(root);
	const { cssSelector } = createSelectorBuilder(doc);
	check("id selector is used when unique", cssSelector(sole) === "button#submit", cssSelector(sole));
}

// ---------------------------------------------------------------------------
// 3. A unique element among duplicates elsewhere keeps its short form
// ---------------------------------------------------------------------------

{
	const root = makeEl("html");
	const body = append(root, makeEl("body"));
	append(body, makeEl("a", { classes: ["shared"], text: "one" }));
	append(body, makeEl("a", { classes: ["shared"], text: "two" }));
	const lone = append(body, makeEl("a", { classes: ["solo"], text: "three" }));
	const doc = makeDoc(root);
	const { cssSelector } = createSelectorBuilder(doc);
	check("unique class among duplicated classes stays short", cssSelector(lone) === "a.solo", cssSelector(lone));
}

// ---------------------------------------------------------------------------
// 4. resolveTarget: targetText / index disambiguation
// ---------------------------------------------------------------------------

{
	const { root, links } = alibabaConsole();
	const doc = makeDoc(root);
	const shared = "a.sc-CB-brCFrO.CB-eKhFDN";

	const byText = resolveTarget(doc, shared, { targetText: "云服务器 ECS" });
	check("targetText picks the intended element", byText.el === links[1], `picked ${/** @type {any} */ (byText.el)._ownText}`);

	const byTextLoose = resolveTarget(doc, shared, { targetText: "ecs" });
	check("targetText is case-insensitive and substring-based", byTextLoose.el === links[1], `picked ${/** @type {any} */ (byTextLoose.el)._ownText}`);

	const byIndex = resolveTarget(doc, shared, { index: 2 });
	check("index picks by position", byIndex.el === links[2], `picked ${/** @type {any} */ (byIndex.el)._ownText}`);

	const catchErr = (fn) => {
		try {
			fn();
			return null;
		} catch (e) {
			return e;
		}
	};

	const ambiguous = catchErr(() => resolveTarget(doc, shared, {}));
	check("ambiguous selector without disambiguation throws", ambiguous !== null);
	check("ambiguity error names both options", Boolean(ambiguous && /targetText/.test(ambiguous.message) && /index/.test(ambiguous.message)), ambiguous?.message);
	check("ambiguity error lists the matches", Boolean(ambiguous && /大模型服务平台百炼/.test(ambiguous.message)), ambiguous?.message);

	const miss = catchErr(() => resolveTarget(doc, shared, { targetText: "does not exist" }));
	check("missing targetText lists the visible texts", Boolean(miss && /大模型服务平台百炼/.test(miss.message)), miss?.message);

	const range = catchErr(() => resolveTarget(doc, shared, { index: 99 }));
	check("out-of-range index is rejected", Boolean(range && /out of range/.test(range.message)), range?.message);

	const none = catchErr(() => resolveTarget(doc, "a.nope", {}));
	check("no match is reported", Boolean(none && /No element matches/.test(none.message)), none?.message);

	const single = resolveTarget(doc, "a:nth-of-type(2)", {});
	check("a unique selector resolves without options", single.nodes.length === 1 && single.el === links[1]);
}

// ---------------------------------------------------------------------------
// 5. A selector unique at first stays unique after the cache is rebuilt
// ---------------------------------------------------------------------------

{
	const { root, links } = alibabaConsole();
	const doc = makeDoc(root);
	const first = createSelectorBuilder(doc);
	const before = first.cssSelector(links[3]);
	const second = createSelectorBuilder(doc);
	const after = second.cssSelector(links[3]);
	check("selector generation is deterministic", before === after, `${before} vs ${after}`);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
