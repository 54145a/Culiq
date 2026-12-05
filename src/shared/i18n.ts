import en from "../../_locales/en/messages.json" with { type: "json" };

/**
 * Every user-visible string in the panel.
 *
 * The English catalog is the source of truth for the key set: importing it makes
 * a typo or a stale key a compile error, and it doubles as the runtime fallback
 * for any key the browser does not resolve. The other locales are checked against
 * it by `scripts/i18n-smoke.mjs`.
 */
export type MessageKey = keyof typeof en;

/** Bases for `tPlural`; each must exist as `<base>_one` and `<base>_other`. */
export type PluralBase =
	| "card_subtask_messages"
	| "chat_message_count"
	| "msg_count"
	| "sessions_count"
	| "time_days_ago";

const catalog = en as Record<string, { message: string }>;

function interpolate(template: string, substitutions: readonly string[]): string {
	return template.replace(/\$(\d)/g, (match, index: string) => substitutions[Number(index) - 1] ?? match);
}

/**
 * Look up a message in the browser's UI language.
 *
 * Chrome resolves against `default_locale` for keys a locale omits, so a missing
 * translation shows English rather than nothing. The `en` fallback covers the
 * remaining case — code running outside an extension (smoke tests) — where
 * `chrome.i18n` does not exist at all.
 */
export function t(key: MessageKey, substitutions?: readonly string[]): string {
	const api = (globalThis as { chrome?: typeof chrome }).chrome?.i18n;
	const resolved = api?.getMessage(key, substitutions ? [...substitutions] : undefined);
	if (resolved) return resolved;
	const fallback = catalog[key]?.message ?? key;
	return substitutions ? interpolate(fallback, substitutions) : fallback;
}

/**
 * Pluralized message. `chrome.i18n` has no plural rules, so the two grammatical
 * forms are separate keys; locales without a plural distinction repeat the text.
 */
export function tPlural(base: PluralBase, count: number): string {
	const key = `${base}_${count === 1 ? "one" : "other"}` as MessageKey;
	return t(key, [String(count)]);
}

/** BCP 47 tag of the browser UI language, e.g. `zh-CN`. */
export function uiLocale(): string {
	return (globalThis as { chrome?: typeof chrome }).chrome?.i18n?.getUILanguage() || "en";
}

export function formatRelativeTime(ts: number, now: number = Date.now()): string {
	const sec = Math.floor((now - ts) / 1000);
	if (sec < 60) return t("time_just_now");
	const min = Math.floor(sec / 60);
	if (min < 60) return t("time_minutes_ago", [String(min)]);
	const hr = Math.floor(min / 60);
	if (hr < 24) return t("time_hours_ago", [String(hr)]);
	const day = Math.floor(hr / 24);
	if (day < 7) return tPlural("time_days_ago", day);
	return new Date(ts).toLocaleDateString(uiLocale());
}
