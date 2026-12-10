# MoDex AI 对话面板 v1.1 · 实现契约

> 版本：**v1.1** —— 在 v1 契约上新增 §3.10 生成参数（上下文窗口 / 最大输出 token / 思考等级），
> 已随 v1.0.0 基线交付；数值口径以 `src/main/ai/ai-options.js` 为准。
>
> 本文件是 **实现阶段唯一接口依据**（用户已确认按 `docs/AI-PANEL-PROPOSAL.md` 的建议实施）。
> 约定：主进程/安全/协议由 Lead 实现；渲染层 UI 由 `renderer-dev` 实现；QA 独立验收。
> 写作用域：Lead → `src/main/**`、`src/preload/preload.js`、`scripts/smoke.mjs`、`tests/**`、docs；
> `renderer-dev` → `src/renderer/**`；双方都不要动对方目录。

## 1. v1 决策（已确认）

1. API Key：设置弹窗粘贴，`safeStorage` 加密存本机；不读环境变量（v1）。
2. 模型：`deepseek-flash`（默认）/ `deepseek-v4-pro`，注册表驱动。
3. 文档上下文：**默认关**；面板里有可见开关；3 个快捷提问中「总结当前文档 / 生成文档大纲」自动附带当前文档，「润色选中内容」自动附带选区。
4. 入口：工具栏右侧 AI 图标（`data-ai-toggle`，**不算 data-action**）、`Ctrl+Shift+A`、视图菜单「AI 写作助手」。
5. 插入到文档：v1 只做复制；「插入到光标」按钮暂不出现（留 v1.1）。
6. 历史：最近 200 个本地会话；不做导出。
7. 形态：A 全高右栏（窗口 ≥ 1180px）；< 1180px 自动覆盖预览区的抽屉；收起为 40px 侧条（rail）。

## 2. Settings 新增字段（state-store.js）

```js
aiPanelMode: 'closed' | 'open' | 'rail'   // 默认 'closed'
aiPanelWidth: number                       // 默认 360，clamp 320..560
aiModel: 'deepseek-flash' | 'deepseek-v4-pro'  // 默认 'deepseek-flash'
aiIncludeContext: boolean                  // 默认 false（文档上下文开关）
// v1.1 生成参数（数值口径见 §3.10）
aiContextWindow: 'auto' | '32k' | '64k' | '128k' | '256k' | '512k' | '1m'  // 输入预算，默认 '128k'
aiMaxOutputTokens: number                  // 1024..393216，默认 8192（官方上限 384K）
aiReasoningEffort: 'none' | 'low' | 'high' | 'max'  // 默认 'high'（官方默认；none 关闭思考）
```

- 清洗规则：非法值回落默认；`aiPanelWidth`、`aiMaxOutputTokens` clamp；枚举字段（含 `aiContextWindow` / `aiReasoningEffort`）不在白名单时回落默认。
- `state-store.js` 导出 `AI_MODELS` 常量（与 provider 注册表一致，供测试与渲染层默认值参考）。
- 渲染层 `DEFAULT_SETTINGS` 同步上述 AI 字段（v1 的 4 个 + v1.1 的 3 个，共 7 个）。

## 3. 主进程 AI 层

### 3.1 文件

```
src/main/ai/sse.js              # SSE 解析（纯函数，可单测）
src/main/ai/responses-client.js # 构造 Responses 请求 / 归一化事件 / 归一化错误（纯函数 + fetch 执行）
src/main/ai/provider-registry.js# DeepSeek 注册表（models/capabilities/prompt）
src/main/ai/credentials.js      # safeStorage 加解密（可注入 crypto 便于单测）
src/main/ai/ai-store.js         # 会话持久化（原子写、上限）
src/main/ai/ai-service.js       # IPC 注册、请求生命周期、事件推送、取消
```

### 3.2 Provider 注册表

```js
PROVIDER = {
  id: 'deepseek',
  name: 'DeepSeek',
  protocol: 'responses',
  baseUrl: 'https://api.deepseek.com',   // cli --ai-base-url 或 env MODEX_AI_BASE_URL 可覆盖（仅测试/开发）
  auth: 'bearer',
  models: [
    { id: 'deepseek-flash',  label: 'DeepSeek Flash',  description: '快速、通用', capabilities: ['reasoning','vision'],
      contextWindowTokens: 1048576, maxOutputTokens: 393216 },   // 官方 1M / 384K
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: '更强推理，支持工具/联网（后续开放）', capabilities: ['reasoning','tools','web_search'],
      contextWindowTokens: 1048576, maxOutputTokens: 393216 },
  ],
  defaultModel: 'deepseek-flash',
}
SYSTEM_INSTRUCTIONS = '你是 MoDex 的写作助手，帮助用户撰写、润色、总结与结构化 Markdown 文档；回答简洁、直接、可操作；输出 Markdown。'
CONTEXT_LIMIT = 20000   // v1 遗留：buildInstructions 直接调用时的默认文档字符上限；
                        // v1.1 起实际文档上限由 context-budget 按上下文窗口计算（见 §3.10）
```

### 3.3 Responses API 请求

```
POST {baseUrl}/responses
Authorization: Bearer <key>
Content-Type: application/json

{
  model,
  instructions: SYSTEM_INSTRUCTIONS (+ 文档上下文块),
  input: messages.map(({ role, content }) => ({ role, content })),   // 按上下文预算裁剪后的历史，stateless
  stream: true,
  max_output_tokens: <settings.aiMaxOutputTokens 经窗口/官方上限 clamp>,
  reasoning: { effort: <settings.aiReasoningEffort> }                 // v1.1：思考等级
}
```

- 文档上下文追加在 instructions 末尾（v1.1 起字符上限由上下文预算计算，不再固定 20000）：

```
<当前文档 name="示例.md">
...受上下文预算约束...
</当前文档>
```

- v1.1 起发送 `reasoning`（`none/low/high/max`）；v1 曾丢弃该字段，本版已按官方 Responses API 支持范围启用，思考内容仍通过 `response.reasoning_text.delta` 展示。

