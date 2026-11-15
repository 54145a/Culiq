/**
 * Release invariants for the two published packages.
 *
 * Both carry the extension's release version, so a tag identifies the exact
 * pair that shipped together. The workflow verifies this at publish time, but a
 * mismatch discovered there means a failed release — cheaper to catch here.
 *
 * Run: node scripts/release-invariants-smoke.mjs
 */
import { readFileSync } from "node:fs";

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
	if (ok) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
	}
};

const readJson = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

const root = readJson("package.json");
const manifest = readJson("src/manifest.base.json");
const sandbox = readJson("packages/culiq-sandbox/package.json");
const create = readJson("packages/create-culiq/package.json");

// 1. The extension's own version is consistent across its two sources.
{
	check("manifest version is a Chrome-legal version", /^\d+(\.\d+){0,3}$/.test(manifest.version), manifest.version);
	const rootBase = root.version.split("-")[0];
	check("root package version matches the manifest base", rootBase === manifest.version, `${root.version} vs ${manifest.version}`);
}

// 2. Both packages carry the same version, and it is the extension's.
{
	check("packages share a version", sandbox.version === create.version, `${sandbox.version} vs ${create.version}`);
	check("package version matches the extension", sandbox.version === root.version, `${sandbox.version} vs ${root.version}`);
}

// 3. The workflow publishes both, and publishes the types package first.
{
	const workflow = readFileSync(new URL("../.github/workflows/build.yml", import.meta.url), "utf8");
	check("workflow publishes @culiq/sandbox", /working-directory: packages\/culiq-sandbox/.test(workflow));
	check("workflow publishes create-culiq", /working-directory: packages\/create-culiq/.test(workflow));

	const sandboxAt = workflow.indexOf("working-directory: packages/culiq-sandbox");
	const createAt = workflow.indexOf("working-directory: packages/create-culiq");
	check("types package is published before the scaffolder", sandboxAt >= 0 && createAt > sandboxAt, `sandbox@${sandboxAt} create@${createAt}`);

	check("workflow verifies both package versions", /for dir in packages\/culiq-sandbox packages\/create-culiq/.test(workflow));
	check("workflow sets latest when a prerelease is the first publish", /dist-tag add .* latest/.test(workflow));
}

// 4. The template must resolve the types package by the name that is published.
{
	const template = readJson("packages/create-culiq/template/package.json");
	const dep = template.devDependencies?.["@culiq/sandbox"];
	check("template depends on the published types package", typeof dep === "string", String(dep));
	check("template tracks latest rather than a pinned minor", dep === "latest", String(dep));
	check("template's dependency name matches the package", sandbox.name === "@culiq/sandbox", sandbox.name);
}

// 5. Everything that will be published is publishable.
{
	for (const [label, pkg] of [["@culiq/sandbox", sandbox], ["create-culiq", create]]) {
		check(`${label}: version is publishable`, /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(pkg.version), pkg.version);
		check(`${label}: public access`, pkg.publishConfig?.access === "public", JSON.stringify(pkg.publishConfig));
		check(`${label}: repository points here`, String(pkg.repository?.url ?? "").includes("Culiq"), JSON.stringify(pkg.repository));
	}
}

console.log(`${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
