/**
 * Guards the message catalogs.
 *
 * A malformed `messages.json` does not degrade — Chrome refuses to load the whole
 * extension, and the only signal is a generic "could not load" in
 * chrome://extensions. A locale missing a key is quieter still: the panel silently
 * renders English mid-sentence. Neither is caught by the type checker, because the
 * catalogs are JSON.
 *
 * `_locales/en/messages.json` is the source of truth for the key set; it is what
 * `MessageKey` is derived from, so this test compares every other locale against
 * the same file the compiler uses.
 *
 * Run: node scripts/i18n-smoke.mjs
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));

const manifest = readJson("src/manifest.base.json");
const localesDir = join(ROOT, "_locales");

// 1. The manifest must opt in, and CRXJS only globs `_locales` from the project
//    root — a copy under `public/` is silently ignored.
{
	check("manifest declares default_locale", typeof manifest.default_locale === "string", String(manifest.default_locale));
	check("default locale catalog exists", readdirSync(localesDir).includes(manifest.default_locale));
	check("_locales lives at the project root, where CRXJS looks", !readdirSync(ROOT).includes("public/_locales"));
}

const localeNames = readdirSync(localesDir);
const en = readJson(`_locales/${manifest.default_locale}/messages.json`);
const enKeys = Object.keys(en);

check("default locale is English", manifest.default_locale === "en", String(manifest.default_locale));
check("a Chinese catalog ships", localeNames.includes("zh_CN"), localeNames.join(", "));

// 2. Every catalog must be a valid messages.json: each entry an object with a
//    non-empty `message`. Chrome rejects the file outright otherwise.
for (const locale of localeNames) {
	const catalog = readJson(`_locales/${locale}/messages.json`);
	for (const [key, entry] of Object.entries(catalog)) {
		const ok = typeof entry === "object" && entry !== null && typeof entry.message === "string" && entry.message.trim().length > 0;
		check(`${locale}/${key}: has a non-empty message`, ok);
		const unknown = Object.keys(entry ?? {}).filter((k) => !["message", "description", "placeholders"].includes(k));
		check(`${locale}/${key}: no unknown fields`, unknown.length === 0, unknown.join(", "));
	}
}

// 3. Key sets must match exactly in both directions: a missing translation falls
//    back to English mid-sentence, an extra one is a typo nobody can see.
for (const locale of localeNames) {
	if (locale === manifest.default_locale) continue;
	const keys = Object.keys(readJson(`_locales/${locale}/messages.json`));
	const missing = enKeys.filter((k) => !keys.includes(k));
	const extra = keys.filter((k) => !enKeys.includes(k));
	check(`${locale}: translates every key`, missing.length === 0, `missing: ${missing.slice(0, 8).join(", ")}`);
	check(`${locale}: has no unknown keys`, extra.length === 0, `extra: ${extra.slice(0, 8).join(", ")}`);
}

// 4. Placeholders must survive Chrome's own parser.
//
// The catalog is not a format string in the JS sense. Chrome scans `$...$` and
// treats the enclosed text as a variable name, requiring ASCII [0-9A-Za-z_@] and
// a declared placeholder to resolve it — see ReplaceVariables in
// extensions/common/message_bundle.cc. A name it cannot resolve fails the whole
// locale with "Variable $x$ used but not defined", and Chrome then refuses to
// load the extension.
//
// This is not the regex intuition: `$1$2` is not two placeholders but one pair
// enclosing "1", which fails. The original `cumulative: $1 in$2` only passed
// because " in" between the dollars is not a valid name, so Chrome skipped it.
// Any wording change could have made the same bug appear in English.
const isValidName = (n) => n.length > 0 && [...n].every((c) => /[0-9A-Za-z_@]/.test(c));

/** Chrome's error for a message, or null. Mirrors ReplaceVariables with no declared placeholders. */
function chromePlaceholderError(message) {
	let beg = 0;
	for (;;) {
		const b = message.indexOf("$", beg);
		if (b === -1) return null;
		beg = b + 1;
		if (beg >= message.length) return null;
		const e = message.indexOf("$", beg);
		if (e === -1) return null;
		const name = message.slice(beg, e);
		if (!isValidName(name)) continue;
		return `Variable $${name}$ used but not defined.`;
	}
}

/** Every `$...$` pair Chrome would treat as a variable name. */
function chromePlaceholderNames(message) {
	const names = [];
	let beg = 0;
	for (;;) {
		const b = message.indexOf("$", beg);
		if (b === -1) return names;
		beg = b + 1;
		if (beg >= message.length) return names;
		const e = message.indexOf("$", beg);
		if (e === -1) return names;
		const name = message.slice(beg, e);
		if (isValidName(name)) names.push(name);
	}
}

