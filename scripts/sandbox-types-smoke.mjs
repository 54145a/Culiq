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
// A custom tool's module body is evaluated separately from the call, in a
// function that takes no `sandbox` parameter, so its scope chain has no
// `sandbox` binding: a top-level reference is a `ReferenceError` rather than a
// silent `undefined`. Only the returned definition is invoked with the sandbox.
// Mirror `buildCustomToolAgentTool`'s template so this test fails if that
// separation is lost — shadowing the name with `undefined` would look similar
// but let `typeof sandbox` and property access through.
{
	const prepareModuleSource = (source) =>
		source.replace(/^([ \t]*)export\s+default\s+/m, "$1const __culiq_default = ").replace(/;\s*$/, "");

	/** Reproduce the code build.ts sends, then run it the way the frame does. */
	const runTool = async (artifact, sandbox) => {
		const moduleSource = prepareModuleSource(artifact);
		const factory = `new Function(${JSON.stringify(`${moduleSource}\nreturn __culiq_default;`)})`;
		const code = [`const __culiq_def = await ${factory}();`, "return await __culiq_def.execute(sandbox, {});"].join("\n");
		const fn = new Function("sandbox", `return (async () => { ${code} })()`);
		return fn(sandbox);
	};

	const probe = await runTool(
		[
			"const topType = typeof sandbox;",
			'const direct = (() => { try { sandbox; return "reached"; } catch (e) { return e.constructor.name; } })();',
			'export default { name: "t", execute: async (sandbox) => topType + "|" + direct + "|" + typeof sandbox };',
		].join("\n"),
		{ output() {} },
	);
	check("a tool's top level cannot reach sandbox", probe.startsWith("undefined|ReferenceError"), probe);
	check("execute still receives the sandbox", probe.endsWith("|object"), probe);

	// The module body is re-evaluated per invocation, not cached once.
	delete globalThis.__culiqRuns;
	const counting = [
		"globalThis.__culiqRuns = (globalThis.__culiqRuns ?? 0) + 1;",
		'export default { name: "t", execute: async () => globalThis.__culiqRuns };',
	].join("\n");
	await runTool(counting, {});
	await runTool(counting, {});
	check("the module body runs once per invocation", globalThis.__culiqRuns === 2, String(globalThis.__culiqRuns));
	delete globalThis.__culiqRuns;

	// The wrapper is a plain function body, so module syntax is not available.
	const syntaxError = (src) => {
		try {
			new Function("sandbox", `return (async () => { ${src} })()`);
			return null;
		} catch (err) {
			return err instanceof SyntaxError ? err.message : String(err);
		}
	};
	check("import statements are rejected", /import statement outside a module/.test(syntaxError('import x from "y";') ?? ""));
	check("export statements are rejected", /Unexpected token 'export'/.test(syntaxError("export const a = 1;") ?? ""));
	check(
		"top-level await works",
		await new Function("sandbox", 'return (async () => { return await Promise.resolve(1); })()')() === 1,
	);

	// The doc comment is the contract authors read, so it must not contradict
	// the behaviour pinned above.
	check("declarations say a top-level sandbox reference throws", /top-level reference to `sandbox` throws/i.test(DTS));
	check("declarations no longer claim sandbox is reachable at module time", !/top-level code can already reach it/i.test(DTS));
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

	// The package must type-check on its own terms. Without a tsconfig of its
	// own, these declarations were only ever checked through the root config,
	// whose DOM lib hid the fact that the package depends on DOM — dropping a
	// `reference lib` looked harmless because nothing compiled the file alone.
	const pkgTsconfigPath = "packages/culiq-sandbox/tsconfig.json";
	check("the types package has its own tsconfig", existsSync(new URL(`../${pkgTsconfigPath}`, import.meta.url)));
	if (existsSync(new URL(`../${pkgTsconfigPath}`, import.meta.url))) {
		const own = JSON.parse(readFileSync(new URL(`../${pkgTsconfigPath}`, import.meta.url), "utf8"));
		const ownLib = own.compilerOptions?.lib ?? [];
		check("the types package declares the DOM lib it depends on", ownLib.some((l) => /^dom$/i.test(l)), ownLib.join(","));
		check("the types package includes its declarations", (own.include ?? []).some((p) => p.includes("sandbox.d.ts")), JSON.stringify(own.include));

		const checkScript = String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts?.check ?? "");
		check("pnpm check covers the types package", checkScript.includes(pkgTsconfigPath), "otherwise it is never checked alone");
	}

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
