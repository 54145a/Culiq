# my-tool

A Culiq custom tool.

```sh
pnpm install
pnpm check
```

Edit `culiq-tool.js`. Your editor completes every `sandbox.*` method and its
options from `@culiq/sandbox`.

The tool is a default export with `name`, `description`, `parameters` (JSON
Schema) and `execute(sandbox, input)`. `sandbox` only exists inside `execute`.

To install, open Culiq's settings → Custom tools and load this folder.
