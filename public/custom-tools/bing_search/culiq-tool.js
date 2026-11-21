// @ts-check
/** @type {import("@culiq/sandbox").ToolDefinition} */
export default {
	name: "bing_search",
	description:
		"Search the web with Bing and return the result list as readable text — titles, URLs, and snippets. Use it for current facts, documentation, or finding a page when you don't have its URL: pick the live URL from the results and open it with `fetch_url`. For several results, batch them in one `sandbox_exec` (loop `sandbox.fetchUrl` with `await`) instead of one `fetch_url` per result. Never construct or guess a URL from memory — invented paths and hosts frequently 404, so search for the resource by name instead. If the user already gave a URL, skip this and `fetch_url` the page directly. Keep queries short and focused: a few distinctive keywords beat a long stack of terms, and when the first query misses it is better to narrow or reword than to pile on more words. Opens the Bing results page, reads the result list (the #b_results items), and outputs the readable content truncated to `maxChars`.",
	parameters: {
		type: "object",
		properties: {
			query: { type: "string", description: "The search query. Bing operators such as `site:`, quoted phrases, and `-term` exclusions are supported." },
			maxChars: { type: "number", description: "Truncate the extracted results to this many chars. Default 200000." },
		},
		required: ["query"],
		additionalProperties: false,
	},
	executionMode: "sequential",
	execute: async (sandbox, input) => {
		const query = String(input.query ?? "");
		const maxChars = typeof input.maxChars === "number" ? input.maxChars : undefined;
		const url = "https://www.bing.com/search?q=" + encodeURIComponent(query);
		const limit = maxChars && maxChars > 0 ? maxChars : 200000;
		const result = await sandbox.fetchUrl({ url, mode: "readable_html", maxChars: limit, selector: "#b_results" });
		const text = `search: ${query}\nengine: bing\n\n${result}`;
		sandbox.dispatchEvent(new CustomEvent("output", { detail: text }));
		return text;
	},
};