### 3.4 SSE 解析与事件归一化

- 解析 `text/event-stream`：按行处理 `event: <type>`、`data: <json>`，空行派发；`data:` 多行用 `\n` 拼接；`:` 注释忽略；兼容 `\r\n`；流结束 flush；坏 JSON 忽略该事件并继续。
- 归一化事件（主 → 渲染）：

| 上游事件 | 归一化 type | 字段 |
| --- | --- | --- |
| `response.output_text.delta` | `text_delta` | `delta` |
| `response.reasoning_text.delta` | `reasoning_delta` | `delta` |
| `response.completed` | `completed` | `usage:{input,output,total}`、`durationMs` |
| `response.incomplete` | `incomplete` | `usage`、`reason`（`incomplete_details.reason`） |
| `response.failed` | `failed` | `error:{code,message,retryable,status}` |
| `response.created` / 其它 | 忽略（首个事件只用于标记 started） |

- 另发送：`started`（请求真正开始，携带预算 meta）、`cancelled`（用户取消）、`failed`（HTTP/网络/超时）。
- 事件 payload 统一：`{ requestId, type, ... }`；`usage` 缺失时按 0 处理。

### 3.5 错误归一化（code / message / retryable）

| 场景 | code | message（UI 直接展示） | retryable |
| --- | --- | --- | --- |
| 未配置 Key | `NO_KEY` | 请先在 AI 设置中配置 API Key | false |
| HTTP 400/422 | `INVALID_REQUEST` | 请求参数有误，请重试或更换模型 | false |
| HTTP 401 | `AUTH` | API Key 无效，请在 AI 设置中更新 | false |
| HTTP 402 | `BALANCE` | 账户余额不足，请前往 DeepSeek 充值 | false |
| HTTP 429 | `RATE_LIMIT` | 请求过于频繁，请稍后重试 | true |
| HTTP 500/503 | `SERVER` | 服务暂时不可用，请稍后重试 | true |
| 网络失败 | `NETWORK` | 网络连接失败，请检查网络或代理 | true |
| 超时（首字节 30s / 静默 60s） | `TIMEOUT` | 请求超时，请重试 | true |
| 已有一个生成中 | `BUSY` | 正在生成上一条回答，请先停止 | false |
| 其他 | `UNKNOWN` | 请求失败，请重试 | true |

### 3.6 会话存储（ai-store.js）

- 位置：`app.getPath('userData')/ai/sessions.json`，原子写（写临时文件 + rename）。
- schema：

```json
{
  "version": 1,
  "sessions": [{
    "id": "s_<uuid>",
    "title": "总结示例文档",
    "model": "deepseek-flash",
    "createdAt": 1761470000000,
    "updatedAt": 1761470060000,
    "messages": [{
      "id": "m_<uuid>", "role": "user|assistant", "content": "…",
      "reasoning": "…", "status": "done|error|cancelled",
      "usage": { "input": 1200, "output": 356, "total": 1556 },
      "error": { "code": "RATE_LIMIT", "message": "…" },
      "createdAt": 1761470000000
    }]
  }]
}
```

- 限制：最多 200 个会话（按 `updatedAt` 淘汰最旧）；单会话最多 200 条消息；单条内容最多 200000 字符（截断）；`id` 必须匹配 `^[A-Za-z0-9_-]{1,64}$`，title ≤ 120 字符。
- 排序：`list()` 返回摘要（id/title/model/messageCount/updatedAt），按 updatedAt 倒序。

### 3.7 API Key 存储（credentials.js）

- 文件：`userData/ai/api-key.bin`，内容 `{"version":1,"ciphertext":"<base64>"}`；`safeStorage.encryptString/decryptString`。
- `setKey(raw)`：trim、长度 8–512，写文件，返回 `{hasKey:true, maskedKey}`；`getKey()` 仅主进程内部使用；`clear()` 删除文件。
- `maskedKey`：`••••••••` + 明文 Key 后 4 位（如 `••••••••abcd`）；解密失败按未配置处理并清除。
- `hasKey()` 不返回明文；日志绝不打印 Key。

### 3.8 IPC 契约（主进程实现，preload 透传）

渲染 → 主（`ipcMain.handle`，全部走 `isTrustedSender` 校验）：

| channel | 入参 | 返回 |
| --- | --- | --- |
| `ai:bootstrap` | — | `{ ok, provider:{id,name}, models:[{id,label,description,capabilities,contextWindowTokens,maxOutputTokens}], defaultModel, settings:{model,panelMode,panelWidth,includeContext,contextWindow,maxOutputTokens,reasoningEffort}, hasKey, maskedKey }` |
| `ai:send` | `{ requestId, model, messages:[{role,content}] }` | `{ ok:true }` 或 `{ ok:false, error }`；开始后事件流推送 |
| `ai:cancel` | `{ requestId }` | `{ ok:true, cancelled:boolean }` |
| `ai:set-key` | `{ key }` | `{ ok:true, hasKey:true, maskedKey }` 或 `{ ok:false, error }` |
| `ai:clear-key` | — | `{ ok:true, hasKey:false }` |
| `ai:test-connection` | — | `{ ok:true, latencyMs }` 或 `{ ok:false, error }`（GET `{baseUrl}/models`，5s 超时） |
| `ai:sessions:list` | — | `{ ok:true, sessions:[{id,title,model,messageCount,updatedAt}] }` |
| `ai:sessions:get` | `{ id }` | `{ ok:true, session }` 或 `{ ok:false, error }` |
| `ai:sessions:save` | `{ session }` | `{ ok:true }` |
| `ai:sessions:delete` | `{ id }` | `{ ok:true }` |

主 → 渲染（`webContents.send('ai:event', payload)`）：

```ts
{ requestId, type:'started', meta?: { contextChars, truncated, droppedMessages, messageTruncated, windowTokens, maxOutputTokens, reasoningEffort, estimatedInputTokens } }
{ requestId, type:'text_delta', delta:string }
{ requestId, type:'reasoning_delta', delta:string }
{ requestId, type:'completed', usage:{input,output,total}, durationMs:number }
{ requestId, type:'incomplete', usage, reason:string }
{ requestId, type:'cancelled' }
{ requestId, type:'failed', error:{code,message,retryable,status?} }
```

