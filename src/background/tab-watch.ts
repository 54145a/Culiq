import type { AgentEventSink } from "@shared/agent/types";

/**
 * Tab watcher: keeps a per-session watch set (tabs the agent resolved or
 * created) and a persisted snapshot of their state, and turns transitions
 * into neutral outputs — how a tab changed, never who changed it.
 *
 * Live listeners run only while an agent turn is active; the snapshot is
 * diffed against live tabs at every send, which reconciles anything that
 * happened between runs or while the service worker was dead.
 *
 * Two-sidedness: every output reaches the provider exactly once. Event-time
 * outputs are queued here and drained by the loop into the next toolResult
 * (`drainPending`); send-time diff lines ride the send-time context text.
 */

const STORE_KEY = "culiq.tabwatch.v1";

interface TabWatchState {
	/** Tab ids whose transitions are reported. */
	tracked: number[];
	/** Last seen url per tracked tab (keyed numerically; JSON round-trips to string keys, which index the same). */
	urls: Record<number, string>;
	/** Last tab seen active — the watcher's single notion of "the" active tab. */
	activeId?: number;
	/** System outputs not yet projected into a provider message. */
	pending: Array<{ time: number; line: string }>;
}

type Store = Record<string, TabWatchState>;

let store: Store = {};
let loaded = false;
let currentSessionId: string | undefined;
let run: { sink: AgentEventSink } | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

function emptyState(): TabWatchState {
	return { tracked: [], urls: {}, pending: [] };
}

function state(): TabWatchState {
	if (!currentSessionId) return emptyState();
	let s = store[currentSessionId];
	if (!s) {
		s = emptyState();
		store[currentSessionId] = s;
	}
	return s;
}

function persist(): Promise<void> {
	return chrome.storage.session.set({ [STORE_KEY]: store });
}

function schedulePersist(): void {
	if (persistTimer) return;
	persistTimer = setTimeout(() => {
		persistTimer = undefined;
		void persist();
	}, 1000);
}

/** Load (once per SW life) and select the session whose tabs are watched. */
export async function setSession(sessionId: string): Promise<void> {
	if (!loaded) {
		store = ((await chrome.storage.session.get(STORE_KEY))[STORE_KEY] as Store | undefined) ?? {};
		loaded = true;
	}
	// Watch state of other sessions is dead weight: their tab ids are stale.
	store = { [sessionId]: store[sessionId] ?? emptyState() };
	currentSessionId = sessionId;
	void persist();
}

/** Record that the agent resolved or pinned a tab. Silent: no output. */
export function noteResolved(tab: { id?: number; url?: string; active?: boolean }): void {
	if (tab.id === undefined || !currentSessionId) return;
	const s = state();
	if (!s.tracked.includes(tab.id)) s.tracked.push(tab.id);
	if (tab.url) s.urls[tab.id] = tab.url;
	if (tab.active) s.activeId = tab.id;
	schedulePersist();
}

/** Report a tab the agent just created: watch-set entry plus a `created` output. */
export function notifyCreated(tabId: number, url?: string): void {
	if (!currentSessionId) return;
	const s = state();
	if (!s.tracked.includes(tabId)) s.tracked.push(tabId);
	if (url) s.urls[tabId] = url;
	const time = Date.now();
	const line = `[tab] ${tabId} created${url ? ` (${url})` : ""}`;
	s.pending.push({ time, line });
	run?.sink({ type: "tab_changed", time, line, transition: "created", tabId, ...(url ? { url } : {}) });
	schedulePersist();
}

export function startRun(sessionId: string, sink: AgentEventSink): void {
	if (run) endRun();
	currentSessionId = sessionId;
	run = { sink };
	chrome.tabs.onRemoved.addListener(onRemoved);
	chrome.tabs.onActivated.addListener(onActivated);
	chrome.tabs.onUpdated.addListener(onUpdated);
}

export function endRun(): void {
	if (!run) return;
	run = undefined;
	chrome.tabs.onRemoved.removeListener(onRemoved);
	chrome.tabs.onActivated.removeListener(onActivated);
	chrome.tabs.onUpdated.removeListener(onUpdated);
	void persist();
}

