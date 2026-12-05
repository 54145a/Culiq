# Culiq

[English](README.md) | **中文**

> Fork of Curio that aims to create an extendable browser agent platform

一个浏览器扩展形式的 browser agent，能够自动帮你操作浏览器，比如打开网页、读取内容、点击按钮、填写表单、执行 JavaScript，以及进行基本的逆向分析。支持 Chrome、Edge 和 Firefox。

### 功能特性

- 侧边栏聊天，流式输出，Markdown 渲染，工具调用以可折叠卡片展示
- 支持亮色 / 暗色主题切换，主题偏好会自动保存
- 多会话管理：创建、切换、删除，刷新后保留
- Agent 工具：
  - `navigate` —— 打开 URL 并等待加载完成
  - `read_dom` —— 读取页面内容，支持 markdown（默认，Defuddle 清洗）/ readable_html / html / outline（标题、链接、表单与 CSS 选择器）四种模式
  - `screenshot` —— 截取当前标签页的可见区域，让支持视觉输入的模型分析图片、画布、图表、布局和视觉状态
  - `click` —— 点击元素，自动滚动到视野内
  - `type` —— 在 input、textarea、contenteditable 中输入文本
  - `eval_js` —— 在 MAIN 或 ISOLATED world 执行 JavaScript，可以访问页面 globals、框架状态或 hook fetch / XHR
  - `list_tabs` —— 列出所有打开的标签页（id / url / title / 激活状态）
  - `switch_tab` —— 按 id 激活标签页并聚焦对应窗口
  - `reload_tab` —— 刷新标签页，可选强制绕过缓存
  - `fetch_url` —— 读取 URL 的渲染内容：新开标签加载后提取并**关闭**该标签（`afterLoad: "open"` 则保留供后续工具使用）；`mode` 支持 markdown / html / readable_html / outline，可用 `selector` 只取某个元素子树；适用于 API / 静态页，需要交互的页面浏览请用 `navigate` + DOM 工具
  - `read_console` —— 读取页面的 console 输出（log / warn / error / 未捕获异常），可用 `level` 过滤
  - `use_skill` —— 按名称按需加载技能的完整指令
  - `subtask` —— 把范围明确的独立任务委派给子 agent，由它用同一套浏览器工具自主完成
- **Skills 技能系统**（AgentSkills 规范兼容）：技能就是一段**可复用的提示词**，只有 `SKILL.md` 指令。系统提示注入 `<available_skills>` 索引（名称 + 描述），`use_skill` 按需加载完整正文。技能从本地文件夹导入，只读取 `SKILL.md`，任何内容都不会被执行；也可在输入框为单条消息临时选择技能
- **`sandbox_exec` 沙箱** —— 在受限 Worker（无 chrome.*）里执行 JavaScript，暴露 OPFS 辅助方法（`sandbox.file()`、`sandbox.dir()`、`sandbox.write()`、`sandbox.tree()`、`sandbox.stat()`、`sandbox.dataUrl()`）、`sandbox.fetch`（扩展源免 CORS 网络）、白名单 chrome 桥 `sandbox.chrome.tabs.*`（含 create/duplicate）/ `sandbox.chrome.windows.*`、`sandbox.evalInTab({ tabId, world, code })` 与 `sandbox.evalInAllFrames({ tabId, world, code })`（穿透 iframe；配合 `sandbox.write` 可把页面内容存盘）。顶层 helper 统一接收单个 options 对象，例如 `sandbox.click({ selector: "#submit" })`；用于文件操作、打补丁、写内容的技能与计算，替代堆叠专用工具。结果通过 `sandbox.output(text)` 返回，每次调用成为一条输出，因此批量读取多个页面只需一次往返
- **自定义工具** —— 单个 `.js` 模块（`export default { name, description, parameters, execute(sandbox, input) }`），在 **Settings → Custom tools** 中从文件夹加载；内置 `bing_search` 与 `set_file_input`。用 `pnpm create culiq` 生成带类型的项目脚手架，它会安装 `@culiq/sandbox`，让编辑器补全所有 `sandbox.*` 方法
- **MCP 客户端** —— 在 **Settings → MCP servers** 中连接 Model Context Protocol 服务器（Streamable HTTP 或旧式 SSE）；其工具以 `server-tool` 形式暴露给 Agent，并按服务器单独启停。URL 必须包含服务器的端点路径（HTTP 用 `…/mcp`，SSE 用 `…/sse`）。连接失败的服务器会暴露为 `server-__connection_error` 诊断工具而非静默失败
- 支持 OpenAI Chat Completions 和 Anthropic Messages 兼容 API（如 DeepSeek、Moonshot）
- 自动上下文压缩：对话接近模型上下文窗口时自动摘要最旧的轮次、保留最近的对话原文，避免长会话超出上下文限制
- 纯插件形式，可以直接操作当前界面

