import { getSkill, listSkills } from "@shared/skills";
import type { AgentTool } from "../../types";
import { defineTool } from "../catalog";

const DEFAULT_MAX_CHARS = 8_000;

export const useSkillTool: AgentTool = defineTool("use_skill", {
	parameters: {
		type: "object",
		properties: {
			name: { type: "string", description: "Skill name to read." },
			maxChars: {
				type: "number",
				description: `Truncate the instructions to this many chars. Default ${DEFAULT_MAX_CHARS}.`,
			},
		},
		required: ["name"],
		additionalProperties: false,
	},
	async execute(args) {
		const name = String(args.name);
		const skill = await getSkill(name);
		if (!skill) {
			const names = (await listSkills()).map((s) => s.name).join(", ");
			return {
				content: [
					{
						type: "text",
						text: `Skill not found: ${name}${names ? `\nAvailable skills: ${names}` : "\nNo skills installed."}`,
					},
				],
				isError: true,
			};
		}

		const maxChars = typeof args.maxChars === "number" ? Math.max(100, Math.floor(args.maxChars)) : DEFAULT_MAX_CHARS;
		const truncated = skill.instructions.length > maxChars;
		const text = truncated
			? `${skill.instructions.slice(0, maxChars)}\n…[truncated ${skill.instructions.length - maxChars} more chars]`
			: skill.instructions;

		return {
			content: [{ type: "text", text }],
		};
	},
});
