# MoDex AI 对话面板 v1.1 · 实现契约

> 版本：**v1.1** —— 在 v1 契约上新增 §3.10 生成参数（上下文窗口 / 最大输出 token / 思考等级），
> 已随 v1.0.0 基线交付；数值口径以 `src/main/ai/ai-options.js` 为准。
>
> 本文件是 **实现阶段唯一接口依据**（用户已确认按 `docs/AI-PANEL-PROPOSAL.md` 的建议实施）。
> 约定：主进程/安全/协议由 Lead 实现；渲染层 UI 由 `renderer-dev` 实现；QA 独立验收。
> 写作用域：Lead → `src/main/**`、`src/preload/preload.js`、`scripts/smoke.mjs`、`tests/**`、docs；
> `renderer-dev` → `src/renderer/**`；双方都不要动对方目录。
>
> **设置页迁移说明（v1.1+，2026-12）**：AI 设置（API Key / 模型 / 生成参数 / 连接测试）与自定义指令管理界面已迁移到
> **统一设置页**（`#settings`，见 `docs/SETTINGS-PROPOSAL.md` 与 `docs/CODEX-UI-DESIGN.md` §13）。
> `window.api.ai` 契约、生成参数语义（§3.10）与指令契约（§3.11）均**不变**；下文出现的 `#ai-settings` / `#ai-commands`
> DOM 选择器属于历史实现，以设置页为准（入口按钮 id `#ai-settings-open` / `#ai-commands-open` 保留，点击后深链到设置页
> `ai` / `ai-commands` 分区）。

## 1. v1 决策（已确认）

1. API Key：设置页「AI 助手」分区粘贴（原 AI 设置弹窗，v1.1+ 已迁移），`safeStorage` 加密存本机；不读环境变量（v1）。
2. 模型：`deepseek-flash`（默认）/ `deepseek-v4-pro`，注册表驱动。
3. 文档上下文：**默认关**；面板里有可见开关；3 个快捷提问中「总结当前文档 / 生成文档大纲」自动附带当前文档，「润色选中内容」自动附带选区。
4. 入口：工具栏右侧 AI 图标（`data-ai-toggle`，**不算 data-action**）、`Ctrl+Shift+A`、视图菜单「AI 写作助手」。
5. 插入到文档：v1 只做复制；「插入到光标」按钮暂不出现（留 v1.1）。
6. 历史：最近 200 个本地会话；不做导出。
7. 形态：A 全高右栏（窗口 ≥ 1180px）；< 1180px 自动覆盖预览区的抽屉；收起为 40px 侧条（rail）。侧条不提供独立展开按钮：点侧条顶部 AI 标识（`#ai-rail-mark`）、工具栏 AI 图标（`rail → open`）或侧条内的新对话 / 历史即可展开。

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
3. **自定义指令持久化**：`settings.aiCustomCommands`（主进程清洗落盘），支持导入 / 导出 JSON；设置页「关于与数据 → 设置备份」也会把自定义指令随可移植偏好一起导出 / 导入（AI 面板与 `window.api.ai` 契约不变）。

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

> 迁移说明（v1.1+）：`#ai-settings` / `#ai-commands` 弹窗的 DOM 与打开逻辑已删除；`#ai-commands-open` 等入口按钮保留，
> 点击后深链到统一设置页。指令管理现为设置页子页（`[data-settings-page="ai-commands"]`：内置只读列表 + 自定义指令列表 /
> 新建 / 编辑 / 删除 / 导入文件 / 剪贴板导入 / 导出 JSON），下表为指令功能首次落地时的历史 DOM，e2e 选择器已迁移到 `#settings …`。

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

