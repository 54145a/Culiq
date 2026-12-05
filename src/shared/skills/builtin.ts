import { parseSkillMarkdown } from "./frontmatter";
import type { Skill } from "./index";

/**
 * Builtin skills ship with the extension under `public/skills/<name>/`.
 *
 * Currently no builtin skills are bundled; the directory is reserved so a
 * curated set can be added later without changing the loading code.
 */
const BUILTIN_MANIFEST: string[] = [];

const BUILTIN_PREFIX = "skills";

function builtinUrl(name: string, ...parts: string[]): string {
	return chrome.runtime.getURL([BUILTIN_PREFIX, name, ...parts].join("/"));
}

async function fetchText(url: string): Promise<string | null> {
	try {
		const res = await fetch(url);
		if (!res.ok) return null;
		return await res.text();
	} catch {
		return null;
	}
}

export async function listBuiltinSkills(): Promise<Skill[]> {
	const out: Skill[] = [];
	for (const name of BUILTIN_MANIFEST) {
		const raw = await fetchText(builtinUrl(name, "SKILL.md"));
		if (!raw) continue;
		try {
			const parsed = parseSkillMarkdown(raw);
			out.push({
				id: `builtin:${parsed.name}`,
				name: parsed.name,
				description: parsed.description,
				instructions: parsed.body,
				content: raw,
				source: "builtin",
				enabled: true,
				createdAt: 0,
				updatedAt: 0,
			});
		} catch {
			// skip malformed builtin skill
		}
	}
	return out;
}
