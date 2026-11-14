import type {
	ClickResult,
	ContentRequest,
	ContentResultMap,
	ElementSummary,
	ReadDomResult,
	TypeResult,
} from "@shared/transport/content-rpc";
import Defuddle from "defuddle";
import { createMarkdownContent } from "defuddle/full";

const HTML_SNIPPET_LIMIT = 240;
const TEXT_SNIPPET_LIMIT = 200;
const DEFAULT_READ_MAX = 8_000;

export async function dispatch(request: ContentRequest): Promise<ContentResultMap[ContentRequest["method"]]> {
	switch (request.method) {
		case "click":
			return click(request);
		case "type":
			return type(request);
		case "read_dom":
			return readDom(request);
	}
}

/**
 * Narrow a selector's matches down to the one the agent meant.
 *
 * CSS-in-JS pages reuse hashed class names across unrelated elements, so a
 * selector taken straight from `read_dom` can match many nodes. Rather than
 * forcing the agent to invent a more specific selector (which it cannot do
 * reliably), let it disambiguate by visible text or position.
 */
function resolveTarget(
	selector: string,
	opts: { targetText?: string; index?: number },
): { el: Element; nodes: Element[] } {
	const nodes = safeQueryAll(selector);
	if (nodes.length === 0) throw new Error(`No element matches selector: ${selector}`);

	if (opts.targetText !== undefined) {
		const needle = opts.targetText.trim().toLowerCase();
		const hits = nodes.filter((n) => (n.textContent ?? "").trim().toLowerCase().includes(needle));
		if (hits.length === 1) return { el: hits[0], nodes };
		if (hits.length === 0) {
			const seen = nodes.slice(0, 10).map((n) => `- ${trim(n.textContent ?? "", 80)}`).join("\n");
			throw new Error(`Selector "${selector}" matched ${nodes.length} elements, none containing text "${opts.targetText}". Visible texts:\n${seen}`);
		}
		throw new Error(
			`Selector "${selector}" matched ${hits.length} elements containing text "${opts.targetText}". Add index:\n${hits
				.slice(0, 10)
				.map((n, i) => `[${i}] ${trim(n.textContent ?? "", 80)}`)
				.join("\n")}`,
		);
	}

	if (opts.index !== undefined) {
		const i = Math.floor(opts.index);
		if (i < 0 || i >= nodes.length) {
			throw new Error(`index ${i} is out of range: selector "${selector}" matched ${nodes.length} elements.`);
		}
		return { el: nodes[i], nodes };
	}

	if (nodes.length > 1) {
		const lines = nodes.slice(0, 10).map((n, i) => {
			const m = summarize(n);
			return `[${i}] <${m.tagName}${m.id ? `#${CSS.escape(m.id)}` : ""}${m.classes.length ? `.${m.classes.map(CSS.escape).join(".")}` : ""}>${m.text ? ` — ${m.text}` : ""}`;
		});
		throw new Error(
			`Selector "${selector}" matched ${nodes.length} elements. Pass \`targetText\` to pick by visible text, or \`index\` to pick by position:\n${lines.join("\n")}`,
		);
	}
	return { el: nodes[0], nodes };
}

function click(req: Extract<ContentRequest, { method: "click" }>): ClickResult {
	const { el } = resolveTarget(req.selector, { targetText: req.targetText, index: req.index });
	scrollIntoCenter(el);
	const target = el as HTMLElement;
	if (typeof target.click !== "function") {
		throw new Error(`Element is not clickable: <${el.tagName.toLowerCase()}>`);
	}
	target.click();
	return { selector: req.selector, target: summarize(el) };
}