- `ai:send` 校验：`requestId` 字符串、`model` 在注册表内、`messages` 数组 1–200 条且每条 role ∈ user/assistant/system?（v1 只接受 user/assistant，system 由主进程加）、content 字符串、总字符 ≤ 400000；无 Key 直接返回 `NO_KEY`。
- 并发：同一时刻只允许 1 个活跃请求，其余返回 `BUSY`。
- 窗口关闭 / 应用退出：取消活跃请求，丢弃事件。
- 超时与取消使用 `AbortController`；取消 → `cancelled` 事件，不视为错误。
- CLI：新增 `--ai-base-url=<url>`（测试/开发覆盖，默认官方地址）；支持 `MODEX_AI_BASE_URL` 环境变量（优先级低于 CLI）。`scripts/smoke.mjs` 用它指向本地 mock server。

### 3.9 preload 增量

```js
ai: {
  bootstrap: () => invoke('ai:bootstrap'),
  send: (payload) => invoke('ai:send', payload),
  cancel: (requestId) => invoke('ai:cancel', { requestId }),
  setKey: (key) => invoke('ai:set-key', { key }),
  clearKey: () => invoke('ai:clear-key'),
  testConnection: () => invoke('ai:test-connection'),
  listSessions: () => invoke('ai:sessions:list'),
  getSession: (id) => invoke('ai:sessions:get', { id }),
  saveSession: (session) => invoke('ai:sessions:save', { session }),
  deleteSession: (id) => invoke('ai:sessions:delete', { id }),
  onEvent: (cb) => subscribe('ai:event', cb),
}
```

### 3.10 生成参数配置（v1.1）

#### 官方数值（DeepSeek API Docs，2026-11）

| 项 | deepseek-flash | deepseek-v4-pro | 说明 |
| --- | --- | --- | --- |
| 上下文长度 | 1M（1048576） | 1M（1048576） | 输入与输出共享 |
| 输出长度 | 最大 384K（393216） | 最大 384K | 含思考内容 token |
| 思考模式 | 支持，默认开启 | 支持，默认开启 | `reasoning.effort` 默认 `high` |
| effort 取值 | `none` / `low` / `high` / `max` | 同上 | `none` 表示关闭思考；官方映射 medium→high、xhigh→high、max/ultra→max |
| token 估算 | 中文 ≈0.6 token/字，英文等 ≈0.3 token/字符 | 同上 | 官方「Token 用量计算」页口径 |
| 计费 | 输出 4–8 元/百万 token | 输出 13.5–27 元/百万 token | 空闲/高峰不同价，不参与本实现 |

#### 设置项与 UI 预设

| 设置 | UI 预设 | 默认 | 语义 |
| --- | --- | --- | --- |
| `aiContextWindow` | 自动（1M）/ 32K / 64K / 128K / 256K / 512K / 1M | **128K** | 输入预算（历史 + 文档）；`auto` = 模型上限 |
| `aiMaxOutputTokens` | 4K / 8K / 16K / 32K / 64K / 128K / 384K（上限） | **8K** | 单次输出上限（含思考） |
| `aiReasoningEffort` | 关闭（none）/ 低（low）/ 高（high，默认）/ 最高（max） | **high** | 思考等级 |

#### 预算换算（`src/main/ai/context-budget.js`，纯函数）

```
window    = max(10944, min(预设 ?, 模型上限))                // auto → 模型上限；10944 = 1K+4K+1K floor
maxOutput = clamp(设置, 1024, min(模型上限, window - 4096 - 1024))
available = max(1024, window - maxOutput - 4096)             // 4096 = 估算误差预留
content   = max(0, available - estimate(SYSTEM_INSTRUCTIONS) - 128)   // 128 = 文档包裹/文件名预留
docChars  = content>0 ? min(文档长度, floor(content * 50% / 0.6)) : 0
history   = 从最旧开始丢弃消息，直到 estimate ≤ max(0, content - docTokens)；至少保留最后一条
```

- 估算比例：中文 0.6 token/字、其它 0.3 token/字符（官方口径，取值偏保守，可覆盖混合文本）。
- 不变量：任意「窗口 × 输出档位」组合下 `estimatedInputTokens + maxOutputTokens + SAFETY_TOKENS ≤ windowTokens`（`tests/ai-context-budget.test.mjs` 全组合断言），因此请求不会超出所选窗口。
- 既有硬上限仍生效：单次 `context` 内容 ≤50 万字符（`ai-service.js` 归一化上限）、`messages` 总字符 ≤40 万（§3.8），因此 1M 窗口下的实际文档字符上限为 50 万（不会达到公式算出的约 86.35 万）。
- 若仅剩最后一条消息仍超预算，则按字符预算截断其内容并预留 4 token 角色开销（`meta.messageTruncated = true`）。
- 设置由主进程在 `ai:send` 时读取；渲染层不传这些字段（防伪造，重启后沿用设置）。
- 未传参数时（如旧调用/单测）按 `auto` / 8192 / `high` 兜底；非法窗口值回落默认 `128k`（避免手改配置静默放大预算）。
- 请求 meta 记录 `windowTokens / maxOutputTokens / reasoningEffort / droppedMessages / messageTruncated / estimatedInputTokens`；`ai:event` 的 `started` 事件携带同一份 meta，渲染层据此提示裁剪，主进程也用它排查 400 与费用问题。

#### 单测

`tests/ai-context-budget.test.mjs`（token 估算、窗口/输出限额、effort 回落、消息裁剪、planInput）与 `tests/ai-responses.test.mjs`（请求体字段、预算截断）、`tests/ai-service.test.mjs`（bootstrap 下发、send 读取设置）。

### 3.11 AI 指令与回答写回文档（v1.2）

#### 目标

v1 的 AI 回答只能「复制」，与编辑器之间是单向数据流。v1.2 补上闭环：

