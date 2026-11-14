/**
 * Registers a Node module-resolution hook that resolves the `@shared/*` alias
 * (and extensionless / directory imports) the way vite.config.ts does, so smoke
 * tests can import real source files instead of re-implementing their logic.
 *
 * Usage: node --import ./scripts/shared-alias-loader.mjs <script>
 */
import { existsSync } from "node:fs";
import { register } from "node:module";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");

function withExtension(absPath) {
	if (/\.[cm]?[jt]sx?$/.test(absPath)) return absPath;
	for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
		if (existsSync(absPath + ext)) return absPath + ext;
	}
	for (const ext of [".ts", ".tsx", ".js"]) {
		const indexed = resolvePath(absPath, `index${ext}`);
		if (existsSync(indexed)) return indexed;
	}
	return absPath;
}

const hookSource = `
import { existsSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const ROOT = ${JSON.stringify(ROOT)};
${withExtension.toString()}
export async function resolve(specifier, context, nextResolve) {
	if (specifier.startsWith("@shared/")) {
		const abs = withExtension(resolvePath(ROOT, "src/shared", specifier.slice(8)));
		return nextResolve(pathToFileURL(abs).href, context);
	}
	if (specifier.startsWith(".") && context.parentURL && context.parentURL.startsWith("file:")) {
		const abs = withExtension(resolvePath(dirname(fileURLToPath(context.parentURL)), specifier));
		return nextResolve(pathToFileURL(abs).href, context);
	}
	return nextResolve(specifier, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(hookSource)}`, import.meta.url);