function onRemoved(tabId: number): void {
	const s = state();
	if (!s.tracked.includes(tabId)) return;
	const time = Date.now();
	s.tracked = s.tracked.filter((id) => id !== tabId);
	delete s.urls[tabId];
	if (s.activeId === tabId) s.activeId = undefined;
	const line = `[tab] ${tabId} removed`;
	s.pending.push({ time, line });
	run?.sink({ type: "tab_changed", time, line, transition: "removed", tabId });
	schedulePersist();
}

function onActivated(info: chrome.tabs.OnActivatedInfo): void {
	const s = state();
	const from = s.activeId;
	if (info.tabId === from) return;
	// Either endpoint being watched makes the switch relevant to the agent.
	if (!s.tracked.includes(info.tabId) && (from === undefined || !s.tracked.includes(from))) return;
	const time = Date.now();
	s.activeId = info.tabId;
	const line = `[tab] active: ${from ?? "?"} → ${info.tabId}`;
	s.pending.push({ time, line });
	run?.sink({
		type: "tab_changed",
		time,
		line,
		transition: "activated",
		tabId: info.tabId,
		...(from !== undefined ? { previousTabId: from } : {}),
	});
	schedulePersist();
}

function onUpdated(tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo): void {
	if (!changeInfo.url) return;
	const s = state();
	if (!s.tracked.includes(tabId)) return;
	const from = s.urls[tabId];
	if (from === changeInfo.url) return;
	const time = Date.now();
	s.urls[tabId] = changeInfo.url;
	const line = `[tab] ${tabId} url: ${from ?? "?"} → ${changeInfo.url}`;
	s.pending.push({ time, line });
	run?.sink({
		type: "tab_changed",
		time,
		line,
		transition: "url",
		tabId,
		...(from ? { fromUrl: from } : {}),
		toUrl: changeInfo.url,
	});
	schedulePersist();
}

/** Lines for system outputs not yet projected. */
export function peekPending(): string | undefined {
	if (!currentSessionId) return undefined;
	const s = state();
	if (s.pending.length === 0) return undefined;
	return s.pending.map((p) => p.line).join("\n");
}

/**
 * Remove the queued lines once they have been projected into a message.
 * Callers must only drain after the projection actually happened: draining
 * unconditionally discards tab transitions whenever there is no tool result
 * to append them to.
 */
export function drainPending(): void {
	if (!currentSessionId) return;
	const s = state();
	if (s.pending.length === 0) return;
	s.pending = [];
	schedulePersist();
}

/**
 * Reconcile the snapshot against live tabs; returns lines for the send-time
 * context. Covers everything the live listeners could not see: changes while
 * no run was active, and events lost to a service-worker restart.
 */
export async function diffNow(): Promise<string[] | undefined> {
	if (!currentSessionId) return undefined;
	const s = state();
	// The queue is only cleared once the diff has been computed. Awaiting the
	// live tab list can throw, and clearing first would discard transitions that
	// were never reported.
	const pendingLines = s.pending.map((p) => p.line);

	const tabs = await chrome.tabs.query({});
	const live = new Map<number, chrome.tabs.Tab>();
	for (const tab of tabs) {
		if (tab.id !== undefined) live.set(tab.id, tab);
	}
	const lines: string[] = [...pendingLines];
	const stillTracked: number[] = [];
	for (const id of s.tracked) {
		const tab = live.get(id);
		if (!tab) {
			lines.push(`[tab] ${id} removed`);
			delete s.urls[id];
			continue;
		}
		stillTracked.push(id);
		const liveUrl = tab.url ?? "";
		const known = s.urls[id];
		if (known && liveUrl && liveUrl !== known) {
			lines.push(`[tab] ${id} url: ${known} → ${liveUrl}`);
		}
		if (liveUrl) s.urls[id] = liveUrl;
	}
	s.tracked = stillTracked;

	const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
	if (active?.id !== undefined && active.id !== s.activeId) {
		const from = s.activeId;
		if (from !== undefined && (s.tracked.includes(active.id) || s.tracked.includes(from))) {
			lines.push(`[tab] active: ${from} → ${active.id}`);
		}
		s.activeId = active.id;
	}

	s.pending = [];
	schedulePersist();
	return lines.length > 0 ? lines : undefined;
}
