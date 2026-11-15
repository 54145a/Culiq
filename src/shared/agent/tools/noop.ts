import type { AgentTool } from "../types";
import { defineTool } from "./catalog";

export const noopTool: AgentTool = defineTool("noop", {
	parameters: {
		type: "object",
		properties: {
			message: {
				type: "string",
				description: "Text to echo back.",
			},
		},
		required: ["message"],
		additionalProperties: false,
	},
	async execute(args) {
		const message = typeof args.message === "string" ? args.message : JSON.stringify(args.message);
		return {
			content: [{ type: "text", text: `Echo: ${message}` }],
		};
	},
});