1. **回答写回文档**：每条回答带「插入到光标 / 追加到文末」按钮；选区类指令的回答额外带「替换选区」。写入走 `editor.replaceRange()`（`execCommand('insertText')`），**Ctrl+Z 可撤销**。
2. **AI 指令**：一段预设提示词 + 作用域 + 回答去向。内置 10 条，用户可自定义（最多 40 条），出现在三处：欢迎区快捷卡片、输入框「/」菜单、编辑器右键菜单「AI · …」。
3. **自定义指令持久化**：`settings.aiCustomCommands`（主进程清洗落盘），支持导入 / 导出 JSON。

#### 指令结构（渲染层 `src/renderer/js/ai-commands.js` 与主进程 `src/main/ai/ai-commands.js` 共享口径，`tests/ai-commands-contract.test.mjs` 守护）

```ts
interface AiCommand {
  id: string        // /^[A-Za-z0-9_-]{1,40}$/；内置以 "builtin:" 开头，自定义禁止该前缀
  label: string     // 1–24 字符
  prompt: string    // 1–2000 字符
  scope: 'selection' | 'document' | 'none'      // 发送时附带什么
  apply: 'insert' | 'replace' | 'append' | 'none' // 回答默认去向（决定哪个按钮高亮 / 是否出现「替换选区」）
  builtin?: boolean // 仅渲染层内存态标记；设置与导入导出不含该字段
}
```

- 内置指令（`BUILTIN_COMMANDS`，顺序即卡片顺序）：润色选中内容（replace）、续写（document→insert）、扩写选中内容（replace）、缩写选中内容（replace）、译成英文（replace）、译成中文（replace）、修正错别字（document→none）、整理为表格（selection→insert）、总结当前文档（document→none）、生成文档大纲（document→none）。
- `apply ≠ none` 的指令在发送时自动在 prompt 末尾追加「只输出改写后的正文，不要解释、不要加标题或代码围栏」（`OUTPUT_ONLY_SUFFIX`，内置指令已内置该句，不重复追加）。
- 清洗（`sanitizeCustomCommands`，两端行为一致）：非数组 → `[]`；逐条 `sanitizeCommand`，非法 id / 空 label / 空 prompt 整条丢弃；非法 scope/apply 回落 `none`；按 id 去重保留第一条；剔除 `builtin:` 前缀；上限 40；只保留 `{id,label,prompt,scope,apply}` 五个字段。
- 导入（`parseCommandsImport`）接受 `{ version: 1, commands: [...] }` 或裸数组；`mergeImported` 同 id 覆盖、新 id 追加、现有顺序在前。导出（`serializeCommands`）只含自定义指令。
- 可用性（`commandAvailability`）：`scope=selection` 需要选区，`scope=document` 需要文档；渲染层再叠加「AI 可用 / 已配置 Key」。不可用时卡片 / 菜单项禁用并在 title 显示原因。

#### Settings 新增字段

```js
aiCustomCommands: AiCommand[]   // 默认 []；主进程 state-store 用 ai/ai-commands.js 清洗
```

#### 发送流程（渲染层）

- 卡片 / 「/」菜单 / 右键菜单 → `aiPanel.runCommand(id)` → `sendMessage(buildCommandPrompt(command), { commandId, applyMode, forceContext: scope==='document', selectionOnly: scope==='selection', selectionTarget })`。
- 上下文：`scope=document` 强制附带当前文档（`<当前文档 name="示例.md">`）；`scope=selection` **只附带选区**，标签为 `选中内容 · 示例.md`（无文档名时仅 `选中内容`），避免模型把片段当成整篇；`scope=none` 不附带（除非用户已打开「当前文档」开关）。
- **选区经「引用 chip」显式附带（Codex 式，不再隐式附带实时选区）**：选中文字后面板 open 时，选区右下方出现浮动按钮 **「添加到对话」**（`#ai-selection-action`，`mousedown` 不抢焦点以保住选区；编辑器 / 预览区滚动时临时隐藏）；点击（或编辑器右键菜单「添加到 AI 对话」）后，选区快照进入输入框上方的 chip（`.ai-quote-chip[data-quote-chip]`：标签「选中内容 · 文件名」+ 预览 + 字数 + `×` 移除），输入框 placeholder 变为「就引用的内容提问…」，上下文 chip 显示「已引用 N 字 · 随下一条消息发送」。
  - 发送时 chip 内容作为 `context`（`kind=selection`）随消息发送并**随即消耗**；用户消息角标「已附选中内容」；失败重试用 `lastFailedRequest.context` 复原，不再依赖 chip。
  - `buildSendContext` 优先级：① chip → 选区；② 指令 `selectionOnly` 且无 chip → 实时选区兜底；③ 「当前文档」开关 / 指令 `forceContext` → 整篇。**没有 chip 且开关关闭时，提问不带任何上下文**。
  - 选区类指令（润色 / 扩写等）执行时先把选区放进 chip 再发送，用户能看到本次附带了什么。
  - 「替换选区」的目标来自 chip 的位置快照（编辑器来源）；预览区来源只有文本，不提供替换。新对话清空 chip。
- 选区来源：编辑 / 分栏模式取 textarea 选区（带 `selectionStart/End`）；**预览模式** textarea 隐藏，改取 `window.getSelection()` 中落在 `#preview-pane` 内的文本（`selectionFrom='preview'`，只有文本、无偏移）。预览区 `mouseup` / `keyup` 触发面板刷新。浮动按钮位置：编辑器用镜像 div 测量 textarea 选区尾部矩形，预览区用 `Range.getClientRects()`。
- `selectionTarget = { start, end, text, path, fileName }` 是发送时的选区快照，挂在 assistant 消息与 request 上（**不落盘**：`session-snapshot.js` 的字段白名单不含它，恢复历史后没有「替换选区」按钮）。
- 回答完成后操作行（`buildMessageActions`）：复制（有正文）；替换选区（有 `selectionTarget` 且 apply ∈ {replace, none}）；插入到光标（通用）；追加到文末（apply ∈ {append, none}）。apply 对应的按钮加 `ai-msg-action-primary`。
- 点击 → `applyAnswerToDocument(article, mode)` → `stripAnswerChatter(message.content)` → `deps.applyAiResult(mode, text, target)`。

