#!/usr/bin/env node

import { mkdirSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const templateDir = resolve(__dirname, "template");

const name = process.argv[2];
if (!name) {
	console.error("Usage: create-culiq <project-name>");
	process.exit(1);
}

if (!/^(?:@[^/]+\/)?[a-zA-Z0-9._-]+$/.test(name)) {
	console.error(`Invalid project name: ${name}`);
	process.exit(1);
}

const target = resolve(process.cwd(), name);
// Tool names reach the model providers, which only accept [A-Za-z0-9_-]; a
// scoped package name (@scope/tool) is valid for package.json but not for a tool.
const toolName = name
	.replace(/^@[^/]+\//, "")
	.replace(/[^a-zA-Z0-9_-]/g, "_")
	.slice(0, 64);
if (!toolName) {
	console.error(`Cannot derive a tool name from: ${name}`);
	process.exit(1);
}
try {
	mkdirSync(target, { recursive: true });
} catch (err) {
	console.error(`Cannot create directory: ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
}

cpSync(templateDir, target, { recursive: true });

// Replace the placeholder name in every template file that carries it. Doing
// this per file rather than per field keeps the README and package.json in step
// when the template gains a file.
for (const file of ["package.json", "culiq-tool.js", "README.md"]) {
	const path = resolve(target, file);
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		continue;
	}
	text = text
		.replaceAll("my-tool", name)
		.replaceAll("my_tool", toolName)
		.replace(/\bname: "my-tool"/g, `name: "${toolName}"`);
	writeFileSync(path, text);
}

// The directory is created at `target` (e.g. @scope/name), so the printed
// path must be relative to the cwd the user ran this from — stripping the
// scope would name a directory that does not exist.
const createdPath = relative(process.cwd(), target) || ".";
console.log(`Created ${name}`);
console.log(`  tool name: ${toolName}`);
console.log(`  cd ${createdPath}`);
console.log(`  pnpm install`);
console.log(`  pnpm check    # type-check your tool`);