### 实现

- **Side panel** —— 对话 UI 用 Preact + Tailwind + Vite，Markdown 由 Streamdown 渲染（能修复流式输出中途未闭合的 Markdown，并对已稳定的块做记忆化）
- **Service worker** —— agent loop 流式调用 LLM；Provider 差异由 Vercel AI SDK（`streamText` + `@ai-sdk/openai-compatible` / `@ai-sdk/anthropic`）统一处理（含 DeepSeek reasoning 与 Anthropic thinking 签名），分发 tool call，并在后台截取当前标签页的可见区域
- **上下文压缩** —— agent loop 内按 turn 估算 token 用量（tokenx），超过上下文窗口阈值时把最旧的轮次交给 LLM 摘要，保留最近的轮次原文，保证 AI / tool result 消息配对完整
- **Content script** —— 注入到所有页面，承担 DOM 操作（read_dom / click / type 等）
- **Page execution worlds** —— 按需通过 `chrome.scripting.executeScript` 在 MAIN 或 ISOLATED world 执行代码，让 `eval_js` 访问页面 globals、框架内部状态或隔离的 DOM 环境
- **Skills** —— 技能就是一段可复用的提示词。技能由用户从本地文件夹导入存入 **OPFS**（Origin Private File System，扩展私有、origin 隔离；`skills/<name>/SKILL.md`），元数据（enabled 等）存 `chrome.storage.local`；只保留 markdown 正文，由 `use_skill` 按需加载（可截断）。技能是纯文本，不会被执行
- **Sandbox** —— `sandbox_exec` 在从静态扩展文件加载的专用 Worker（无 chrome.* 最小权限）中执行 Agent 提供的 JS；沙箱暴露 OPFS 辅助方法（`sandbox.write`、`sandbox.file`、`sandbox.dir`、`sandbox.tree`、`sandbox.stat`、`sandbox.dataUrl`）、`sandbox.fetch` 与白名单 chrome 桥（Worker 侧代理 → postMessage → SW 执行真实 chrome.*，白名单 + 参数校验）。API 声明以紧凑 .d.ts 注入 system prompt，`sandbox.docs(name)` 按需返回详情；Worker 单 turn 内持久（SW 挂起即终止），跨 turn 状态落到 OPFS。Worker 跑在面板内的隐藏 iframe 里（窗口上下文——Chrome 的 service worker 无法 `new Worker`），因此 Chrome 与 Firefox 机制完全一致；单面板守卫确保只存在一个宿主 iframe

### 安装

#### 1. 下载 release

