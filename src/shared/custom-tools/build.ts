import type { AgentTool, AgentToolResult } from "../agent/types";
import { addSandboxListener, evaluate, type SandboxOutcome } from "../agent/tools/sandbox";
import type { CustomToolMeta } from "./types";
import { prepareModuleSource } from "./parse";

/**
 * Wrap a custom-tool artifact as an `AgentTool`. The full module source
 * is sent to the sandbox, preserving the scope chain.
 * For multi-tool packages (toolIndex >= 0), calls `tools[i].execute(...)`.
 * For single-tool packages (toolIndex < 0), calls `execute(...)` directly.
 *
 * The module body is evaluated separately from the call, in a function that
 * has no `sandbox` parameter. Its scope chain therefore contains no `sandbox`
 * binding at all, so a top-level reference is a `ReferenceError` rather than a
 * silent `undefined`. Only the returned definition is invoked with the sandbox.
 */
export function buildCustomToolAgentTool(meta: CustomToolMeta, artifact: string): AgentTool {
	const toResult = (value: string, isError = false): AgentToolResult => ({
		content: [{ type: "text", text: value }],
		isError,
	});

	const moduleSource = prepareModuleSource(artifact);
	const member = meta.toolIndex >= 0 ? `tools[${meta.toolIndex}].execute` : "execute";

	// `new Function` bodies do not close over the caller's scope, so evaluating
	// the module through one keeps `sandbox` out of its scope chain even though
	// the outer wrapper has it. The source travels as a JSON string so it is not
	// re-parsed as part of this template.
	const factory = `new Function(${JSON.stringify(`${moduleSource}\nreturn __culiq_default;`)})`;

	return {
		name: meta.toolName,
		description: meta.description,
		parameters: meta.parameters,
		custom: true,
		// Custom tools share the turn's single sandbox session, whose output
		// events form one stream. Unless a tool explicitly opts into parallel,
		// run it sequentially so one call's output cannot be attributed to
		// another's result.
		executionMode: meta.executionMode ?? "sequential",
		async execute(args, signal, output) {
			if (!signal) return toResult("custom tool requires an AbortSignal.", true);
			// The tool emits extra output entries by dispatching on its sandbox
			// object (sandbox.dispatchEvent(new CustomEvent("output", { detail }))).
			const removeListener = addSandboxListener(signal, "output", (detail) => {
				output?.text(typeof detail === "string" ? detail : JSON.stringify(detail));
			});
			const code = [
				`const __culiq_def = await ${factory}();`,
				`return await __culiq_def.${member}(sandbox, ${JSON.stringify(args)});`,
			].join("\n");
			let outcome: SandboxOutcome;
			try {
				outcome = await evaluate(signal, code);
			} catch (err) {
				return toResult(`error:\n${err instanceof Error ? err.message : String(err)}`, true);
			} finally {
				removeListener();
			}
			if (!outcome.ok) return toResult(`error:\n${outcome.error}`, true);
			// Legacy channel: the loop drops this when the tool emitted outputs.
			return toResult(outcome.value);
		},
	};
}
