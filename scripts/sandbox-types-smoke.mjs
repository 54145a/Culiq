/**
 * Keeps the published `@culiq/sandbox` declarations in step with the tools they
 * describe.
 *
 * The package is a types-only module shipped to npm for custom-tool authors, so
 * its `.d.ts` is written by hand and is a third copy of each signature — after
 * the tool's JSON schema and the generated sandbox dts. Nothing made that copy
 * fail when a parameter was added, so `waitFor`, `targetText`, `index` and
 * `waitForLoad` reached the tools and not the published types: authors would see
 * a smaller API than the one that runs.
 *
 * This test reads the real schemas and the shipped `.d.ts` and fails when they
 * disagree.
 *
 * Run: node --import ./scripts/shared-alias-loader.mjs scripts/sandbox-types-smoke.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { readDomTool, clickTool, typeTool } from "../src/shared/agent/tools/browser/dom.ts";
import { fetchUrlTool } from "../src/shared/agent/tools/browser/fetch-url.ts";
import { navigateTool } from "../src/shared/agent/tools/browser/navigate.ts";
import { listTabsTool, switchTabTool, reloadTabTool } from "../src/shared/agent/tools/browser/tabs.ts";
import { useSkillTool } from "../src/shared/agent/tools/skills/use-skill.ts";
import { BRIDGE_SPEC } from "../src/shared/agent/tools/sandbox/api.ts";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

const DTS = readFileSync(new URL("../packages/culiq-sandbox/sandbox.d.ts", import.meta.url), "utf8");

/** The parameter list of a method declaration inside the interface. */
function declaredParams(method) {
	const m = new RegExp(`^\\t${method}\\(([\\s\\S]*?)\\): Promise`, "m").exec(DTS);
	return m ? m[1] : null;
}

/**
 * Parameter names a tool's JSON schema exposes to authors. `read_dom` takes an
 * internal `tabId` for fetch_url; only parameters the schema itself marks as
 * internal are dropped.
 */
function publicParams(tool) {
	return Object.entries(tool.parameters.properties ?? {})
		.filter(([, spec]) => !/not exposed to agents/i.test(spec.description ?? ""))
		.map(([key]) => key);
}

const toolBridges = [
	["readDom", readDomTool],
	["click", clickTool],
	["type", typeTool],
	["fetchUrl", fetchUrlTool],
	["navigate", navigateTool],
	["listTabs", listTabsTool],
	["switchTab", switchTabTool],
	["reloadTab", reloadTabTool],
	["useSkill", useSkillTool],
];

for (const [method, tool] of toolBridges) {
	const params = declaredParams(method);
	check(`${method}: is declared`, params !== null, "no declaration found");

	if (params === null) continue;

	const missing = publicParams(tool).filter((key) => !new RegExp(`\\b${key}\\??:`).test(params));
	check(`${method}: every public parameter is declared`, missing.length === 0, `missing ${missing.join(", ")}`);

	// Strip the leading `options?: { … }` wrapper so only field names remain.
	const fields = params.replace(/^\s*options\??:\s*\{/, "").replace(/\}\s*$/, "");
	const extra = (fields.match(/(\w+)\??:/g) ?? [])
		.map((s) => s.replace(/\??:$/, ""))
		.filter((key) => !publicParams(tool).includes(key));
	check(`${method}: declares no parameter the tool lacks`, extra.length === 0, `extra ${extra.join(", ")}`);
}

// Every top-level bridge an author can call must appear in the published types.
{
	const topLevel = Object.keys(BRIDGE_SPEC).filter((path) => !path.includes(".") && !BRIDGE_SPEC[path].internal);
	const undeclared = topLevel.filter((name) => !new RegExp(`^\\t${name}[(:]`, "m").test(DTS));
	check("every public bridge is declared", undeclared.length === 0, `missing ${undeclared.join(", ")}`);
}

// Namespaced bridges an author calls directly. `fs.*` is excluded: it backs the
// high-level `file()` / `dir()` / `write()` helpers, which are what the .d.ts
// documents, so listing the raw calls would document an internal detail.
{
	const namespaced = Object.keys(BRIDGE_SPEC).filter(
		(path) =>
			path.includes(".") &&
			!path.startsWith("response.") &&
			!path.startsWith("fs.") &&
			!BRIDGE_SPEC[path].internal,
	);
	const missing = namespaced.filter((path) => {
		const method = path.slice(path.indexOf(".") + 1);
		return !new RegExp(`\\b${method}\\(`).test(DTS);
	});
	check("every author-facing namespaced bridge is declared", missing.length === 0, `missing ${missing.join(", ")}`);

	for (const helper of ["file(", "dir(", "write(", "tree(", "dataUrl("]) {
		check(`filesystem helper ${helper.trim()} is declared`, DTS.includes(`\t${helper}`));
	}
}

// The authoring contract still exports what custom tools import.
{
	for (const name of ["ToolDefinition", "MultiToolDefinition", "CuliqSandbox", "ReadDomMode", "EvalWorld", "ExecutionMode"]) {
		check(`${name} is exported`, new RegExp(`export (interface|type) ${name}\\b`).test(DTS));
	}
}

