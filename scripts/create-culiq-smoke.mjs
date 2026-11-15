/**
 * Smoke test for create-culiq: scaffolds a project into a temp dir and checks
 * that what it produces is coherent.
 *
 * The template is the first thing a custom-tool author sees, so the failures
 * worth catching are the ones that make the generated project wrong on arrival:
 * a missing "type": "module" (Node treats the ESM file as CommonJS), a lib that
 * predates the APIs people actually use, or a placeholder name left unreplaced.
 *
 * Run: node scripts/create-culiq-smoke.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLI = join(ROOT, "packages/create-culiq/index.js");
const workdir = mkdtempSync(join(tmpdir(), "culiq-scaffold-"));

const scaffold = (name) => {
	execFileSync(process.execPath, [CLI, name], { cwd: workdir, stdio: "pipe" });
	return join(workdir, name);
};

try {
	// 1. A plain name scaffolds a complete project.
	{
		const dir = scaffold("my-echo-tool");
		for (const file of ["culiq-tool.js", "package.json", "tsconfig.json", "README.md"]) {
			check(`scaffolds ${file}`, existsSync(join(dir, file)));
		}

		const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		check("package name is replaced", pkg.name === "my-echo-tool", pkg.name);
		check("generated project is ESM", pkg.type === "module", String(pkg.type));
		// "latest" on purpose: the package is pre-1.0, where a caret range locks
		// the minor and the template would silently stop receiving updates.
		check("sandbox types track the latest release", pkg.devDependencies?.["@culiq/sandbox"] === "latest", String(pkg.devDependencies?.["@culiq/sandbox"]));
		check("check script exists", pkg.scripts?.check === "tsc --noEmit", JSON.stringify(pkg.scripts));

		const tool = readFileSync(join(dir, "culiq-tool.js"), "utf8");
		check("tool name is replaced", tool.includes('name: "my-echo-tool"'), tool.match(/name: "[^"]*"/)?.[0]);
		check("no placeholder tool name survives", !tool.includes("my_tool"));
		check("tool declares the sandbox type", tool.includes('import("@culiq/sandbox").ToolDefinition'));

		const tsconfig = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8"));
		const lib = (tsconfig.compilerOptions?.lib ?? []).join(",").toLowerCase();
		check("lib includes a modern ECMAScript version", /es20(19|2\d)/.test(lib), lib);
		check("checkJs is on", tsconfig.compilerOptions?.checkJs === true);
		check("strict is on", tsconfig.compilerOptions?.strict === true);

		const readme = readFileSync(join(dir, "README.md"), "utf8");
		check("readme is renamed too", readme.includes("my-echo-tool"), readme.split("\n")[0]);
		check("readme points at the types rather than listing the API", readme.includes("@culiq/sandbox") && !readme.includes("sandbox.fetchUrl"));
		check("readme stays short", readme.split("\n").length <= 20, `${readme.split("\n").length} lines`);
	}

	// 2. A scoped package keeps its package name but gets a legal tool name.
	{
		const dir = scaffold("@acme/my.tool");
		const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		check("scoped package name is preserved", pkg.name === "@acme/my.tool", pkg.name);

		const tool = readFileSync(join(dir, "culiq-tool.js"), "utf8");
		const toolName = /name: "([^"]*)"/.exec(tool)?.[1];
		check("tool name is legal for providers", /^[A-Za-z0-9_-]{1,64}$/.test(toolName ?? ""), String(toolName));
		check("tool name drops the scope", toolName === "my_tool", String(toolName));
	}

	// 3. Invalid names are rejected rather than producing a broken project.
	{
		let rejected = false;
		try {
			execFileSync(process.execPath, [CLI, "bad name!"], { cwd: workdir, stdio: "pipe" });
		} catch {
			rejected = true;
		}
		check("rejects an invalid project name", rejected);
		check("rejection leaves nothing behind", !existsSync(join(workdir, "bad name!")));
	}

	// 4. No argument prints usage and exits non-zero.
	{
		let failed = false;
		try {
			execFileSync(process.execPath, [CLI], { cwd: workdir, stdio: "pipe" });
		} catch {
			failed = true;
		}
		check("requires a project name", failed);
	}

	// 5. The published package ships the template and the bin.
	{
		const pkg = JSON.parse(readFileSync(join(ROOT, "packages/create-culiq/package.json"), "utf8"));
		check("version is publishable", /^\d+\.\d+\.\d+/.test(pkg.version) && pkg.version !== "0.0.0", pkg.version);
		check("bin points at the cli", pkg.bin?.["create-culiq"] === "index.js", JSON.stringify(pkg.bin));
		check("files includes the template", (pkg.files ?? []).includes("template"), JSON.stringify(pkg.files));
		check("package is public", pkg.publishConfig?.access === "public");
		check("repository is set", typeof pkg.repository?.url === "string" && pkg.repository.url.includes("Culiq"));
	}
} finally {
	rmSync(workdir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