#### 写回（app.js `applyAiResult`）

```ts
applyAiResult(mode: 'insert'|'append'|'replace', text: string, target?: { start, end, text, path })
  => { ok: true } | { ok: false, reason: string }
```

- 无文档 → 拒绝；空正文 → 拒绝。
- `replace`：校验 start/end 在当前文本范围内；`target.path` 与当前文档路径不同（已切换文档）→ 拒绝；`current.slice(start, end) !== target.text`（原文被改）→ 拒绝；通过后 `editor.replaceRange(start, end, text)`。
- `insert`：取编辑器当前选区（有选区则替换选区，否则在光标处插入）。
- `append`：`editor.appendToEnd(text)`（原文非空且未以换行结尾时补 `\n\n`）。
- 预览模式下先切回分栏再写入，让用户看到写入位置。
- 全部走 `execCommand('insertText')` 保留原生撤销栈；失败回退 `setRangeText` + 派发 `input`（走正常的 dirty / 自动保存链路）。

#### `stripAnswerChatter`（写回前剥离包装）

1. `stripAnswerWrapper`：剥掉整体 ``` 围栏（`^```lang\n…\n```$`）与首尾空白，CRLF → LF；正文内部的围栏不动。
2. 首行若 ≤40 字、以冒号结尾、以「好的 / 以下是 / 这是 / 下面是 / Sure / Here is / Below」等开头且不是标题 / 列表 → 去掉；末行若 ≤60 字、以「希望 / 如果需要 / 如需 / 以上 / Note / Hope」开头且不是标题 → 去掉。保守策略：单行内容不动。

#### 渲染层 DOM（e2e 依赖）

```
#ai-command-list              欢迎区快捷卡片容器（替代原来写死的三张卡）
  button.ai-quick[data-ai-command="<id>"]  卡片；内置 summary/outline/polish 额外带旧版 data-quick-prompt 别名
  .ai-quick-title / .ai-quick-sub（polish 的副标题带 data-quick-polish-sub）
#ai-commands-open             输入框工具条「AI 指令」按钮 → 打开管理弹窗
#ai-command-menu.ai-popover   输入框「/」菜单；li.ai-cmd-row[data-ai-command] > button.ai-pop-row；li.ai-cmd-group 分组标题；末项「管理指令…」
#ai-commands                  指令管理弹窗（.ai-modal-backdrop）
  #ai-commands-body           自定义指令列表：.ai-cmd-item[data-ai-custom-command]（编辑 [data-cmd-edit] / 删除 [data-cmd-delete]）
  #ai-cmd-id（hidden）/ #ai-cmd-label / #ai-cmd-prompt / #ai-cmd-scope / #ai-cmd-apply
  #ai-cmd-save / #ai-cmd-import / #ai-cmd-import-file / #ai-cmd-import-paste / #ai-cmd-export / #ai-commands-close / #ai-commands-status
回答操作行：.ai-msg-actions 内 button[data-apply-ai="replace|insert|append"]
编辑器右键菜单（#context-menu）：原生「剪切 / 复制 / 粘贴 / 全选 / 查找」+「AI · <label>」（data-icon ai，不可用项 disabled）+「AI · 打开面板」
```

- 「/」菜单：输入框内容匹配 `^\/([^\n]*)$` 时打开，按 label 关键字过滤；↑↓ 选择、Enter 执行、Esc 关闭；失焦 120ms 后关闭；位置按输入框实际 rect 贴在上方。
- 编辑器右键菜单替换 textarea 默认菜单（与侧栏 / 应用菜单一致的自绘菜单），原生编辑命令走 `runMenuCommand`。

#### e2e 断言（`src/main/e2e.js` 9.6b，mock 服务新增 `isCommand` 剧本）

卡片数量与别名 / 自定义指令持久化清洗 / 「/」菜单过滤 / 选区指令只附带选中内容（`contextName` 以「选中内容」开头且 `contextChars` 等于选区长度）/ 替换选区写回并剥离围栏与客套 / Ctrl+Z 可撤销 / 插入到光标 / 编辑器右键菜单列出指令与禁用态 / 指令管理弹窗添加并同步 / 清理恢复。mock 对含「只输出改写后的正文」的请求返回带 ``` 围栏与客套首尾的固定正文，用于验证剥离；`/__last-request` 额外记录 `isCommand / contextName / contextChars`。

#### 单测

`tests/ai-commands.test.mjs`（内置指令完整性、清洗、合并、可用性、导入导出、剥离）、`tests/ai-commands-contract.test.mjs`（两端常量与清洗行为一致）、`tests/state-store.test.mjs`（`aiCustomCommands` 默认 / 清洗 / 上限）。

### 3.12 Diff 预览与可编辑应用（v1.3）

#### 目标

§3.11 的写回单位是一个连续选区，「全文修正错别字」「润色全文」这类多处、非连续的修改无法落地；用户点「替换选区」前也看不到会改掉什么。本节引入行级 diff 预览：回答与原文逐块对比，用户勾选、可编辑后一次写入。

#### 模块

```
src/renderer/js/diff.js       行级 diff（纯函数）：diffLines(original, modified) → { hunks, stats } | null
src/renderer/js/ai-apply.js   写回收口：applyAnswer（直接写回）/ openDiffReview（预览弹窗）/ applyHunks / looksTruncated
```

`ai-panel.js` 的回答操作行只负责分发；`app.js` 的 `applyAiResult` 新增 `mode: 'document'`（整篇替换，仍走 `editor.replaceRange` → 单次撤销步）。

#### diff 契约

