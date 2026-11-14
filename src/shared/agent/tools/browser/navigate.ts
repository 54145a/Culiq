import { getActiveTab, setTargetTab } from "@shared/transport/tab-rpc";
import { isStandaloneMode } from "@shared/standalone";
import type { AgentTool } from "../../types";
import { waitForTabComplete } from "./wait";

/** Internal args — standalone mode is detected automatically. */
interface NavigateArgs {
	url: string;
	newTab?: boolean;
	waitForLoad?: boolean;
}

export const navigateTool: AgentTool = {
	name: "navigate",
	description: "Navigate to a URL. Available via the sandbox bridge. **Requires a `url` parameter**. When the current page is a browser-internal page (chrome://, chrome-extension://), always use `newTab: true`. Waits for the page to load by default (`waitForLoad: true`).",
	parameters: {
		type: "object",
		properties: {
			url: {
				type: "string",
				description: "Absolute URL with scheme, e.g. 'https://example.com/path'. http(s) only.",
			},
			newTab: {
				type: "boolean",
				description: "Open in a new tab instead of replacing the current one. Default false.",
			},
			waitForLoad: {
				type: "boolean",
				description: "Wait until the page finishes loading before returning. Default true.",
			},
		},
		required: ["url"],
		additionalProperties: false,
	},
	executionMode: "sequential",
	async execute(rawArgs, signal) {
		const args = rawArgs as unknown as NavigateArgs;
		const url = String(args.url);
		const newTab = Boolean(args.newTab);
		const waitForLoad = args.waitForLoad !== false;
		const shouldFocus = newTab && !isStandaloneMode();

		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			throw new Error(`Invalid URL: ${url}`);
		}
		if (!/^https?:$/i.test(parsed.protocol)) {
			throw new Error(`Unsupported URL scheme: ${parsed.protocol} (only http and https are allowed)`);
		}

		let tabId: number;
		if (newTab) {
			const created = await chrome.tabs.create({ url, active: shouldFocus });
			if (created.id === undefined) throw new Error("Failed to create tab.");
			tabId = created.id;
		} else {
			const current = await getActiveTab();
			const updated = await chrome.tabs.update(current.id as number, { url });
			if (!updated || updated.id === undefined) throw new Error("Failed to update tab.");
			tabId = updated.id;
		}

		setTargetTab(tabId);

		if (waitForLoad) {
			try {
				await waitForTabComplete(tabId, signal);
			} catch {
				// A load timeout still leaves a usable page; an aborted turn must stop here.
				if (signal?.aborted) throw new DOMException("aborted", "AbortError");
			}
		}

		const final = await chrome.tabs.get(tabId);
		const incomplete = final.status !== "complete" ? "\n⚠️ Page did not fully load (e.g. blocked resources)." : "";
		return {
			content: [
				{
					type: "text",
					text:
						`navigated to: ${final.url ?? "(unknown)"}\n` +
						`title: ${final.title ?? "(no title)"}\n` +
						`status: ${final.status ?? "?"}` +
						(newTab ? "\nopened in a new tab" : "") +
						incomplete,
				},
			],
			toolCallId: String(tabId),
		};
	},
};