卡片数量与别名 / 自定义指令持久化清洗 / 「/」菜单过滤 / 选区指令只附带选中内容（`contextName` 以「选中内容」开头且 `contextChars` 等于选区长度）/ 替换选区写回并剥离围栏与客套 / Ctrl+Z 可撤销 / 插入到光标 / 编辑器右键菜单列出指令与禁用态 / **设置页 AI 指令子页**添加并同步 / 清理恢复。mock 对含「只输出改写后的正文」的请求返回带 ``` 围栏与客套首尾的固定正文，用于验证剥离；`/__last-request` 额外记录 `isCommand / contextName / contextChars`。

#### 单测

`tests/ai-commands.test.mjs`（内置指令完整性、清洗、合并、可用性、导入导出、剥离）、`tests/ai-commands-contract.test.mjs`（两端常量与清洗行为一致）、`tests/state-store.test.mjs`（`aiCustomCommands` 默认 / 清洗 / 上限）。

### 3.12 编辑区审阅态：AI 修改原位 diff（v1.3）

#### 目标

用户**明确要求 AI 改文档**（润色 / 续写 / 扩写 / 缩写 / 翻译 / 修正 / 润色全文 / 整理等）时，不再经过「回答 → 点按钮写回」，
而是直接在**编辑区原位**展示 diff，由用户选择**保留 / 撤销 / 重新生成**。回答操作行只保留「复制」；
§3.11 的「替换选区 / 插入到光标 / 追加到文末 / 预览更改 / 重新生成」按钮已移除。

#### Agent 接口（`src/renderer/js/ai-agent.js`）

```js
const agent = createAiAgent({ request, applyEdits, undo, toast, getSelection, getDocument })
await agent.edit({ instruction, scope: 'selection' | 'document', redoOf? })
agent.keep() / agent.discard() / agent.redo() / agent.isActive()
```

- **本期实现是「约定式 Agent」**：单轮请求 → 模型输出完整新文（选区类为选区的新文本）→ `diffLines` 推导 hunk → 审阅态。
- **预留「真 Agent（工具调用）」**：将来把 `request` 换成带 `tools` 的多轮回路、把「新文 → hunk」换成「function_call 参数 → hunk」，
  `edit / keep / discard / redo` 与审阅层 UI 不需要改动。
- `request` 由 `ai-panel.js` 的 `requestEditText` 提供：复用同一条流式链路（回答仍出现在面板里），
  在 `finishRequest` 时通过 `request.settle` 回调交付完整文本。

#### 进入审阅态的判定

- 指令 `apply ≠ 'none'` → 进审阅态（写回类指令）；`apply = 'none'`（总结 / 大纲）→ 普通对话。
- **普通提问不进审阅态**：即使输入框带引用 chip，用户打字提问（如「这段什么意思」）也只是问答，回答只有「复制」。
- 审阅进行中再次触发指令 → 提示「请先处理当前修改」。

#### 审阅层（`#ai-review-layer.ai-review`，位于 `#editor-pane` 内）

- 进入时 `#editor-pane[data-reviewing="true"]`：textarea 设 `data-locked` 并 **`visibility: hidden`**（不是 `display:none`——
  Chromium 在 `display:none` 期间可能清空撤销栈），审阅层 `position:absolute; inset:0` 盖在上面。
- 头部：「正在生成修改…」→「AI 建议修改 N 处」+ 作用域标签（`选中内容` / `全文`）；模型省略内容时显示红色告警。
- 每个 hunk：`.ai-review-hunk[data-review-hunk]`，复选框（**默认全部勾选**）+「第 N 处」+ `+a −b`；行按 `context / remove（红底删除线）/ add（绿底）` 显示。
- 悬浮操作条 `.ai-review-bar`（`position: sticky; bottom: 0`）：`重新生成` / `撤销` / `保留全部 N 处`（取消部分后为「保留选中的 k 处」，无选中时禁用）；提示「Esc 撤销」。
- 任何勾选变化都会**重渲染整个审阅层**（外部脚本/测试需重新查询节点）。

#### 三个动作

| 动作 | 行为 |
| --- | --- |
| **保留** | `applyHunks(original, 选中的 hunks)` → **先退出审阅态**（textarea 恢复可见，保证 `execCommand` 可聚焦、写入撤销栈）→ `applyAiResult(mode, text, target)`；成功 toast「已应用 N 处」带「撤销」；失败则**恢复审阅态**让用户调整后再试 |
| **撤销** | 丢弃修改、退出审阅态，文档不变 |
| **重新生成** | 用同一指令 + 同一原文再请求一次；审阅层先回到「生成中」再显示新的 hunk |

- `Esc` = 撤销；切换 / 新建 / 关闭文档时自动撤销（`app.js` 在 `applyDocument` / `resetToWelcome` 调 `aiPanel.discardReview()`）。
- 全文模式只剥整体 ``` 围栏、不 trim；选区模式用 `stripAnswerChatter` 剥围栏与客套。
- 任一侧超过 5000 行：不进审阅态，直接整体替换并提示。

#### e2e（`src/main/e2e.js`，mock「完整文档」剧本为**翻转式**替换）

选区润色：进入审阅态（textarea `visibility:hidden` + 锁定，面板回答只剩「复制」）/ diff 行与三按钮 / 保留写回 + Ctrl+Z / 撤销 / Esc。
全文修正错别字：附带整篇 / 3 处默认全选 / 取消一处后按钮与写回数量 / Ctrl+Z 整体回退 / 重新生成回到生成中再就绪 / 切换文档自动撤销。
普通提问（含 chip、预览区选中）：不进审阅态，回答只有「复制」。

#### 单测

`tests/diff.test.mjs`（往返不变量、hunk 拆分、纯增删、上下文上限、超限、编辑后应用、截断检测）保持不变；
`ai-apply.js` 现仅保留纯函数 `applyHunks` / `looksTruncated`。