在 [Releases](https://github.com/54145a/Culiq/releases) 页面找到对应浏览器的产物：

- Chrome / Edge：`culiq-vX.Y.Z-chrome.zip`
- Firefox（128+）：`culiq-vX.Y.Z-firefox.xpi`

##### Chrome / Edge

1. 解压 zip 到任意目录
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），启用右上角开发者模式
3. **加载已解压的扩展程序** → 选择解压目录
4. 点击工具栏的 Culiq 图标打开侧边栏

##### Firefox

Release 的 xpi 未签名，Firefox 正式版会拒绝从 `about:addons` 安装。请改用临时加载：

1. 打开 `about:debugging#/runtime/this-firefox`
2. 点击 **临时载入附加组件…** → 选择 `.xpi` 文件

临时附加组件在 Firefox 重启后会消失，需要重新载入。若需永久安装，请从源码构建后同样通过 `about:debugging` 载入，或自行签名 xpi。

#### 2. 从源码构建

```bash
git clone https://github.com/54145a/Culiq.git
cd Culiq
pnpm install
pnpm run build         # 同时产出 dist-chrome/ 和 dist-firefox/
# 或单独构建：
# pnpm run build:chrome
# pnpm run build:firefox
```

需要 Node 22.18+ 与 [pnpm](https://pnpm.io/installation)（见 `.nvmrc`）；smoke test 直接 import TypeScript，依赖 Node 的类型剥离。

加载已解压的扩展程序，Chrome 选 `dist-chrome/`，Firefox 用 `about:debugging#/runtime/this-firefox` 选 `dist-firefox/manifest.json`。

### 配置

在侧边栏 **Settings** 中配置服务商：

| 服务商 | 内置模型 | base URL |
| --- | --- | --- |
| OpenAI | `gpt-4o-mini` 等 | 可自定义 |
| Anthropic | `claude-sonnet-4-5-20250929` 等 | 可自定义 |

填入 API key，按需修改 base URL 或 Model ID，Save 保存。可以通过修改 base URL 接入 OpenAI Chat Completions 或 Anthropic Messages 兼容端点（DeepSeek、Moonshot、本地 vLLM 等）。截图功能要求所选模型和端点支持视觉输入。API key 保存在 `chrome.storage.local`，除了请求 LLM API 不会发到其他地方。

**选择模型**：聊天输入框上方的 **Model** 选择器列出已启用的模型，按会话记忆。在 **Settings → Models** 中每个模型都有启用/禁用开关——通过服务商的 "Fetch models" 批量拉取的模型默认禁用，手动启用后才会出现在选择器里。子代理模型（Settings → Sub-agent）可留空跟随当前会话的模型。

**Context management**：当对话接近模型的上下文窗口时，自动把最旧的轮次摘要化、保留最近的对话原文，避免长会话超出限制。在 **Settings → Context management** 中配置：

- **Context window (tokens)** —— 所用模型的上下文窗口大小，留空则使用保守默认值
- **Trigger at (% of context window)** —— 触发压缩的比例，默认 70%
- **Keep recent turns verbatim** —— 压缩时保留的最近完整轮次，默认 4

**Skills**：在 **Settings → Skills** 中管理技能。扩展默认不内置任何技能。**Import skill folder…** 从本地选择包含 `SKILL.md` 的文件夹导入（AgentSkills 格式，frontmatter 需含 `name` 与 `description`）。

技能就是一段可复用的提示词：导入时只读取 `SKILL.md`，文件夹里的其他文件会被忽略，任何内容都不会被执行。用户技能可单独启用 / 禁用或删除；已启用的技能还可以在输入框为单条消息临时附加，只对该轮生效。如需修改技能，模型可通过 `sandbox_exec` 的 `sandbox.write` 直接读写 OPFS（如 `sandbox.write("skills/<name>/SKILL.md", content)`）。第三方技能视为未信任文本，导入前请先审阅。

**Custom tools**：在 **Settings → Custom tools** 中管理。一个工具就是单个 `.js` 文件，默认导出 `{ name, description, parameters, execute(sandbox, input) }`；元数据由 acorn 解析源码得到，从不执行。内置 `bing_search` 与 `set_file_input`。运行 `pnpm create culiq` 可生成带类型的项目脚手架，它会安装 `@culiq/sandbox`，让编辑器补全所有 `sandbox.*` 方法及其参数。

**MCP servers**：在 **Settings → MCP servers** 中管理。按「名称 + URL + 传输层（Streamable HTTP 或旧式 SSE）」添加服务器并启用，其工具即会以 `server-tool` 形式提供给 Agent；**Test** 可验证连通性并显示暴露的工具数量。每轮对话开始时为已启用的服务器建立全新连接、结束时关闭。MCP 服务器是可能有外部副作用的第三方代码，请只启用你信任的服务器。

### License

MIT
