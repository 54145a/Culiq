import {
	CONSOLE_BUFFER_LIMIT,
	type ConsoleEntry,
	type ConsoleRuntimeMessage,
} from "@shared/transport/console-rpc";

/** Per-tab console ring buffer, persisted in chrome.storage.session so it
 *  survives MV3 service-worker restarts but dies with the browser. */
const STORE_KEY = "culiq.console.buffer.v1";
/** session.storage quota is 10MB; 500 entries * ~2KB text ≈ 1MB per busy tab. */
const TAB_LIMIT = 20;
/**
 * A tab count alone does not bound the total: 20 tabs x 500 entries x 2,000
 * chars is ~20M characters before JSON overhead, which overruns the 10MB quota
 * and makes `scheduleFlush` swallow the write, so captured logs stop surviving a
 * restart. Keep a global character budget well under the quota and evict the
 * least recently active tabs until it fits.
 */
const TOTAL_CHARS_LIMIT = 2_000_000;

/** Rough persisted size of a tab's entries; the text dominates the record. */
function tabWeight(entries: ConsoleEntry[]): number {
	let total = 0;
	for (const entry of entries) total += (entry.text?.length ?? 0) + 200;
	return total;
}

type Buffer = Record<string, ConsoleEntry[]>;

let cache: Buffer | null = null;
let flushTimer: ReturnType<typeof setTimeout> | undefined;

async function readStore(): Promise<Buffer> {
	if (cache) return cache;
	const raw = await chrome.storage.session.get(STORE_KEY);
	cache = (raw[STORE_KEY] as Buffer | undefined) ?? {};
	return cache;
}

let flushQueued = false;
function scheduleFlush(): void {
	if (flushQueued) return;
	flushQueued = true;
	// Coalesce bursts (a chatty page can emit hundreds of entries per second).
	flushTimer = setTimeout(() => {
		flushQueued = false;
		if (cache) void chrome.storage.session.set({ [STORE_KEY]: cache }).catch(() => {});
	}, 500);
}

function trimTabs(buffer: Buffer): void {
	// Drop the tabs whose newest entry is the oldest — least recently active.
	const ids = Object.keys(buffer).sort((a, b) => (buffer[b].at(-1)?.t ?? 0) - (buffer[a].at(-1)?.t ?? 0));
	for (const id of ids.slice(TAB_LIMIT)) delete buffer[id];

	const kept = Object.keys(buffer).sort((a, b) => (buffer[b].at(-1)?.t ?? 0) - (buffer[a].at(-1)?.t ?? 0));
	let total = kept.reduce((sum, id) => sum + tabWeight(buffer[id]), 0);
	// Evict whole tabs, oldest first, until the total fits. Trimming entries
	// instead would leave a tab's buffer looking complete while missing its
	// earliest lines.
	for (let i = kept.length - 1; i >= 0 && total > TOTAL_CHARS_LIMIT; i--) {
		total -= tabWeight(buffer[kept[i]]);
		delete buffer[kept[i]];
	}
}

export async function recordConsoleMessage(msg: ConsoleRuntimeMessage, tabId: number): Promise<void> {
	const buffer = await readStore();
	const entries = buffer[tabId] ?? (buffer[tabId] = []);
	entries.push(msg.entry);
	if (entries.length > CONSOLE_BUFFER_LIMIT) entries.splice(0, entries.length - CONSOLE_BUFFER_LIMIT);
	trimTabs(buffer);
	scheduleFlush();
}

export interface ConsoleSlice {
	entries: ConsoleEntry[];
	/** False when no shim was ever seen on this tab — capture may be inactive. */
	shimSeen: boolean;
}

export async function readConsoleBuffer(tabId: number): Promise<ConsoleSlice> {
	const buffer = await readStore();
	return { entries: buffer[tabId] ?? [], shimSeen: tabId in buffer };
}

export function clearConsoleBuffer(tabId: number): void {
	if (!cache) return;
	// Keep the key: it doubles as the "shim has been seen on this tab" marker.
	cache[tabId] = [];
	scheduleFlush();
}

/** Flush pending writes before the service worker stops. */
export function flushConsoleBuffer(): void {
	if (flushTimer) clearTimeout(flushTimer);
	flushTimer = undefined;
	flushQueued = false;
	if (cache) void chrome.storage.session.set({ [STORE_KEY]: cache }).catch(() => {});
}
