/**
 * Copy the tool directories into public/custom-tools/, which is what the
 * extension ships and what syncBuiltinTools fetches at startup. The sources
 * of truth live here; everything under public/custom-tools/ is generated.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outRoot = resolve(here, "../../public/custom-tools");
// The directory is fully derived from this package — start empty so removed
// tools cannot linger as stale copies.
rmSync(outRoot, { recursive: true, force: true });
mkdirSync(outRoot, { recursive: true });

for (const entry of readdirSync(here, { withFileTypes: true })) {
	// A tool directory is defined by its contract file — that also skips
	// node_modules and any other non-tool directory that shows up here.
	if (!entry.isDirectory() || !existsSync(join(here, entry.name, "culiq-tool.js"))) continue;
	cpSync(join(here, entry.name), join(outRoot, entry.name), { recursive: true });
	console.log(`builtin-tools: ${entry.name}/culiq-tool.js -> public/custom-tools/${entry.name}/`);
}
