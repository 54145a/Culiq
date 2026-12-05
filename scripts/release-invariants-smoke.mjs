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
import { parse } from "yaml";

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

// 0. The package manager is pinned by range, not by exact version.
//
// `packageManager` names one exact version, and pnpm silently ignores a range
// there — a project that wrote `pnpm@^12` would keep using whatever pnpm it
// happened to have. `devEngines.packageManager` is the field that supports
// ranges, and the floor matters: `pnpm dist-tag` only gained OIDC support in
// 12.12.1, and before that the release workflow's dist-tag step fell back to
// stored credentials and failed with ERR_PNPM_UNAUTHORIZED.
{
	const pm = root.devEngines?.packageManager;
	check("package manager is declared via devEngines", Boolean(pm), JSON.stringify(root.devEngines));
	check("devEngines names pnpm", pm?.name === "pnpm", String(pm?.name));
	const version = String(pm?.version ?? "");
	check("the version is a range, not an exact pin", /[<>=^~*]/.test(version), version);
	check("the range keeps dist-tag OIDC available", /12\.12\.1/.test(version), `${version} must not drop below 12.12.1`);
	check("the range does not span a major", !/\^?\s*\*|>=\s*\d+\s*$/.test(version), version);
	check("the legacy exact field is gone", root.packageManager === undefined, String(root.packageManager));
}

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
	const workflow = parse(readFileSync(new URL("../.github/workflows/build.yml", import.meta.url), "utf8"));
	const job = workflow.jobs["publish-npm"];
	const steps = job?.steps ?? [];
	/** The step whose `working-directory` publishes the given package. */
	const publishStep = (dir) => steps.find((step) => step["working-directory"] === dir);
	const runOf = (step) => String(step?.run ?? "");
	const allRun = steps.map(runOf).join("\n");

	check("workflow publishes @culiq/sandbox", Boolean(publishStep("packages/culiq-sandbox")));
	check("workflow publishes create-culiq", Boolean(publishStep("packages/create-culiq")));

	const sandboxAt = steps.findIndex((step) => step["working-directory"] === "packages/culiq-sandbox");
	const createAt = steps.findIndex((step) => step["working-directory"] === "packages/create-culiq");
	check("types package is published before the scaffolder", sandboxAt >= 0 && createAt > sandboxAt, `sandbox@${sandboxAt} create@${createAt}`);

	check("workflow verifies both package versions", /for dir in packages\/culiq-sandbox packages\/create-culiq/.test(allRun));
	check("workflow sets latest when a prerelease is the first publish", /dist-tag add .* latest/.test(allRun));

	// The setup step installs both pnpm and Node. That also removed
	// actions/setup-node, which was what turned `registry-url` +
	// NODE_AUTH_TOKEN into the registry `.npmrc` the publish steps relied on.
	const uses = steps.map((step) => String(step.uses ?? ""));
	check("workflow sets up pnpm and Node in one step", uses.some((u) => u.startsWith("pnpm/setup@")));
	check("no step still depends on actions/setup-node", !uses.some((u) => u.startsWith("actions/setup-node@")), "publish auth came from its registry-url");

	// Publishing authenticates through OIDC, so the job needs `id-token: write`
	// and must not carry a long-lived token. Without the permission pnpm falls
	// back to configured credentials, which do not exist in CI — the publish
	// then fails with E401 after everything before it stayed green.
	check("publish job grants id-token: write", job?.permissions?.["id-token"] === "write", JSON.stringify(job?.permissions));
	const envKeys = [...Object.keys(job?.env ?? {}), ...steps.flatMap((step) => Object.keys(step.env ?? {}))];
	check(
		"no long-lived npm token is wired into the workflow",
		!envKeys.some((k) => /NODE_AUTH_TOKEN|pnpm_config__auth/i.test(k)),
		envKeys.join(","),
	);

	// pnpm/setup does not install npm, so the dist-tag step must not call it.
	check("dist-tag step does not call npm", !/\bnpm (view|dist-tag)\b/.test(allRun));

	// Each publish skips a version that is already on the registry. A tag whose
	// packages were published locally first must not fail on the first one and
	// leave the rest unpublished, so every publish step carries the guard.
	for (const dir of ["packages/culiq-sandbox", "packages/create-culiq"]) {
		const step = steps.find((s) => s["working-directory"] === dir);
		check(`${dir}: skips an already-published version`, /pnpm view "\$name@\$version" version/.test(runOf(step)), runOf(step).slice(0, 120));

		// A tag build checks out a detached HEAD, which pnpm rejects as "not the
		// publish branch". `--no-git-checks` is the only thing that reliably gets
		// past it: CI=true reaches the shell but does not change pnpm's mind on
		// the GitHub runner. The checks it disables — clean tree, branch, remote
		// sync — are answered by the tag itself.
		check(`${dir}: publishes from a detached tag checkout`, /pnpm publish\b[^\n]*--no-git-checks/.test(runOf(step)), runOf(step).slice(-120));
	}

	// create-culiq is published today as a 0.0.0 reserved-name placeholder with
	// no bin, so it resolves as a `latest` while being unusable. A guard that
	// only checks whether `latest` exists would keep `pnpm create culiq` broken
	// forever, so the placeholder version must be treated as absent.
	check(
		"latest guard ignores the 0.0.0 placeholder",
		/"\$current" != "0\.0\.0"/.test(allRun),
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
// "Cannot resolve entry module sandbox-frame.html". This only broke in CI on a
// clean checkout, and only for whichever target did not happen to run the smoke
// tests first.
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

// 4c. One job builds both targets.
//
// A matrix checked out and installed the workspace twice to save a few seconds
// of bundling, and it split the log across two runs. Both targets write their
// own `dist-<target>`, so a single job can build them in sequence.
{
	const workflow = parse(readFileSync(new URL("../.github/workflows/build.yml", import.meta.url), "utf8"));
	const build = workflow.jobs.build;
	check("the build job has no matrix", build.strategy?.matrix === undefined, JSON.stringify(build.strategy));
	const runOf = (step) => String(step?.run ?? "");
	const allRun = (build.steps ?? []).map(runOf).join("\n");
	check("the build job builds both targets", /pnpm build\b/.test(allRun), allRun.slice(0, 120));
	check("it packages both targets", /dist-chrome/.test(allRun) && /dist-firefox/.test(allRun));
	check("it verifies both manifests", /for target in chrome firefox/.test(allRun));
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
