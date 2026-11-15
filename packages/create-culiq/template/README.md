# my-tool

A Culiq custom tool.

```sh
pnpm install
pnpm check
```

Edit `culiq-tool.js`. It is type-checked against `@culiq/sandbox`, so your
editor completes every `sandbox.*` method and its options — that is the
reference, not this file.

The tool is a default export with `name`, `description`, `parameters` (JSON
Schema) and `execute(sandbox, input)`. `sandbox` only exists inside `execute`.

To install, open Culiq's settings → Custom tools and load this folder.