```ts
diffLines(original: string, modified: string, { maxLines?: number }) => {
  hunks: Array<{
    oldStart, oldEnd: number     // 原文行区间 [start, end)，只覆盖变更行，不含上下文
    added, removed: number
    newLines: number             // = added
    newText: string              // 只含新增行；纯删除为 ''
    lines: Array<{ type: 'context'|'remove'|'add', text, oldNo?, newNo? }>   // 含前后各 3 行上下文，仅显示用
  }>,
  stats: { added, removed, unchanged }
} | null                          // 任一侧超过 maxLines（默认 5000）返回 null，调用方退化为整段替换
```

- **不变量**：对原文应用全部 hunk（`applyHunks`）必须得到修改后全文（`tests/diff.test.mjs` 的往返用例）。
- 相邻变更之间只要有 1 行相同内容就拆成两个 hunk，便于逐处勾选。
- 行按 `\n` 切分，`\r` 保留在行内（CRLF 文件不会整篇标成改动）；空串视为 1 个空行。
- 算法：剥公共前后缀 → 中间段 LCS DP（≤ 1500 行）→ 超过则整段替换为一个 hunk。

#### 指令新增去向 `apply: 'document'`

- `COMMAND_APPLIES = ['insert','replace','append','document','none']`（主进程契约同步，契约测试覆盖）。
- `document` 的 prompt 自动追加 `FULL_DOCUMENT_SUFFIX`（输出完整文档、禁止省略、禁止围栏）；`buildCommandPrompt` 按去向选择尾注。
- 内置指令：`fix-typo`（修正错别字）改为 `document`；新增 `builtin:polish-all`（润色全文，`document`）。
- 指令管理弹窗的「回答去向」多一项「预览更改后应用（回答为完整新文）」。

#### 回答操作行

```
[复制] [替换选区] [插入到光标] [追加到文末] [预览更改…] [重新生成]
```

- **预览更改**：对所有可写回的回答显示；`applyMode=document` 时作为主按钮（高亮 + 省略号）。
  - 原文来源：消息带选区快照 → 选区文本（`mode=replace`）；`applyMode=document` 或无选区快照 → 当前文档全文（`mode=document`，`target.path` 记录文档路径，切换文档后拒绝应用）。
  - 全文模式只剥整体 ``` 围栏、**不 trim**（首尾空行属于文档内容）；选区模式仍用 `stripAnswerChatter` 剥围栏与客套。
- **重新生成**：对 `done / incomplete / cancelled` 的回答显示。移除该回答及其后全部消息，用该回答当初的 `requestMessages` / `requestContext` 以 `appendUser=false` 重发；历史会话恢复的回答没有这些字段，点击时提示无法重新生成。

#### 预览弹窗（`.ai-diff-modal`，`[data-ai-diff]`）

- Unified 视图：每个 hunk 一个 `.ai-diff-hunk[data-diff-hunk]`，头部复选框 + 「第 N 处」+ `+a −b`；行按 `context / remove（红底删除线）/ add（绿底）` 显示。
- 默认勾选：`newLines ≤ 40`；更大的 hunk 默认不勾选并在标题注明「较大，默认未勾选」。
- **编辑此块**：该 hunk 的新文本放进 textarea，保存后 `newText` 被替换（不再 diff），标题出现「已编辑」。
- 底部实时显示「已选 k / n 处（+a −b 行）」；未选时「应用」禁用。
- **截断告警**：`looksTruncated(original, modified)`（新文 < 原文一半且含 `……` / 「其余不变」等）时顶部红色提示。
- 应用：`applyHunks(original, 选中的 hunks)` → `applyAiResult(mode, finalText, target)`；成功后 toast「已应用 N 处修改」并带**「撤销」按钮**（toast action，6s），Ctrl+Z 同样一次回退。
- 关闭：Esc / 遮罩 / 取消均不写回。

#### Toast action

`createToastSystem.show(message, type, { action: { label, onClick } })`：action 渲染为 `.toast-action` 按钮，点击执行并关闭；有 action 时默认停留 6s。`editor.undo()` 暴露给 ai-apply 作为撤销实现。

#### e2e（`src/main/e2e.js` 9.6c / 9.6d，mock 新增「完整文档」剧本）

全文类指令附带整篇文档 → 回答带预览 / 重新生成按钮 / 弹窗列出 3 处（默认全选）/ 取消一处后摘要更新 / 应用 2 处只写入 2 处 / Ctrl+Z 整体回退 / Esc 关闭不写回 / toast「撤销」按钮 / 重新生成复用同一上下文。

#### 单测

`tests/diff.test.mjs`（往返不变量、hunk 拆分、纯增删、上下文上限、超限、编辑后应用、截断检测）、`tests/ai-commands.test.mjs`（`document` 去向约束、`stripOuterFence`）。

## 4. 渲染层 UI 契约（renderer-dev 实现）

### 4.1 DOM 必须存在的 id / data 属性（e2e 依赖，不可改名）

```
#ai-toggle                 工具栏右侧 AI 图标按钮；data-ai-toggle（不能是 data-action）
#ai-panel                  <aside>：data-mode="open|rail"；隐藏用 hidden 属性
#ai-resizer                面板左缘 6px 拖拽条（rail 模式下隐藏）
#ai-header                 面板 header（40px）
#ai-title                  文本：AI 写作助手
#ai-model-button           模型 pill（当前模型 label）
#ai-model-menu              模型弹出层（ul，hidden）；li[data-model-id="deepseek-flash|deepseek-v4-pro"]，当前项 data-checked="true"
#ai-new-chat               新对话
#ai-history                历史按钮
#ai-history-popover        历史弹出层（hidden）；li[data-session-id]，含删除按钮 [data-session-delete]
#ai-settings-open          设置齿轮
#ai-collapse               收起为 rail
#ai-expand                  rail 模式下展开按钮（位于 rail 内）
#ai-rail                   rail 模式的 40px 容器（data-mode="rail" 时可见）
#ai-context-toggle         上下文开关按钮；data-checked="true|false"
#ai-context-label          上下文 chip 文本（如「当前文档 · 示例.md」/「未打开文档」）
#ai-messages               消息滚动容器
#ai-welcome                欢迎空态（无消息时显示）
  [data-quick-prompt="summary|outline|polish"]  3 个快捷提问按钮
