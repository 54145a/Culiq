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

	// The setup step installs both pnpm and Node. That also removed
	// actions/setup-node, which was what turned `registry-url` +
	// NODE_AUTH_TOKEN into the registry `.npmrc` the publish steps relied on.
	// The token must now come from pnpm's own variable, or publishing fails
	// with E401 while everything before it stays green.
	check("workflow sets up pnpm and Node in one step", /uses: pnpm\/setup@/.test(workflow));
	check("no step still depends on actions/setup-node", !/actions\/setup-node@/.test(workflow), "publish auth came from its registry-url");
	check("publish auth comes from pnpm's own token variable", /pnpm_config__auth:/.test(workflow));

	// pnpm/setup does not install npm, so the dist-tag step must not call it.
	check("dist-tag step does not call npm", !/\bnpm (view|dist-tag)\b/.test(workflow));

	// create-culiq is published today as a 0.0.0 reserved-name placeholder with
	// no bin, so it resolves as a `latest` while being unusable. A guard that
	// only checks whether `latest` exists would keep `pnpm create culiq` broken
	// forever, so the placeholder version must be treated as absent.
	check(
		"latest guard ignores the 0.0.0 placeholder",
		/"\$current" != "0\.0\.0"/.test(workflow),
		"the dist-tag step must not treat 0.0.0 as a usable latest",
	);
}

// 4. The template must resolve the types package by the name that is published.
{
	const template = readJson("packages/create-culiq/template/package.json");
	const dep = template.devDependencies?.["@culiq/sandbox"];
	check("template depends on the published types package", typeof dep === "string", String(dep));
	check("template tracks latest rather than a pinned minor", dep === "latest", String(dep));
	check("template's dependency name matches the package", sandbox.name === "@culiq/sandbox", sandbox.name);
}

// 4b. Each target build must produce its own inputs.
//
// `sandbox-frame.html` and `public/` are build artifacts of `build:assets`, and
// they are gitignored. CRXJS resolves the manifest's `sandbox.pages` entry
// against the repo root, so a build that skips `build:assets` fails with
// "Cannot resolve entry module sandbox-frame.html". CI only ran the smoke tests
// (which build the frame as a side effect) on the chrome leg, so the firefox leg
// — tests skipped — broke while chrome kept passing.
{
	const scripts = root.scripts ?? {};
	for (const target of ["chrome", "firefox"]) {
		const cmd = String(scripts[`build:${target}`] ?? "");
		check(`build:${target} builds the assets it depends on`, cmd.includes("build:assets"), cmd);
	}
	check(
		"the combined build does not repeat build:assets",
		!String(scripts.build ?? "").includes("build:assets"),
		String(scripts.build),
	);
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