function type(req: Extract<ContentRequest, { method: "type" }>): TypeResult {
	const { el } = resolveTarget(req.selector, { targetText: req.targetText, index: req.index });
	scrollIntoCenter(el);

	let finalValue = "";
	let submitted = false;

	if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
		el.focus();
		if (req.clear !== false) el.value = "";
		insertValue(el, req.text);
		finalValue = el.value;
		if (req.submit) submitted = submitForm(el);
	} else if (el instanceof HTMLElement && el.isContentEditable) {
		el.focus();
		if (req.clear !== false) el.textContent = "";
		const range = document.createRange();
		range.selectNodeContents(el);
		range.collapse(false);
		const sel = window.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand("insertText", false, req.text);
		finalValue = el.textContent ?? "";
	} else {
		throw new Error(`Element is not typeable: <${el.tagName.toLowerCase()}>`);
	}

	return {
		selector: req.selector,
		target: summarize(el),
		submitted,
		finalValue,
	};
}

function readDom(req: Extract<ContentRequest, { method: "read_dom" }>): ReadDomResult {
	const mode = req.mode ?? "markdown";
	const maxChars = req.maxChars ?? DEFAULT_READ_MAX;
	const root = req.selector ? safeQueryAll(req.selector)[0] : document.body;
	if (!root) {
		throw new Error(req.selector ? `No element matches selector: ${req.selector}` : "document.body unavailable");
	}

	let content: string;
	if (mode === "markdown") {
		const defuddle = new Defuddle(document, { contentSelector: req.selector });
		const result = defuddle.parse();
		content = result.contentMarkdown ?? createMarkdownContent(result.content, location.href);
	} else if (mode === "html") {
		content = (root as Element).outerHTML;
	} else if (mode === "readable_html") {
		const defuddle = new Defuddle(document, { contentSelector: req.selector });
		const result = defuddle.parse();
		content = result.content;
	} else {
		content = outline(root as Element, 0);
	}

	const truncated = content.length > maxChars;
	if (truncated) content = `${content.slice(0, maxChars)}\n…[truncated ${content.length - maxChars} more chars]`;

	return {
		url: location.href,
		title: document.title,
		mode,
		scope: req.selector ? "selector" : "document",
		content,
		chars: content.length,
		truncated,
	};
}

function safeQueryAll(selector: string): Element[] {
	try {
		return Array.from(document.querySelectorAll(selector));
	} catch (err) {
		throw new Error(`Invalid selector "${selector}": ${err instanceof Error ? err.message : String(err)}`);
	}
}

function summarize(el: Element): ElementSummary {
	const rect = el.getBoundingClientRect();
	const visible = isVisible(el, rect);
	const tag = el.tagName.toLowerCase();
	const attrs: Record<string, string> = {};
	for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
	const text = trim(el.textContent ?? "", TEXT_SNIPPET_LIMIT);
	const outerHtml = trim((el as Element).outerHTML, HTML_SNIPPET_LIMIT);
	const disabled =
		(el as HTMLButtonElement | HTMLInputElement).disabled === true || el.getAttribute("aria-disabled") === "true";

	return {
		tagName: tag,
		id: el.id || null,
		classes: Array.from(el.classList),
		role: el.getAttribute("role"),
		text,
		attrs,
		rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
		visible,
		disabled,
		outerHtmlSnippet: outerHtml,
	};
}

function isVisible(el: Element, rect: DOMRect): boolean {
	if (rect.width === 0 && rect.height === 0) return false;
	const style = window.getComputedStyle(el as Element);
	if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
	return true;
}

function trim(s: string, n: number): string {
	const t = s.replace(/\s+/g, " ").trim();
	if (t.length <= n) return t;
	return `${t.slice(0, n)}…`;
}

function scrollIntoCenter(el: Element): void {
	try {
		el.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center", inline: "center" });
	} catch {
		el.scrollIntoView();
	}
}

function insertValue(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
	// oxlint-disable-next-line typescript/unbound-method -- .call() explicitly binds `this`
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) setter.call(el, (el.value ?? "") + text);
	else el.value = (el.value ?? "") + text;
	el.dispatchEvent(new Event("input", { bubbles: true }));
	el.dispatchEvent(new Event("change", { bubbles: true }));
}

function submitForm(el: HTMLInputElement | HTMLTextAreaElement): boolean {
	const form = el.form;
	if (form) {
		if (form.requestSubmit) form.requestSubmit(); else form.submit();
		return true;
	}
	const enter = (type: "keydown" | "keyup") =>
		new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true });
	el.dispatchEvent(enter("keydown"));
	el.dispatchEvent(enter("keyup"));
	return false;
}