#ai-session-list-mini       欢迎态「最近对话」列表（可选，无历史时隐藏）
#ai-composer               textarea
#ai-send                   发送按钮
#ai-stop                   停止按钮（生成中显示，否则 hidden）
#ai-hint                   输入提示（Enter 发送 · Shift+Enter 换行 / 生成中 · 可随时停止）
#ai-settings                设置弹窗容器（hidden）
  #ai-key-input             password 输入
  #ai-key-save              保存并验证
  #ai-key-clear             清除密钥（无 Key 时 hidden）
  #ai-model-select          <select>（deepseek-flash / deepseek-v4-pro）
  #ai-context-window        <select>：auto/32k/64k/128k/256k/512k/1m（上下文窗口，默认 128k）
  #ai-max-output            <select>：4096/8192/16384/32768/65536/131072/393216（最大输出 token）
  #ai-reasoning-effort      <select>：none/low/high/max（思考等级，默认 high）
  #ai-test-connection      测试连接
  #ai-connection-status    状态行文本（未测试/测试中/成功 xx ms/失败原因）
  #ai-settings-close       关闭
  #ai-settings-status      （可选）保存反馈

消息节点：article.ai-msg[data-role="user|assistant"][data-status="streaming|done|error|cancelled"]
  内部：.ai-msg-body（Markdown 渲染容器，assistant 用 renderMarkdown；user 用纯文本）
        .ai-msg-usage（11px，完成/失败后显示：tokens、耗时或错误）
        [data-reasoning]（可选 details/summary，思考内容）
        button[data-copy]（复制整条回答）
        pre code 旁的复制按钮由渲染层注入
```

### 4.2 行为

- 打开/收起：`#ai-toggle` 在 closed ↔ open 间切换；open 时为 `#app` 增加 `data-ai-panel="open"`（CSS 布局用；`#ai-panel[hidden]` 控制可见）。rail 模式点击 `#ai-expand` → open。
- 布局：≥1180px 面板作为 `#main` 右侧同排（`#app` 右列 6px + width）；<1180px 面板 `position:absolute; top:40px; right:0; bottom:24px;` 覆盖预览区，宽 `min(400px, 100vw - 260px)`，此时隐藏 `#ai-resizer`，`#app` 设 `data-ai-overlay="true"`；无遮罩。
- 拖拽：`makeDragResizer` 复用（反向：拖动改变 `aiPanelWidth`），clamp 320–560，结束时 `api.saveSettings({ aiPanelWidth })`（防抖 300ms 即可）。
- 快捷键：`Ctrl+Shift+A` 切换 open/closed（在现有 `onGlobalKeydown` 加分支；不覆盖已有快捷键）。
- `Esc`（面板内）：优先关闭模型菜单/历史弹层 → 生成中则取消 → 否则收起面板（open → closed）。escape 不得影响编辑器原有行为。
- 模型菜单：显示两个模型 + 「AI 设置…」项；选择后更新 `api.saveSettings({ aiModel })` 与 session.model。
- 设置弹窗：打开时 `#ai-key-input` 置空、placeholder 显示 maskedKey；保存并验证 → `api.ai.setKey` → `api.ai.testConnection()` → 成功 toast「AI 已就绪」并关闭；失败保留弹窗显示 `#ai-connection-status`。清除密钥需二次确认（复用 `api.confirmDelete` 或自定义确认）。
- 上下文：`#ai-context-toggle` 读写 `settings.aiIncludeContext`；无打开文档时禁用并显示「未打开文档」；当前文档名与字数从渲染层文档状态取。有选中文字时 `#ai-context-meta` 显示「已选 N 字 · 发送时优先附带选中内容」（选区附带不需要打开开关）。
- 快捷提问：点击后自动组装消息并发送（summary/outline 强制附带当前文档；polish 用选区，无选区禁用）。发送时若 `aiIncludeContext` 为真或快捷提问强制，则把 `{fileName, content}` 合并到 `ai:send` 的 messages 最后一条前？**契约**：文档上下文由渲染层放在 `messages` 之外的新字段 `context`：

```ts
ai:send({ requestId, model, messages, context?: { fileName, content } })
```

主进程把 context 转为 instructions 里的 `<当前文档>` 块，并按上下文窗口预算截断（见 §3.10；v1 曾固定 20k 字符）。（`ai:send` 校验允许 `context` 可选。）
- 裁剪提示：`started` 事件携带 `meta`；当文档或历史被上下文预算裁剪时，面板 toast 提示「上下文预算：当前文档裁剪至 N 字；省略 M 条较早消息」，避免用户误以为全文已发送。
- 发送流程：无 Key → toast + 打开设置，不发送；发送后清空输入、禁用发送、显示 stop；收到 `started` 后创建 assistant 占位消息；`text_delta` 追加渲染（节流 30–60ms）、`reasoning_delta` 追加折叠区；`completed` 写 usage 行、恢复输入；`failed` 显示错误卡片（带重试按钮，重试用相同 messages）；`cancelled` 标记「已停止」。
- 会话：首次发送自动创建会话（title 取首条用户消息前 24 字）；每轮结束（completed/failed/cancelled）调用 `api.ai.saveSession(session)`；新对话先取消生成再清空；历史弹层恢复会话（把 messages 渲染出来）；删除会话调 `api.ai.deleteSession` 并刷新。
- 渲染安全：assistant 内容走 `renderMarkdown`（已禁原始 HTML）；user 内容用 `textContent`，绝不 innerHTML。
- 错误文案取自主进程 `error.message`；401/402 的卡片提供「打开 AI 设置」按钮。
- 主题：完全跟随 `data-theme`；AI 消息正文使用独立 `.ai-markdown` 样式（不复用 `.markdown-body`，避免受预览样式影响），基础排版与 Codex 预览近似（13px/1.7，标题/列表/引用/代码块）。
- 无障碍：按钮带 aria-label；面板 `role="complementary"`、消息区 `aria-live="polite"`；焦点进入面板时 `#ai-composer` 自动聚焦。