// What a tool module sees when its top level runs.
//
// The declarations used to claim `sandbox` was unavailable until `execute`. It
// is not: the whole module is wrapped in `new Function("sandbox", …)` and
// invoked per call, so top-level code can call it, and does so once per
// invocation rather than once per session. Pin the actual shape, since the doc
// comment is the only thing telling authors what to expect.
{
	const wrap = (code) => new Function("sandbox", `return (async () => { ${code} })()`);

	const sandbox = { calls: [], output(text) { this.calls.push(text); } };
	const moduleCode = [
		"const seen = typeof sandbox;",
		'sandbox.output("top-level");',
		'export default { name: "t", execute: async () => seen };',
	]
		.join("\n")
		.replace(/^([ \t]*)export\s+default\s+/m, "$1const __culiq_default = ")
		.replace(/;\s*$/, "");

	const topLevelReachesSandbox = await wrap(`${moduleCode}\nreturn await __culiq_default.execute();`)(sandbox);
	check("a tool's top level can reach sandbox", topLevelReachesSandbox === "object", String(topLevelReachesSandbox));
	check("top-level sandbox calls happen before execute returns", sandbox.calls.length === 1, JSON.stringify(sandbox.calls));

	// `sandbox` is the wrapper's parameter, not a global.
	check("sandbox is a parameter, not a global", await wrap("return typeof globalThis.sandbox;")() === "undefined");

	// The module body is re-evaluated per invocation, not cached once.
	const counting = [
		"globalThis.__culiqRuns = (globalThis.__culiqRuns ?? 0) + 1;",
		'export default { name: "t", execute: async () => globalThis.__culiqRuns };',
	]
		.join("\n")
		.replace(/^([ \t]*)export\s+default\s+/m, "$1const __culiq_default = ")
		.replace(/;\s*$/, "");
	const invoke = () => wrap(`${counting}\nreturn await __culiq_default.execute();`)();
	delete globalThis.__culiqRuns;
	await invoke();
	await invoke();
	check("the module body runs once per invocation", globalThis.__culiqRuns === 2, String(globalThis.__culiqRuns));
	delete globalThis.__culiqRuns;

	// The wrapper is a plain function body, so module syntax is not available.
	const syntaxError = (src) => {
		try {
			wrap(src);
			return null;
		} catch (err) {
			return err instanceof SyntaxError ? err.message : String(err);
		}
	};
	check("import statements are rejected", /import statement outside a module/.test(syntaxError('import x from "y";') ?? ""));
	check("export statements are rejected", /Unexpected token 'export'/.test(syntaxError("export const a = 1;") ?? ""));
	check("top-level await works", await wrap("return await Promise.resolve(1);")() === 1);

	// The doc comment is the contract authors read, so it must not contradict
	// the behaviour pinned above.
	check("declarations do not claim sandbox is unavailable at module time", !/NOT available at module evaluation time/i.test(DTS));
}

// The declarations assume a DOM environment but must not impose one.
//
// Tool code does run in a browser context, so `CuliqSandbox extends EventTarget`
// needs the DOM lib to resolve. The temptation is to put
// `/// <reference lib="dom" />` at the top of this file, which makes it work
// everywhere — and silently rewrites the global scope of every project that
// imports the types, so a Node project would start type-checking `document`.
// An import must not decide the consumer's `lib`; declaring it in the project's
// own tsconfig is the supported way, and that is what the scaffolder generates.
{
	check("declarations do not force a lib into consumers", !/^\s*\/\/\/\s*<reference\s+lib=/m.test(DTS), "a reference lib= overrides the consumer's lib");

	// Every project that compiles against these declarations must supply the
	// DOM lib itself, or `EventTarget` is an unresolved name.
	const consumers = ["tsconfig.json", "packages/builtin-tools/tsconfig.json", "packages/create-culiq/template/tsconfig.json"];
	for (const path of consumers) {
		const raw = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
		const lib = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")).compilerOptions?.lib ?? [];
		check(`${path} supplies the DOM lib`, lib.some((l) => /^dom$/i.test(l)), lib.join(","));
	}
}

// A types-only package must not ship code.
{
	const pkg = JSON.parse(readFileSync(new URL("../packages/culiq-sandbox/package.json", import.meta.url), "utf8"));
	check("package exposes only types", JSON.stringify(pkg.exports) === JSON.stringify({ ".": { types: "./sandbox.d.ts" } }), JSON.stringify(pkg.exports));
	check("package declares no runtime entry", pkg.main === undefined && pkg.module === undefined);

	// Fields npm needs for a publishable package.
	check("version is a publishable semver", /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(pkg.version) && pkg.version !== "0.0.0", String(pkg.version));
	check("package is public", pkg.publishConfig?.access === "public", JSON.stringify(pkg.publishConfig));
	check("package points at its source repository", typeof pkg.repository?.url === "string" && pkg.repository.url.includes("Culiq"), JSON.stringify(pkg.repository));
	check("package ships only its declarations", JSON.stringify(pkg.files) === JSON.stringify(["sandbox.d.ts"]), JSON.stringify(pkg.files));
	check("types entry exists on disk", existsSync(new URL("../packages/culiq-sandbox/sandbox.d.ts", import.meta.url)));
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
