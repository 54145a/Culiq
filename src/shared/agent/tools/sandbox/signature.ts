/**
 * Rendering TypeScript signatures from a tool's JSON-schema `parameters`.
 *
 * The sandbox exposes the browser tools through a bridge, and its `.d.ts` has to
 * describe the same options. Writing that out by hand means every new parameter
 * has to be added twice — and in practice it was forgotten: `waitFor` and
 * `targetText` reached the tools but not the declarations, so the agent was told
 * about a smaller API than the one that existed. Deriving the signature from the
 * schema the tool actually validates against removes the second copy.
 */

const JSON_TYPE_TO_TS: Record<string, string> = {
	string: "string",
	number: "number",
	boolean: "boolean",
	object: "Record<string, unknown>",
	array: "unknown[]",
};

interface PropertySpec {
	type?: string;
	enum?: unknown[];
	description?: string;
}

/**
 * A parameter the schema documents as internal is not part of the public API —
 * `read_dom` takes `tabId` so fetch_url can target the tab it just opened, but
 * agents must not pass it. Such parameters are omitted from the signature.
 */
function isInternal(spec: PropertySpec): boolean {
	return typeof spec.description === "string" && /\bnot exposed to agents\b/i.test(spec.description);
}

/**
 * `readDom(options?: { mode?: "markdown" | "html"; selector?: string }): Promise<string>`
 *
 * `options` is optional when nothing is required, so a tool whose parameters are
 * all optional can be called with no arguments.
 */
export function signatureFromParameters(name: string, parameters: Record<string, unknown>): string {
	const props = (parameters.properties ?? {}) as Record<string, PropertySpec>;
	const required = new Set((parameters.required as string[] | undefined) ?? []);

	const fields = Object.entries(props)
		.filter(([, spec]) => !isInternal(spec))
		.map(([key, spec]) => {
		const type = spec.enum
			? spec.enum.map((v) => JSON.stringify(v)).join(" | ")
			: (JSON_TYPE_TO_TS[spec.type ?? ""] ?? "unknown");
		return `${key}${required.has(key) ? "" : "?"}: ${type}`;
	});

	const optionsOptional = fields.length === 0 || required.size === 0;
	return `${name}(options${optionsOptional ? "?" : ""}: { ${fields.join("; ")} }): Promise<string>`;
}