### 4.3 不新增的 UI

- 不改工具栏其它按钮/布局；不新增 data-action；不改现有菜单分组顺序（视图菜单新增一项「AI 写作助手」放在「预览样式」后、全屏前）。
- 不改 `#app` 现有 grid 子元素顺序与 id；AI 面板与 resizer 作为 `#main` 后的新网格项追加。

## 5. 测试契约

### 5.1 Mock 服务（scripts/smoke.mjs 启动，`http://127.0.0.1:<port>`）

启动参数：`--ai-base-url=http://127.0.0.1:<port>`（开发模式与打包模式都传）。

接口：

- `GET /models`：200 JSON `{ object:'list', data:[{id:'deepseek-flash'},{id:'deepseek-v4-pro'}] }`；无/错 Key → 401。
- `POST /responses`：需 `Authorization: Bearer <任意非空>`，否则 401 JSON `{error:{message:'Invalid API key',type:'authentication_error'}}`。
  - 读取 JSON body；取最后一条 user message 内容判断剧本：
    - 含 `触发限流` → HTTP 429 JSON `{error:{message:'Rate limit reached'}}`
    - 含 `触发错误` → HTTP 500 JSON `{error:{message:'Internal error'}}`
    - 含 `慢速` → SSE，每 200ms 一个 delta，共 100 个（足够点停止）
    - 默认 → SSE：`response.created` → 8–12 个 `response.output_text.delta`（文本含「Mock AI 回答」与代码块示例；若 body.instructions 含 `<当前文档`，文本末尾加「已参考当前文档」；并把请求 model 回显一行）→ `response.completed`（usage 输入/输出 + total）
  - 响应头 `content-type: text/event-stream; charset=utf-8`，`cache-control: no-cache`；每个事件按 `event: <type>\ndata: <json>\n\n` 写出并 flush（`res.write` + 20ms 间隔）。
- 记录请求数/最近请求体，供 e2e 断言（e2e 在 main 进程无法直接读 smoke 父进程；若需要断言，mock 把最近请求体放在 `GET /__last-request` 返回 JSON；e2e 通过 `http` 请求读取）。

### 5.2 e2e 新增断言（`src/main/e2e.js`，编号续 21 截图后）

1. e2e 启动带 mock base URL + 初始 settings 隔离；`window.api.ai.bootstrap()` 返回 provider=deepseek、2 个模型、默认 deepseek-flash、hasKey=false。
2. 点击 `#ai-toggle` → `#ai-panel` 可见、`data-mode="open"`；再点 → 隐藏。
3. `#ai-settings-open` 打开设置；输入 `test-key-123` → `#ai-key-save`；等待 hasKey/maskedKey（`••••••••` 或 `…123`）；`#ai-connection-status` 显示成功。
4. 输入「你好」发送 → assistant 流式出现，最终包含「Mock AI 回答」；`#ai-hint` 恢复；消息带 usage 行。
5. 打开上下文开关，发送「总结当前文档」→ mock 返回文本含「已参考当前文档」；关闭上下文。
6. 模型切换 deepseek-v4-pro → 发送「测试模型」→ 回复含模型名回显（mock 回显 model）。
7. 发送「慢速」→ 出现 `#ai-stop` → 点击 → 消息标记已停止/cancelled，按钮恢复。
8. 发送「触发限流」→ 错误卡片文案含「请求过于频繁」，重试按钮存在。
9. 历史：新对话后打开 `#ai-history` → 列表含刚才会话；点击恢复 → 消息可见。
10. 设置持久化：`api.saveSettings({})` 返回 aiModel/aiPanelMode/aiPanelWidth/aiIncludeContext。
11. 900×600：面板打开时 `#app[data-ai-overlay="true"]`、无横向溢出；恢复窗口。
12. 截图：`22-ai-panel-light`（浅色面板 + 消息）、`23-ai-panel-dark`（深色流式/完成态）、`24-ai-settings`（设置弹窗）。
13. 原有 124 项断言保持全绿；无未捕获 JS 错误。

### 5.3 单测（Lead，`tests/`）

- `ai-sse.test.mjs`：分片/多行 data/注释/CRLF/坏 JSON/连续事件/EOF flush。
- `ai-context-budget.test.mjs`：token 估算、窗口/输出限额换算、effort 回落、消息裁剪、planInput 预算。
- `ai-responses.test.mjs`：buildRequest（instructions 上下文块、上下文预算截断、max_output_tokens、reasoning.effort、消息裁剪）、normalizeEvent（6 类事件+未知）、normalizeError（9 种场景）。
- `ai-store.test.mjs`：保存/读取/删除、排序、上限淘汰、非法 id 拒绝、原子写。
- `ai-credentials.test.mjs`：注入 stub crypto，set/get/clear/mask/损坏文件处理。
- `state-store.test.mjs`：新增 7 个字段（v1 的 4 个 + v1.1 的 3 个）清洗与默认值。

## 6. 工作拆分

| 负责人 | 范围 |
| --- | --- |
| Lead | `src/main/ai/**`、`src/main/main.js`（CLI/IPC/关闭清理）、`src/main/state-store.js`、`src/preload/preload.js`、`src/main/e2e.js`、`scripts/smoke.mjs`、`tests/**`、`README/docs` |
| renderer-dev | `src/renderer/index.html`、`styles.css`、`js/ai-panel.js`（新）、`js/app.js`（仅新增 AI 面板初始化/快捷键/菜单项/上下文访问）、`js/icons.js`（AI 图标） |
| QA | 独立复验、`docs/QA-REPORT.md` §17、打包 exe 验收 |

## 7. 完成标准

- 上述 e2e 断言 + 单测全绿；`npm run smoke` 两阶段通过；打包 exe smoke 通过。
- 无 Key、401、429、取消、长回答、900×600、深浅主题手工检查通过。
- 默认关闭 AI 面板时，应用与当前版本视觉/行为一致（原 124 项断言无回归）。
- API Key 不出现在渲染层 / 日志 / 仓库；`git status` 无泄露文件。
