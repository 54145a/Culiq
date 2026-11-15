# my-tool

A Culiq custom tool.

## Develop

```sh
pnpm install
pnpm check
```

`culiq-tool.js` is type-checked against `@culiq/sandbox`, which declares every
`sandbox.*` method and the `ToolDefinition` contract. Hover any `sandbox.` call
in an editor with a TypeScript language server to see its options.

## What a tool is

A default-exported object:

- `name` — the tool name the model calls. Only `[A-Za-z0-9_-]`, max 64 chars.
- `description` — what the model reads to decide when to call it. Say what it
  does and when to use it, not how it is implemented.
- `parameters` — JSON Schema. `additionalProperties: false` keeps the model from
  inventing fields.
- `execute(sandbox, input)` — returns a string. The `sandbox` argument is only
  available here; do not touch it at module scope.

```js
// @ts-check
/** @type {import("@culiq/sandbox").ToolDefinition} */
export default {
	name: "page_title",
	description: "Return the current page's title.",
	parameters: { type: "object", properties: {}, additionalProperties: false },
	execute: async (sandbox) => {
		const tabs = await sandbox.listTabs({ max: 1 });
		return tabs;
	},
};
```

## Sandbox API

`sandbox.readDom`, `click`, `type`, `navigate`, `fetchUrl`, `listTabs`,
`switchTab`, `reloadTab`, `evalInTab`, `evalInAllFrames`, `useSkill`, `subtask`,
`fetch`, `dataUrl`, `tree`, `file`, `dir`, `write`, and the raw `sandbox.chrome.*`
bridge. Each returns a string (except `fetch`, which returns a response object
with `.text()`, `.json()`, `.arrayBuffer()`, `.save(path)`).

Calls are sequential: they act on one shared tab, so do not run them in
parallel with `Promise.all`.

## Install into Culiq

Open Culiq's settings → Custom tools and either load this folder or point it at
the published npm page.