/** Selector → match count, so repeated lookups during one outline walk stay cheap. */
const selectorCounts = new Map<string, number>();

function countMatches(selector: string): number {
	const cached = selectorCounts.get(selector);
	if (cached !== undefined) return cached;
	let count: number;
	try {
		count = document.querySelectorAll(selector).length;
	} catch {
		count = -1;
	}
	selectorCounts.set(selector, count);
	return count;
}

/** A selector is usable only when it resolves to this element and nothing else. */
function isUnique(selector: string, el: Element): boolean {
	return countMatches(selector) === 1 && document.querySelector(selector) === el;
}

/**
 * A CSS selector that matches exactly this element.
 *
 * Short forms (`#id`, `tag.class`) are preferred but only returned when they are
 * actually unique. CSS-in-JS pages reuse hashed class names across unrelated
 * elements, so a class-based selector can match a dozen siblings — handing that
 * to the agent makes every `click` fail with "matched N elements" even though it
 * followed the instruction to take selectors from the outline.
 *
 * When the short form is ambiguous, keep the element's own class in the path
 * (it still narrows the tree) and add `:nth-of-type` only where siblings of the
 * same tag force it, walking up until the path is unique.
 */
function cssSelector(el: Element): string {
	const tag = el.tagName.toLowerCase();
	if (el.id) {
		const byId = `${tag}#${CSS.escape(el.id)}`;
		if (isUnique(byId, el)) return byId;
	}
	const classes = Array.from(el.classList).map(CSS.escape);
	const ownClass = classes.length > 0 ? `.${classes.join(".")}` : "";
	if (ownClass && isUnique(`${tag}${ownClass}`, el)) return `${tag}${ownClass}`;

	const parts: string[] = [];
	let cur: Element | null = el;
	while (cur && cur !== document.documentElement) {
		const name = cur.tagName.toLowerCase();
		if (cur !== el && cur.id) {
			const anchor = `${name}#${CSS.escape(cur.id)}`;
			if (isUnique(anchor, cur)) {
				parts.unshift(anchor);
				break;
			}
		}
		// Keep the target's own class: it is the most stable part of the path.
		const seg = cur === el ? `${name}${ownClass}` : name;
		const parent: HTMLElement | null = cur.parentElement;
		if (!parent) {
			parts.unshift(seg);
			break;
		}
		const tagName = cur.tagName;
		const sameTag = Array.from(parent.children).filter((c: Element) => c.tagName === tagName);
		parts.unshift(sameTag.length > 1 ? `${seg}:nth-of-type(${sameTag.indexOf(cur) + 1})` : seg);
		const candidate = parts.join(" > ");
		if (isUnique(candidate, el)) return candidate;
		cur = parent;
	}
	return parts.join(" > ");
}

function outline(root: Element, depth: number): string {
	selectorCounts.clear();
	const lines: string[] = [];
	const INTERESTING = new Set([
		"H1",
		"H2",
		"H3",
		"H4",
		"H5",
		"H6",
		"A",
		"BUTTON",
		"INPUT",
		"TEXTAREA",
		"SELECT",
		"LABEL",
		"FORM",
		"NAV",
		"MAIN",
		"SECTION",
		"ARTICLE",
		"ASIDE",
		"HEADER",
		"FOOTER",
	]);
	const walk = (el: Element, d: number) => {
		const tag = el.tagName;
		if (INTERESTING.has(tag)) {
			const id = el.id ? `#${el.id}` : "";
			const cls = el.classList.length > 0 ? `.${Array.from(el.classList).slice(0, 2).join(".")}` : "";
			const txt = trim(el.textContent ?? "", 80);
			const sel = cssSelector(el);
			lines.push(`${"  ".repeat(d)}${tag.toLowerCase()}${id}${cls}${txt ? ` — ${txt}` : ""}  [${sel}]`);
		}
		for (const child of Array.from(el.children)) walk(child, INTERESTING.has(tag) ? d + 1 : d);
	};
	walk(root, depth);
	return lines.join("\n");
}
