# Culiq

<img src="./img/README/Screenshot_20261017_083046.png" alt="Culiq" width="30%" >

**English** | [中文](README_zh.md)

> Maintained Fork of Curio that aims to create an extendable browser agent platform

A browser-extension browser agent that automatically operates the browser for you — opening pages, reading content, clicking buttons, filling forms, running JavaScript, and doing basic reverse engineering. Supports Chrome, Edge, and Firefox.

### Features

- Sidebar chat with streaming output, Markdown rendering, and collapsible tool-call cards
- Light / dark theme toggle; the theme preference is saved automatically
- Multi-session management: create, switch, delete; survives refresh
- Agent tools:
  - `navigate` — open a URL and wait for it to finish loading
  - `read_dom` — read page content in `markdown` (default, cleaned by Defuddle) / `readable_html` / `html` / `outline` (headings, links, forms with CSS selectors) modes
  - `screenshot` — capture the active tab's visible viewport for vision-capable models to analyze images, canvas, charts, layout, and visual state
  - `click` — click an element, auto-scrolling into view
  - `type` — type text into an input, textarea, or contenteditable
  - `eval_js` — run JavaScript in the MAIN or ISOLATED world to access page globals, framework state, or hook fetch / XHR
  - `list_tabs` — list all open tabs (id / url / title / active state)
  - `switch_tab` — activate a tab by id and focus its window
  - `reload_tab` — reload a tab, optionally bypassing the cache
  - `fetch_url` — read a URL's rendered content: it opens a new tab, extracts the content, and **closes the tab** afterwards (`afterLoad: "open"` keeps it for follow-up tools); `mode` supports markdown / html / readable_html / outline and `selector` limits extraction to one element's subtree; for API endpoints and static pages, not for interactive browsing (use `navigate` + DOM tools)
  - `read_console` — read the page's console output (log / warn / error / uncaught exceptions) captured since the hook was installed, with an optional `level` filter
  - `use_skill` — load a skill's full instructions by name, on demand
  - `subtask` — delegate a narrow, self-contained task to a sub-agent that runs autonomously with the same browser tools
  - `sandbox_exec` — run JavaScript in a restricted Worker; see below
- **Skills system** (AgentSkills-compatible): a skill is a **reusable prompt** — `SKILL.md` instructions only. The system prompt injects an `<available_skills>` index (name + description), and `use_skill` loads the full text on demand. Import a skill from a local folder; only `SKILL.md` is read and skills are never executed. They can also be picked per message from the composer
- **`sandbox_exec` sandbox** — runs JavaScript in a restricted Worker (no chrome.*), exposing OPFS helpers (`sandbox.file()`, `sandbox.dir()`, `sandbox.write()`, `sandbox.tree()`, `sandbox.stat()`, `sandbox.dataUrl()`), `sandbox.fetch` (extension-origin, CORS-free), a whitelisted chrome bridge `sandbox.chrome.tabs.*` (including create/duplicate) / `sandbox.chrome.windows.*`, and `sandbox.evalInTab({ tabId, world, code })` / `sandbox.evalInAllFrames({ tabId, world, code })` (pierces iframes; combine with `sandbox.write` to store page content). Top-level helpers take a single options object, e.g. `sandbox.click({ selector: "#submit" })`; for file work, patching, write-capable skills, and computation — instead of stacking dedicated tools. Results come back through `sandbox.output(text)`, which emits one entry per call, so a batch of pages is one round trip
- **Custom tools** — drop-in `.js` modules (`export default { name, description, parameters, execute(sandbox, input) }`) loaded from a folder in **Settings → Custom tools**; `bing_search` and `set_file_input` ship as built-ins. Scaffold a typed project with `pnpm create culiq`, which installs `@culiq/sandbox` for editor completion on every `sandbox.*` method
- **MCP client** — connect to Model Context Protocol servers (Streamable HTTP or legacy SSE) in **Settings → MCP servers**; their tools are exposed to the agent as `server-tool` and toggle per server. The URL must include the server's endpoint path (e.g. `…/mcp` for HTTP, `…/sse` for SSE). A broken server surfaces as a `server-__connection_error` diagnostic tool instead of failing silently.
- Supports OpenAI Chat Completions and Anthropic Messages compatible APIs (DeepSeek, Moonshot, etc.)
- Automatic context compression: automatically summarizes the oldest turns as the conversation nears the model's context window, keeping the recent conversation verbatim to avoid exceeding the context limit on long sessions
- Pure add-on form; operates directly on the current page

### Implementation

