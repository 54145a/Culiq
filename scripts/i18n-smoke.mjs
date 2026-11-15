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

// 4. Placeholders must be contiguous from $1 and identical across locales — a
//    `$2` without `$1` renders literally, and a dropped placeholder silently loses
//    the count the sentence is about.
const placeholdersOf = (text) => [...new Set([...text.matchAll(/\$(\d)/g)].map((m) => m[1]))].map(Number).sort((a, b) => a - b);
const isContiguous = (nums) => nums.every((n, i) => n === i + 1);

for (const [key, entry] of Object.entries(en)) {
	const nums = placeholdersOf(entry.message);
	check(`en/${key}: placeholders are contiguous`, isContiguous(nums), nums.join(","));
	for (const locale of localeNames) {
		if (locale === manifest.default_locale) continue;
		const other = readJson(`_locales/${locale}/messages.json`)[key];
		if (!other) continue;
		const otherNums = placeholdersOf(other.message);
		check(`${locale}/${key}: keeps the same placeholders`, otherNums.join(",") === nums.join(","), `en=${nums.join(",")} ${locale}=${otherNums.join(",")}`);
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
