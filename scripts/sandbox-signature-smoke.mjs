/**
 * Smoke test: the sandbox's declared API must not drift from the tools it wraps.
 *
 * api.ts claims to be the single source of truth, but the top-level signatures
 * were a second hand-written copy. When `waitFor` / `waitTimeoutMs` were added to
 * read_dom and fetch_url, and `targetText` / `index` to click and type, the
 * declarations were not updated — so the agent was told about a smaller API than
 * the one that actually existed. The signatures are now generated from each
 * tool's JSON-schema parameters; this test fails if any parameter is missing.
 *
 * Run: node --import ./scripts/shared-alias-loader.mjs scripts/sandbox-signature-smoke.mjs
 */
import { readFileSync } from "node:fs";
import { signatureFromParameters } from "../src/shared/agent/tools/sandbox/signature.ts";
import { readDomTool, clickTool, typeTool } from "../src/shared/agent/tools/browser/dom.ts";
import { fetchUrlTool } from "../src/shared/agent/tools/browser/fetch-url.ts";
import { navigateTool } from "../src/shared/agent/tools/browser/navigate.ts";
import { listTabsTool, switchTabTool, reloadTabTool } from "../src/shared/agent/tools/browser/tabs.ts";
import { screenshotTool } from "../src/shared/agent/tools/browser/screenshot.ts";
import { evalJsTool } from "../src/shared/agent/tools/browser/eval-js.ts";
import { useSkillTool } from "../src/shared/agent/tools/skills/use-skill.ts";
import { noopTool } from "../src/shared/agent/tools/noop.ts";


let pass = 0;
let fail = 0;
/** @type {(label: string, ok: boolean, detail?: string) => void} */
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

// ---------------------------------------------------------------------------
// 1. Every declared parameter appears in the generated signature
// ---------------------------------------------------------------------------

/** @type {Array<[string, import("../src/shared/agent/types.ts").AgentTool]>} */
const tools = [
	["readDom", readDomTool],
	["click", clickTool],
	["type", typeTool],
	["fetchUrl", fetchUrlTool],
	["navigate", navigateTool],
	["listTabs", listTabsTool],
	["switchTab", switchTabTool],
	["reloadTab", reloadTabTool],
	["screenshot", screenshotTool],
	["evalJs", evalJsTool],
	["useSkill", useSkillTool],
	["noop", noopTool],
];

// Parameters the schema marks as internal are deliberately absent from the
// public signature, so they are excluded from the completeness check.
/** @type {(spec: { description?: string }) => boolean} */
const isInternal = (spec) =>
	typeof spec.description === "string" && /\bnot exposed to agents\b/i.test(spec.description);

for (const [name, tool] of tools) {
	const signature = signatureFromParameters(name, tool.parameters);
	/** @type {Record<string, { description?: string }>} */
	const props = /** @type {any} */ (tool.parameters.properties ?? {});
	const declared = Object.entries(props)
		.filter(([, spec]) => !isInternal(spec))
		.map(([key]) => key);
	const missing = declared.filter((p) => !signature.includes(`${p}`));
	check(`${name}: every public parameter is in the signature`, missing.length === 0, `missing ${missing.join(", ")} in ${signature}`);
}

{
	const readDomSig = signatureFromParameters("readDom", readDomTool.parameters);
	check("readDom hides the internal tabId", !readDomSig.includes("tabId"), readDomSig);
}

// ---------------------------------------------------------------------------
// 2. The parameters that actually drifted are present
// ---------------------------------------------------------------------------

{
	const readDomSig = signatureFromParameters("readDom", readDomTool.parameters);
	check("readDom declares waitFor", readDomSig.includes("waitFor?"), readDomSig);
	check("readDom declares waitTimeoutMs", readDomSig.includes("waitTimeoutMs?"), readDomSig);

	const fetchSig = signatureFromParameters("fetchUrl", fetchUrlTool.parameters);
	check("fetchUrl declares waitFor", fetchSig.includes("waitFor?"), fetchSig);
	check("fetchUrl declares waitTimeoutMs", fetchSig.includes("waitTimeoutMs?"), fetchSig);

	const clickSig = signatureFromParameters("click", clickTool.parameters);
	check("click declares targetText", clickSig.includes("targetText?"), clickSig);
	check("click declares index", clickSig.includes("index?"), clickSig);

	const typeSig = signatureFromParameters("type", typeTool.parameters);
	check("type declares targetText", typeSig.includes("targetText?"), typeSig);
	check("type declares index", typeSig.includes("index?"), typeSig);
}

// ---------------------------------------------------------------------------
// 3. Required vs optional rendering
// ---------------------------------------------------------------------------