for (const locale of localeNames) {
	const catalog = readJson(`_locales/${locale}/messages.json`);
	for (const [key, entry] of Object.entries(catalog)) {
		const err = chromePlaceholderError(entry.message);
		check(`${locale}/${key}: Chrome accepts the message`, err === null, `${err ?? ""} ${JSON.stringify(entry.message)}`);
	}
}

// Every substitution the code passes must be consumed by a `$n$` pair, and every
// pair must have a substitution — otherwise a number renders literally or is
// silently dropped. Positions come from Chrome's pairing, not a regex.
for (const [key, entry] of Object.entries(en)) {
	const positions = chromePlaceholderNames(entry.message).map((n) => Number(n));
	const sequential = positions.every((n, i) => n === i + 1);
	check(`en/${key}: placeholders are $1..$n in order`, sequential, positions.join(","));
	for (const locale of localeNames) {
		if (locale === manifest.default_locale) continue;
		const other = readJson(`_locales/${locale}/messages.json`)[key];
		if (!other) continue;
		const otherPositions = chromePlaceholderNames(other.message).map((n) => Number(n));
		check(
			`${locale}/${key}: keeps the same placeholders`,
			otherPositions.join(",") === positions.join(","),
			`en=${positions.join(",")} ${locale}=${otherPositions.join(",")}`,
		);
	}
}

// 5. Every key must be reachable from source, so the catalog does not accumulate
//    strings nothing renders. Plural forms are built at runtime from a `PluralBase`
//    literal, so their base counts as the reference.
{
	const i18nSource = readFileSync(join(ROOT, "src/shared/i18n.ts"), "utf8");
	const union = /export type PluralBase =([\s\S]*?);/.exec(i18nSource)?.[1] ?? "";
	const pluralBases = [...union.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	check("PluralBase lists its bases", pluralBases.length > 0);

	const referenced = new Set();
	for (const base of pluralBases) {
		referenced.add(`${base}_one`);
		referenced.add(`${base}_other`);
	}
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (/\.(ts|tsx|html)$/.test(entry.name) || /^manifest\..*\.json$/.test(entry.name)) {
				const text = readFileSync(full, "utf8");
				for (const m of text.matchAll(/"([A-Za-z0-9_]+)"/g)) referenced.add(m[1]);
				// Manifests reference keys through `__MSG_key__`, which the quoted-string
				// pattern above captures as one opaque token.
				for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) referenced.add(m[1]);
			}
		}
	};
	walk(join(ROOT, "src"));

	const dead = enKeys.filter((k) => !referenced.has(k));
	check("no catalog key is unreferenced", dead.length === 0, dead.slice(0, 8).join(", "));

	// 6. Manifest placeholders are not type-checked: `__MSG_typo__` would render as
	//    the literal string in the browser's UI.
	const manifestText = ["base", "chrome", "firefox"]
		.map((t) => readFileSync(join(ROOT, `src/manifest.${t}.json`), "utf8"))
		.join("\n");
	const msgRefs = [...manifestText.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)].map((m) => m[1]);
	check("manifest uses message placeholders", msgRefs.length > 0, String(msgRefs.length));
	const unresolved = msgRefs.filter((k) => !enKeys.includes(k));
	check("every __MSG_*__ resolves to a key", unresolved.length === 0, unresolved.join(", "));
}

// 7. The fallback contract: outside an extension `chrome` is undefined, and `t()`
//    must still return usable English rather than an empty string.
{
	const { t, tPlural, formatRelativeTime } = await import("../src/shared/i18n.ts");
	check("t() falls back to the English catalog", t("action_open") === "Open Culiq", t("action_open"));
	check("t() interpolates placeholders outside the browser", t("time_minutes_ago", ["5"]) === "5 min ago", t("time_minutes_ago", ["5"]));
	check("tPlural() picks the singular", tPlural("msg_count", 1) === "1 msg", tPlural("msg_count", 1));
	check("tPlural() picks the plural", tPlural("msg_count", 3) === "3 msgs", tPlural("msg_count", 3));
	const now = Date.UTC(2026, 0, 10, 12, 0, 0);
	check("formatRelativeTime() renders minutes", formatRelativeTime(now - 5 * 60_000, now) === "5 min ago", formatRelativeTime(now - 5 * 60_000, now));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