- **Side panel** — chat UI in Preact + Tailwind + Vite, with Streamdown rendering streaming-aware Markdown (it repairs incomplete Markdown mid-stream and memoizes settled blocks)
- **Service worker** — the agent loop streams the LLM; provider differences are unified by the Vercel AI SDK (`streamText` + `@ai-sdk/openai-compatible` / `@ai-sdk/anthropic`, including DeepSeek reasoning and Anthropic thinking signatures), dispatches tool calls, and captures the active tab's visible viewport in the background
- **Context compression** — estimates per-turn token usage (tokenx) inside the agent loop; past the context-window threshold, the oldest turns are handed to the LLM for summarization while the most recent turns stay verbatim, preserving AI / tool-result pairing
- **Content script** — injected into all pages, performs DOM operations (read_dom / click / type and friends)
- **Page execution worlds** — on-demand `chrome.scripting.executeScript` in the MAIN or ISOLATED world so `eval_js` can access page globals, framework state, or an isolated DOM environment
- **Skills** — a skill is a reusable prompt. User skills are imported from a local folder into **OPFS** (Origin Private File System, extension-private and origin-scoped; `skills/<name>/SKILL.md`), with metadata (enabled, etc.) in `chrome.storage.local`; only the markdown body is kept, and `use_skill` loads it on demand with truncation. Skills are text: they are never executed
- **Sandbox** — `sandbox_exec` runs agent-provided JS in a dedicated Worker loaded from a static extension file (no chrome.*, least privilege); the sandbox exposes OPFS helpers (`sandbox.write`, `sandbox.file`, `sandbox.dir`, `sandbox.tree`), `sandbox.fetch`, and the whitelisted chrome bridge (worker-side proxy → postMessage → the SW runs the real chrome.* with whitelist + argument validation). API declarations are injected into the system prompt as a compact .d.ts; `sandbox.docs(name)` returns details on demand. The worker persists within a turn (terminates when the SW suspends), and cross-turn state lives in OPFS. The worker runs in a hidden iframe inside the panel (a window context — Chrome's service worker cannot call `new Worker`), so the mechanism is identical on Chrome and Firefox; a single-panel guard ensures only one host iframe exists.

### Installation

#### 1. Download a release

Find the artifact for your browser on the [Releases](https://github.com/54145a/Culiq/releases) page:

- Chrome / Edge: `culiq-vX.Y.Z-chrome.zip`
- Firefox (128+): `culiq-vX.Y.Z-firefox.xpi`

##### Chrome / Edge

1. Unzip the archive to any directory
2. Open `chrome://extensions` (`edge://extensions` for Edge), enable Developer mode in the top-right
3. **Load unpacked** → select the directory
4. Click the Culiq icon in the toolbar to open the sidebar

##### Firefox

Release XPIs are unsigned, so Firefox stable will refuse them from `about:addons`. Load one temporarily instead:

1. Open `about:debugging#/runtime/this-firefox`
2. **Load Temporary Add-on…** → select the `.xpi` file

A temporary add-on disappears when Firefox restarts, and must be loaded again. For a permanent install, build from source and use `about:debugging` the same way, or sign the XPI yourself.

#### 2. Build from source

```bash
git clone https://github.com/54145a/Culiq.git
cd Culiq
pnpm install
pnpm run build         # produces dist-chrome/ and dist-firefox/
# or build individually:
# pnpm run build:chrome
# pnpm run build:firefox
```

Node 22.18+ and [pnpm](https://pnpm.io/installation) are required (see `.nvmrc`); the smoke tests import TypeScript directly and rely on Node's type stripping.

Load the unpacked extension: use `dist-chrome/` in Chrome, or `about:debugging#/runtime/this-firefox` → `dist-firefox/manifest.json` in Firefox.

### Configuration

Configure providers in the sidebar **Settings**:

| Provider | Bundled models | base URL |
| --- | --- | --- |
| OpenAI | `gpt-4o-mini` and more | custom |
| Anthropic | `claude-sonnet-4-5-20250929` and more | custom |

Fill in the API key, adjust the base URL or Model ID as needed, and Save. OpenAI Chat Completions or Anthropic Messages compatible endpoints (DeepSeek, Moonshot, local vLLM, etc.) can be reached by changing the base URL. Screenshots require a model and endpoint with vision support. API keys are stored in `chrome.storage.local` and are only sent to the LLM API.

**Picking a model**: the **Model** picker above the chat input lists enabled models and is remembered per session. In **Settings → Models** every model has an enable/disable switch — bulk-added models (via a provider's "Fetch models" button) start disabled until you turn them on. The sub-agent model (Settings → Sub-agent) can be left on "Use main model" to follow the conversation's model.

**Context management**: when the conversation nears the model's context window, the oldest turns are summarized automatically and the recent conversation stays verbatim, avoiding overflow on long sessions. Configure in **Settings → Context management**:

- **Context window (tokens)** — your model's context window size; a conservative default is used if left empty
- **Trigger at (% of context window)** — the ratio that triggers compression, default 70%
- **Keep recent turns verbatim** — complete recent turns kept when compressing, default 4

**Skills**: manage skills in **Settings → Skills**. The extension ships with no built-in skills. **Import skill folder…** selects a local folder containing `SKILL.md` (AgentSkills format; frontmatter requires `name` and `description`).

A skill is a reusable prompt: only `SKILL.md` is imported, other files in the folder are ignored, and nothing is ever executed. User skills can be enabled / disabled or deleted individually, and enabled skills can be attached to a single message from the composer for that turn. To modify a skill, the model can write OPFS directly through `sandbox_exec`'s `sandbox.write` (e.g. `sandbox.write("skills/<name>/SKILL.md", content)`). Treat third-party skills as untrusted text and review them before importing.

**Custom tools**: manage in **Settings → Custom tools**. A tool is a single `.js` file whose default export is `{ name, description, parameters, execute(sandbox, input) }`; metadata is read by parsing the source with acorn, never by evaluating it. `bing_search` and `set_file_input` ship built in. Run `pnpm create culiq` to scaffold a typed project that installs `@culiq/sandbox`, so your editor completes every `sandbox.*` method and its options.

**MCP servers**: manage in **Settings → MCP servers**. Add a server by name + URL + transport (Streamable HTTP or legacy SSE) and enable it; its tools appear to the agent as `server-tool`. **Test** verifies connectivity and reports the exposed tool count. Each turn opens a fresh connection to enabled servers and closes it when the turn ends. MCP servers are third-party code that may have external side effects — only enable servers you trust.

### License

MIT