{
	const sig = signatureFromParameters("demo", {
		type: "object",
		properties: { url: { type: "string" }, mode: { type: "string", enum: ["a", "b"] } },
		required: ["url"],
	});
	check("required field has no '?'", sig.includes("url: string"), sig);
	check("optional field keeps '?'", sig.includes("mode?: "), sig);
	check("enum becomes a union", sig.includes('"a" | "b"'), sig);
	check("options is not optional when something is required", sig.includes("options: {"), sig);
}

{
	const sig = signatureFromParameters("demo", {
		type: "object",
		properties: { max: { type: "number" } },
	});
	check("options is optional when nothing is required", sig.includes("options?: {"), sig);
}

{
	const sig = signatureFromParameters("demo", { type: "object", properties: {} });
	check("empty parameters render an empty options object", sig === "demo(options?: {  }): Promise<string>", sig);
}

{
	const sig = signatureFromParameters("demo", {
		type: "object",
		properties: { flag: { type: "boolean" }, items: { type: "array" }, blob: { type: "object" } },
	});
	check("boolean maps to boolean", sig.includes("flag?: boolean"), sig);
	check("array maps to unknown[]", sig.includes("items?: unknown[]"), sig);
	check("object maps to a record", sig.includes("blob?: Record<string, unknown>"), sig);
}

{
	const sig = signatureFromParameters("demo", {
		type: "object",
		properties: { weird: {} },
	});
	check("unknown types degrade to unknown rather than throwing", sig.includes("weird?: unknown"), sig);
}

// ---------------------------------------------------------------------------
// 4. Adding a parameter to a tool automatically appears in the signature
// ---------------------------------------------------------------------------

{
	const before = signatureFromParameters("probe", { type: "object", properties: { a: { type: "string" } } });
	const after = signatureFromParameters("probe", {
		type: "object",
		properties: { a: { type: "string" }, added: { type: "number" } },
	});
	check("a new schema property shows up without touching the generator", !before.includes("added") && after.includes("added?: number"), after);
}


// ---------------------------------------------------------------------------
// 5. Descriptions come from the catalog, so the two copies cannot drift
// ---------------------------------------------------------------------------

{
	const { TOOL_CATALOG, toolLabel } = await import("../src/shared/agent/tools/catalog.ts");
	const { CAPABILITIES } = await import("../src/shared/config.ts");

	const catalogNames = Object.keys(TOOL_CATALOG);
	const missingFromCatalog = CAPABILITIES.filter((cap) => !catalogNames.includes(cap));
	check("every capability has a catalog entry", missingFromCatalog.length === 0, `missing: ${missingFromCatalog.join(", ")}`);

	/** @type {string[]} */
	const capabilities = CAPABILITIES;
	const extraInCatalog = catalogNames.filter((name) => !capabilities.includes(name));
	check("the catalog has no entries outside the capability list", extraInCatalog.length === 0, `extra: ${extraInCatalog.join(", ")}`);

	for (const [name, entry] of Object.entries(TOOL_CATALOG)) {
		check(`${name}: model description is present`, typeof entry.description === "string" && entry.description.length > 10);
		check(`${name}: ui label is present`, typeof entry.uiLabel === "string" && entry.uiLabel.length > 5);
	}

	const descriptions = Object.values(TOOL_CATALOG).map((e) => e.description);
	check("no two tools share a description", new Set(descriptions).size === descriptions.length);

	// A tool must carry the catalog text, not a copy of its own.
	const coveredElsewhere = new Set(["subtask", "read_console", "sandbox_exec"]);
	/** @type {Record<string, { description: string, uiLabel: string }>} */
	const catalog = TOOL_CATALOG;
	for (const [, tool] of tools) {
		if (coveredElsewhere.has(tool.name)) continue;
		const entry = catalog[tool.name];
		check(`${tool.name}: description matches the catalog`, tool.description === entry?.description, `tool=${JSON.stringify(tool.description.slice(0, 60))} catalog=${JSON.stringify(entry?.description.slice(0, 60))}`);
	}

	// Labels are message keys now: `toolLabel` resolves through the catalog, and
	// every key must exist in the English messages file the type is derived from.
	const en = JSON.parse(readFileSync(new URL("../_locales/en/messages.json", import.meta.url), "utf8"));
	for (const [name, entry] of Object.entries(TOOL_CATALOG)) {
		check(`${name}: ui label key exists in the catalog`, typeof en[entry.uiLabel]?.message === "string", entry.uiLabel);
	}
	check("toolLabel resolves a key to its text", toolLabel("screenshot") === en[TOOL_CATALOG.screenshot.uiLabel].message);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
