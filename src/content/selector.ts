/**
 * Selector generation and target resolution for the content script's DOM tools.
 *
 * Kept separate from dom-driver so it can be tested without a browser: the
 * functions take `document` as an argument instead of reading the global.
 */

/** How to pick one element when a selector matches several. */
export interface TargetOptions {
	/** Pick the match whose visible text contains this string (case-insensitive). */
	targetText?: string;
	/** Pick the Nth match (0-based) when no `targetText` is given. */
	index?: number;
}

export interface TargetResolution {
	el: Element;
	nodes: Element[];
}

const trim = (s: string, n: number): string => {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length <= n ? t : `${t.slice(0, n)}…`;
};

/**
 * Build a CSS selector that matches exactly one element.
 *
 * Short forms (`#id`, `tag.class`) are preferred but only returned when they are
 * actually unique. CSS-in-JS pages reuse hashed class names across unrelated
 * elements, so a class-based selector can match a dozen siblings — handing that
 * to the agent makes every `click` fail with "matched N elements" even though it
 * followed the instruction to take selectors from the outline.
 *
 * When the short form is ambiguous, keep the element's own class in the path (it
 * still narrows the tree) and add `:nth-of-type` only where siblings of the same
 * tag force it, walking up until the path is unique.
 */
export function createSelectorBuilder(doc: Document): {
	cssSelector: (el: Element) => string;
	clearCache: () => void;
} {
	const counts = new Map<string, number>();

	const countMatches = (selector: string): number => {
		const cached = counts.get(selector);
		if (cached !== undefined) return cached;
		let count: number;
		try {
			count = doc.querySelectorAll(selector).length;
		} catch {
			count = -1;
		}
		counts.set(selector, count);
		return count;
	};

	const isUnique = (selector: string, el: Element): boolean =>
		countMatches(selector) === 1 && doc.querySelector(selector) === el;

	const cssSelector = (el: Element): string => {
		const tag = el.tagName.toLowerCase();
		if (el.id) {
			const byId = `${tag}#${CSS.escape(el.id)}`;
			if (isUnique(byId, el)) return byId;
		}
		const classes = Array.from(el.classList).map((c) => CSS.escape(c));
		const ownClass = classes.length > 0 ? `.${classes.join(".")}` : "";
		if (ownClass && isUnique(`${tag}${ownClass}`, el)) return `${tag}${ownClass}`;

		const parts: string[] = [];
		let cur: Element | null = el;
		while (cur && cur !== doc.documentElement) {
			const name = cur.tagName.toLowerCase();
			if (cur !== el && cur.id) {
				const anchor = `${name}#${CSS.escape(cur.id)}`;
				if (isUnique(anchor, cur)) {
					parts.unshift(anchor);
					break;
				}
			}
			const seg = cur === el ? `${name}${ownClass}` : name;
			const parent: Element | null = cur.parentElement;
			if (!parent) {
				parts.unshift(seg);
				break;
			}
			const tagName = cur.tagName;
			const sameTag = Array.from(parent.children).filter((c) => c.tagName === tagName);
			parts.unshift(sameTag.length > 1 ? `${seg}:nth-of-type(${sameTag.indexOf(cur) + 1})` : seg);
			const candidate = parts.join(" > ");
			if (isUnique(candidate, el)) return candidate;
			cur = parent;
		}
		return parts.join(" > ");
	};

	return { cssSelector, clearCache: () => counts.clear() };
}

/**
 * Narrow a selector's matches down to the one the agent meant.
 *
 * CSS-in-JS pages reuse hashed class names across unrelated elements, so a
 * selector taken straight from `read_outline` can match many nodes. Rather than
 * forcing the agent to invent a more specific selector (which it cannot do
 * reliably), let it disambiguate by visible text or position.
 */
export function resolveTarget(
	doc: Document,
	selector: string,
	opts: TargetOptions,
	query: (selector: string) => Element[] = (s) => Array.from(doc.querySelectorAll(s)),
): TargetResolution {
	const nodes = query(selector);
	if (nodes.length === 0) throw new Error(`No element matches selector: ${selector}`);

	if (opts.targetText !== undefined) {
		const needle = opts.targetText.trim().toLowerCase();
		const hits = nodes.filter((n) => (n.textContent ?? "").trim().toLowerCase().includes(needle));
		if (hits.length === 1) return { el: hits[0], nodes };
		if (hits.length === 0) {
			const seen = nodes
				.slice(0, 10)
				.map((n) => `- ${trim(n.textContent ?? "", 80)}`)
				.join("\n");
			throw new Error(
				`Selector "${selector}" matched ${nodes.length} elements, none containing text "${opts.targetText}". Visible texts:\n${seen}`,
			);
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
			const tag = n.tagName.toLowerCase();
			const id = n.id ? `#${n.id}` : "";
			const cls = n.classList.length > 0 ? `.${Array.from(n.classList).slice(0, 3).join(".")}` : "";
			const text = trim(n.textContent ?? "", 80);
			return `[${i}] <${tag}${id}${cls}>${text ? ` — ${text}` : ""}`;
		});
		throw new Error(
			`Selector "${selector}" matched ${nodes.length} elements. Pass \`targetText\` to pick by visible text, or \`index\` to pick by position:\n${lines.join("\n")}`,
		);
	}
	return { el: nodes[0], nodes };
}
