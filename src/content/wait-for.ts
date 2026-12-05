/**
 * Waiting for content that arrives after the load event.
 *
 * A page can report `status: complete` long before its data exists: SPAs paint a
 * shell and fill it from an API afterwards. The fixed settle delay in
 * waitForTabComplete cannot cover that, because the right delay is site-specific
 * — too short reads an empty shell, too long wastes every turn. Waiting for a
 * specific element is deterministic: it returns the moment the content exists,
 * and reports plainly when it never does.
 *
 * Takes `document` as a parameter so it can be exercised without a browser.
 */

export interface WaitForRequest {
	selector: string;
	timeoutMs?: number;
}

export interface WaitForOutcome {
	selector: string;
	found: boolean;
	/** Wall time spent waiting, in ms. */
	elapsed: number;
}

export const WAIT_POLL_MS = 100;
export const DEFAULT_WAIT_TIMEOUT_MS = 10_000;

export function waitForElement(
	doc: Document,
	req: WaitForRequest,
	now: () => number = () => Date.now(),
): Promise<WaitForOutcome> {
	const started = now();
	const timeoutMs = req.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;

	return new Promise<WaitForOutcome>((resolve, reject) => {
		const matches = (): boolean => doc.querySelector(req.selector) !== null;

		try {
			matches();
		} catch (err) {
			reject(new Error(`Invalid selector "${req.selector}": ${err instanceof Error ? err.message : String(err)}`));
			return;
		}

		// Declared before `done` can run: the already-present case settles
		// synchronously, and touching these bindings first would hit the TDZ.
		let observer: MutationObserver | undefined;
		let poll: ReturnType<typeof setInterval> | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let settled = false;

		const done = (found: boolean) => {
			if (settled) return;
			settled = true;
			observer?.disconnect();
			if (poll !== undefined) clearInterval(poll);
			if (timer !== undefined) clearTimeout(timer);
			resolve({ selector: req.selector, found, elapsed: now() - started });
		};

		const safeMatches = (): boolean => {
			try {
				return matches();
			} catch {
				return false;
			}
		};

		if (safeMatches()) {
			done(true);
			return;
		}

		// Mutations catch inserted nodes; the interval covers reveals that a
		// subtree observer may not surface cheaply. Both are cheap at this size.
		observer = new MutationObserver(() => {
			if (safeMatches()) done(true);
		});
		observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true });
		poll = setInterval(() => {
			if (safeMatches()) done(true);
		}, WAIT_POLL_MS);
		timer = setTimeout(() => done(safeMatches()), timeoutMs);
	});
}
