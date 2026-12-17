# MoDex AI 对话面板 v1.3 · 实现契约

> 版本：**v1.3** —— v1.1 新增 §3.10 生成参数（上下文窗口 / 最大输出 token / 思考等级，数值口径以
> `src/main/ai/ai-options.js` 为准）；v1.2 新增 §3.11 AI 指令与写回；v1.3 新增 §3.12 编辑区审阅态，
> 并在本版修正通读报告中的 AI 高/中优先级问题：
> 写回语义统一为「**scope = 附带内容；apply = 回答去向**」（`builtin:continue` 改为 `document+append`、
> `builtin:to-table` 改为 `selection+replace`）；流提前 EOF 判失败；空/无效输出不进入审阅；
> `incomplete` 不写回且持久化；>5000 行长文改为 `oversize` 显式确认（不再静默整段替换）；
> `ai:send` 的 BUSY 竞态修复（在任何 await 前同步占位）。
> **§3.11 的旧写回流程（回答按钮写回）已被 §3.12 取代**；§3.11 保留指令字段 / 清洗 / 导入导出等仍然有效的契约。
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
src/main/ai/ai-options.js       # 生成参数枚举 / 默认值（§3.10 的唯一事实来源）
src/main/ai/context-budget.js   # 上下文预算与裁剪（纯函数，§3.10）
src/main/ai/ai-commands.js      # 自定义指令契约（主进程侧清洗，与渲染层共享枚举）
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
- **提前 EOF（v1.3）**：SSE 流正常读完，但始终没有收到 `response.completed` / `response.incomplete` /
  `response.failed` 时，`streamResponses` 不再返回 `{ ok:true, terminal:null }`，而是返回失败
  `{ ok:false, error:{ code:'NETWORK', message:'连接提前结束，回答可能不完整，请重试', retryable:true } }`；
  `ai-service` 据此推送 `failed` 事件（已收到的 `text_delta` 仍会推送，面板可展示半截内容）。
  这样 Agent / 普通提问都不会把半截回答当成功（更不会进入写回审阅）。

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
| 连接提前结束（未收到 completed / incomplete / failed） | `NETWORK` | 连接提前结束，回答可能不完整，请重试 | true |
| 超时（首字节 30s / 静默 60s） | `TIMEOUT` | 请求超时，请重试 | true |
| 已有一个生成中 | `BUSY` | 正在生成上一条回答，请先停止 | false |
| 上游 `response.failed`（未命中鉴权/余额/限流） | `API_ERROR` | 模型返回错误，请重试 | true |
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
      "id": "m_<uuid>", "role": "user|assistant", "model": "deepseek-flash", "content": "…",
      "reasoning": "…", "status": "done|error|cancelled|incomplete",
      "incompleteReason": "max_output_tokens",
      "usage": { "input": 1200, "output": 356, "total": 1556 },
      "error": { "code": "RATE_LIMIT", "message": "…" },
      "createdAt": 1761470000000
    }]
  }]
}
```

- 限制：最多 200 个会话（按 `updatedAt` 淘汰最旧）；单会话最多 200 条消息；单条内容最多 200000 字符（截断）；`id` 必须匹配 `^[A-Za-z0-9_-]{1,64}$`，title ≤ 120 字符。
- 排序：`list()` 返回摘要（id/title/model/messageCount/updatedAt），按 updatedAt 倒序。
- `status` 白名单（v1.3）：`done` / `error` / `cancelled` / **`incomplete`**；未知值回落 `done`。
  `incomplete`（回答达到输出上限被截断）必须与 `incompleteReason`（≤200 字符）一起保留——
  否则从历史恢复后「回答被截断：…」的提示会丢失，或被误当成正常完成。`model`（≤64 字符）同样保留，
  恢复历史后模型标签显示回答当时的模型。
- 渲染层落盘字段清单集中在 `src/renderer/js/session-snapshot.js`（`SESSION_MESSAGE_FIELDS`），
  含 `model` / `incompleteReason` / `status`；`streaming` 中间态不落盘。

### 3.7 API Key 存储（credentials.js）

- 文件：`userData/ai/api-key.bin`，内容 `{"version":1,"ciphertext":"<base64>"}`；`safeStorage.encryptString/decryptString`。
- `setKey(raw)`：trim、长度 8–512，写文件，返回 `{hasKey:true, maskedKey}`；`getKey()` 仅主进程内部使用；`clear()` 删除文件。
- `maskedKey`：`••••••••` + 明文 Key 后 4 位（如 `••••••••abcd`）；解密失败按未配置处理（见下条）。
- `hasKey()` 不返回明文；日志绝不打印 Key。
- **解密失败行为（v1.3 与实现对齐）**：`getKey()` 在 `decryptString` 抛错（换机器 / DPAPI 密钥变化 / 密文损坏 /
  手改文件）时**不抛异常**，返回 `null`；`status()` 返回 `{ hasKey:false, maskedKey:'' }`，按未配置处理
  （`ai:send` 返回 `NO_KEY`，设置页显示未配置）。**不会静默删除原文件**（保留现场便于排查）；
  用户重新保存 Key 时由 `setKey` 覆盖旧密文。文件不存在 / 非 JSON / 版本不符同样按未配置处理。
- `setKey(raw)` 失败返回错误码：`KEYSTORE_UNAVAILABLE`（系统密钥环不可用 / 加密失败）、
  `INVALID_KEY`（长度不在 8–512 或格式不合法）。

### 3.8 IPC 契约（主进程实现，preload 透传）

渲染 → 主（`ipcMain.handle`，全部走 `isTrustedSender` 校验）：

| channel | 入参 | 返回 |
| --- | --- | --- |
| `ai:bootstrap` | — | `{ ok, provider:{id,name}, models:[{id,label,description,capabilities,contextWindowTokens,maxOutputTokens}], defaultModel, settings:{model,panelMode,panelWidth,includeContext,contextWindow,maxOutputTokens,reasoningEffort}, hasKey, maskedKey }` |
| `ai:send` | `{ requestId, model, messages:[{role,content}], context?:{fileName,content} }` | `{ ok:true }` 或 `{ ok:false, error }`；开始后事件流推送 |
| `ai:cancel` | `{ requestId }` | `{ ok:true, cancelled:boolean }` |
| `ai:set-key` | `{ key }` | `{ ok:true, hasKey:true, maskedKey }` 或 `{ ok:false, error }`（`INVALID_KEY` / `KEYSTORE_UNAVAILABLE` 等） |
| `ai:clear-key` | — | `{ ok:true, hasKey:false }` |
| `ai:test-connection` | — | `{ ok:true, latencyMs }` 或 `{ ok:false, error }`（GET `{baseUrl}/models`，5s 超时） |
| `ai:sessions:list` | — | `{ ok:true, sessions:[{id,title,model,messageCount,updatedAt}] }` |
| `ai:sessions:get` | `{ id }` | `{ ok:true, session }` 或 `{ ok:false, error }` |
| `ai:sessions:save` | `{ session }` | `{ ok:true, session:{id,title,model,messageCount,updatedAt} }` 或 `{ ok:false, error }`（v1.3 与实现对齐：返回保存后的摘要） |
| `ai:sessions:delete` | `{ id }` | `{ ok:true, removed:boolean }` 或 `{ ok:false, error }`（`removed:false` 表示该 id 不存在） |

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

- `ai:send` 校验：`requestId` 字符串、`model` 在注册表内、`messages` 数组 1–200 条且每条 role ∈ user/assistant/system?（v1 只接受 user/assistant，system 由主进程加）、content 字符串、总字符 ≤ 400000；`context` 可选，`content` 字符串 ≤ 500000 字符（`fileName` 缺省「未命名文档」）；无 Key 返回 `NO_KEY`。
- 并发（v1.3 修复竞态）：`ai:send` 在**任何 await 之前**同步占位 `active`，因此同一时刻只允许 1 个活跃请求，
  并发到达的第二个 `send` 会立即返回 `BUSY`（旧实现要等 `credentials.getKey()` 返回后才置 `active`，两个并发请求都能通过）。
  占位后的 NO_KEY / 读取设置异常 / 构造请求异常等提前返回都会清理占位（仅当 `active` 仍是本请求的 record），
  保证后续请求不被永久 BUSY。凭据读取期间被 `cancel` 时不会发起上游请求，直接推送 `cancelled`。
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
window    = max(6144, min(预设或模型上限, 模型上限))          // auto / 未传 → 模型上限；6144 = 1K 最小输出 + 4K 安全预留 + 1K 最小输入
maxOutput = clamp(设置, 1024, min(模型上限, window - 4096 - 1024))
available = max(1024, window - maxOutput - 4096)             // 输入预算；4096 = 估算误差预留
content   = max(0, available - estimate(SYSTEM_INSTRUCTIONS) - 128)   // 128 = 文档包裹/文件名预留
docChars  = content>0 ? min(文档长度, floor(floor(content * 50%) / 0.6)) : 0
history   = 从最旧开始丢弃消息（每条按 estimate(content) + 4 token 计），
            直到历史 ≤ max(0, content - docTokens)；至少保留最后一条（裁后若首条是 assistant 一并丢弃）
```

- 估算比例：中文 0.6 token/字、其它 0.3 token/字符（官方口径，取值偏保守，可覆盖混合文本）。
- 不变量：任意「窗口 × 输出档位」组合下 `estimatedInputTokens + maxOutputTokens + SAFETY_TOKENS ≤ windowTokens`（`tests/ai-context-budget.test.mjs` 全组合断言），因此请求不会超出所选窗口。
- 既有硬上限仍生效：单次 `context` 内容 ≤50 万字符（`ai-service.js` 归一化上限）、`messages` 总字符 ≤40 万（§3.8），因此 1M 窗口下的实际文档字符上限为 50 万（不会达到公式算出的约 86.35 万）。
- 若仅剩最后一条消息仍超预算，则按字符预算截断其内容并预留 4 token 角色开销（`meta.messageTruncated = true`）。
- 窗口下限 6144 token 保证最小输入（1024）+ 最小输出（1024）+ 安全预留（4096）恒成立；`window - maxOutput - 4096 < 1024` 时输出被压到 `window - 4096 - 1024`。
- 设置由主进程在 `ai:send` 时读取；渲染层不传这些字段（防伪造，重启后沿用设置）。
- 未传参数时（如旧调用/单测）按 `auto` / 8192 / `high` 兜底；非法窗口值回落默认 `128k`（避免手改配置静默放大预算）。
- 请求 meta 记录 `windowTokens / maxOutputTokens / reasoningEffort / droppedMessages / messageTruncated / estimatedInputTokens`；`ai:event` 的 `started` 事件携带同一份 meta，渲染层据此提示裁剪，主进程也用它排查 400 与费用问题。

#### 单测

`tests/ai-context-budget.test.mjs`（token 估算、窗口/输出限额、effort 回落、消息裁剪、planInput）与 `tests/ai-responses.test.mjs`（请求体字段、预算截断）、`tests/ai-service.test.mjs`（bootstrap 下发、send 读取设置）。

### 3.11 AI 指令与回答写回文档（v1.2，写回流程已被 §3.12 取代）

> **⚠️ 写回流程已被 §3.12 取代（v1.3）**：本节最初描述的「回答操作行按钮写回（替换选区 / 插入到光标 / 追加到文末 / 预览更改）」
> 已移除；所有写回类指令统一进入编辑区审阅态（保留 / 撤销 / 重新生成 / 长文直接替换），由用户确认后才写回文档。
> 本节仍然有效的是：指令字段契约（`scope` / `apply` 的新语义见下）、清洗 / 导入导出、内置 11 条、设置页指令管理、
> 引用 chip 与上下文构造等；实际写回语义与审阅态以 §3.12 为准。

#### 目标

v1 的 AI 回答只能「复制」，与编辑器之间是单向数据流。v1.2 补上闭环（v1.3 起写回改经审阅态）：

1. **回答写回文档（v1.3 起走 §3.12 审阅态）**：用户明确要求改文档的指令进入编辑区审阅态，由用户保留 / 撤销 / 重新生成（长文走「直接替换」显式确认）。写入走 `editor.replaceRange()`（textarea 为 `execCommand('insertText')`，实时渲染模式为 CM6 事务），**Ctrl+Z 可撤销**。
2. **AI 指令**：一段预设提示词 + 附带内容（`scope`）+ 回答去向（`apply`）。内置 **11 条**，用户可自定义（最多 40 条），出现在三处：欢迎区快捷卡片、输入框「/」菜单、编辑器右键菜单「AI · …」。
3. **自定义指令持久化**：`settings.aiCustomCommands`（主进程清洗落盘），支持导入 / 导出 JSON；设置页「关于与数据 → 设置备份」也会把自定义指令随可移植偏好一起导出 / 导入（AI 面板与 `window.api.ai` 契约不变）。

#### 指令结构（渲染层 `src/renderer/js/ai-commands.js` 与主进程 `src/main/ai/ai-commands.js` 共享口径，`tests/ai-commands-contract.test.mjs` 守护）

```ts
interface AiCommand {
  id: string        // /^[A-Za-z0-9_-]{1,40}$/；内置以 "builtin:" 开头，自定义禁止该前缀
  label: string     // 1–24 字符
  prompt: string    // 1–2000 字符
  scope: 'selection' | 'document' | 'none'      // 附带内容：发送时随请求附带选区 / 当前文档 / 不附带
  apply: 'replace' | 'insert' | 'append' | 'document' | 'none'
                    // 回答去向：replace 替换选区；insert 插入到光标（有选区时插到选区末尾）；
                    // append 追加到文末；document 回答为完整新文（整篇替换）；none 仅回答、不写回。
                    // 写回类（apply ≠ none）一律先进入编辑区审阅态，实际落位见 §3.12。
  builtin?: boolean // 仅渲染层内存态标记；设置与导入导出不含该字段
}
```

- 内置指令（`BUILTIN_COMMANDS`，**11 条**，顺序即卡片顺序）：润色选中内容（selection→replace）、续写（document→append）、扩写选中内容（selection→replace）、缩写选中内容（selection→replace）、译成英文（selection→replace）、译成中文（selection→replace）、修正错别字（document→document）、润色全文（document→document）、整理为表格（selection→replace）、总结当前文档（document→none）、生成文档大纲（document→none）。
  - **续写（v1.3）**：回答是续写片段，**追加到文末**（`document+append`），不再使用「续写片段替换整篇」的 `document+insert` 错配；prompt 要求「基于当前文档…继续写 2–3 段…只写新增段落，不要重复已有内容」。
  - **整理为表格（v1.3）**：回答是表格正文，**替换选区**（`selection+replace`），不再把表格插到选区末尾。
- prompt 尾注保持不变：`apply=document` → `FULL_DOCUMENT_SUFFIX`（输出完整新文）；`replace` / `insert` / `append` → `OUTPUT_ONLY_SUFFIX`（只输出改写后的正文）；`none` → 不追加。内置指令已内置对应尾注，不重复追加。
- 清洗（`sanitizeCustomCommands`，两端行为一致）：非数组 → `[]`；逐条 `sanitizeCommand`，非法 id / 空 label / 空 prompt 整条丢弃；非法 scope/apply 回落 `none`；按 id 去重保留第一条；剔除 `builtin:` 前缀；上限 40；只保留 `{id,label,prompt,scope,apply}` 五个字段。
- 导入（`parseCommandsImport`）接受 `{ version: 1, commands: [...] }` 或裸数组；`mergeImported` 同 id 覆盖、新 id 追加、现有顺序在前。导出（`serializeCommands`）只含自定义指令。
- 可用性（`commandAvailability`）：由 `resolveEditPlan` 统一判定（详见 §3.12）：`apply=replace` 需要选区；写回类需要文档；`scope=selection`（或 `contextScope=selection`）需要选区；`scope=document` 需要文档；`apply=document` 上下文强制整篇、不要求选区。渲染层再叠加「AI 可用 / 已配置 Key」。不可用时卡片 / 菜单项禁用并在 title 显示原因。

#### Settings 新增字段

```js
aiCustomCommands: AiCommand[]   // 默认 []；主进程 state-store 用 ai/ai-commands.js 清洗
```

#### 引用 chip 与上下文（普通提问，仍然有效）

- 普通提问仍经「引用 chip」显式附带选区（Codex 式，不再隐式附带实时选区）：选中文字后面板 open 时，选区右下方出现浮动按钮 **「添加到对话」**（`#ai-selection-action`，`mousedown` 不抢焦点以保住选区；编辑器 / 预览区滚动时临时隐藏）；点击（或编辑器右键菜单「添加到 AI 对话」）后，选区快照进入输入框上方的 chip（`.ai-quote-chip[data-quote-chip]`：标签「选中内容 · 文件名」+ 预览 + 字数 + `×` 移除），输入框 placeholder 变为「就引用的内容提问…」，上下文 chip 显示「已引用 N 字 · 随下一条消息发送」。
  - 发送时 chip 内容作为 `context`（`kind=selection`）随消息发送并**随即消耗**；用户消息角标「已附选中内容」；失败重试用 `lastFailedRequest.context` 复原，不再依赖 chip。
  - `buildSendContext` 优先级：① chip → 选区；② 指令 `selectionOnly` 且无 chip → 实时选区兜底；③ 「当前文档」开关 / 指令 `forceContext` → 整篇；④ `noContext`（写回请求 `contextScope=none`）→ 一律不带。**没有 chip 且开关关闭时，提问不带任何上下文**。
  - 选区来源：编辑 / 分栏 / 实时模式取编辑器选区（带源码 `selectionStart/End`）；**预览模式** textarea 隐藏，改取 `window.getSelection()` 中落在 `#preview-pane` 内的渲染文本，并通过 `preview-source-map.js` 换算为 Markdown 源码范围（`selectionFrom='preview'`，映射成功时同时带源码 `selectionStart/End` 与源码 slice 文本；无法映射时才退化为纯文本、偏移为 `null`）。预览区 `mouseup` / `keyup` 触发面板刷新。浮动按钮位置：编辑器用镜像 div 测量 textarea 选区尾部矩形，预览区用 `Range.getClientRects()`。
- `selectionTarget = { start, end, text, path, fileName }` 是发送时的选区快照，挂在 assistant 消息与 request 上（**不落盘**：`session-snapshot.js` 的字段白名单不含它）。
- 写回请求不再走 chip / 开关：`requestEditText` 按 `contextScope` 直接构造 `context`（`document` → 整篇、`selection` → 选区、`none` → 不带），详见 §3.12。
- **预览选区源码映射**（`preview-source-map.js`，渲染层）：
  - 预览按块渲染，顶层块根元素带 `data-src-start/end`（`token.map` 换算的字符偏移）；行内 `text` / `code_inline` 渲染为 `.md-src-text` span，携带去除 `**`、`*`、链接 URL 等标记后的精确源码片段；`fence` / `code_block`（含列表 / 引用内嵌套）按行拆成 `.md-src-line` span。
  - 映射覆盖加粗 / 斜体 / 删除线 / 链接 / 行内代码 / 标题 / 列表 / 表格 / 任务列表，以及跨软换行与代码块的选区；软换行两端文本 span 映射出的源码 slice 自动包含中间换行与引用前缀。
  - DOM Range 端点落在映射 span 内时按 `span.srcStart + 文本偏移` 换算；端点落在元素边界 / 空白文本节点时回退到选区覆盖的首尾映射 span；无法映射（例如 HTML 实体 / 反斜杠转义导致源码与渲染文本非等长，或选区只覆盖图片 / 分隔线）返回 `null`，不会猜测偏移。
  - `getAiDocumentContext` 在预览模式优先使用映射结果：`selectionFrom` 仍为 `preview`（预览选区矩形测量依赖它），同时带源码 `selectionStart/End` 与源码 slice 文本；映射失败时退化为纯文本 + `null` 偏移。

#### 写回（app.js `applyAiResult`，仍然有效）

```ts
applyAiResult(mode: 'insert'|'append'|'replace'|'document', text: string, target?: { start, end, text, path })
  => { ok: true } | { ok: false, reason: string }
```

- 无文档 → 拒绝；空正文 → 拒绝（`document` 模式同样拒绝空正文）。
- `replace`：校验 start/end 在当前文本范围内；`target.path` 与当前文档路径不同（已切换文档）→ 拒绝；`current.slice(start, end) !== target.text`（原文被改）→ 拒绝；通过后 `editor.replaceRange(start, end, text)`。
- `insert`：取编辑器当前选区（有选区则替换选区，否则在光标处插入）。
- `append`：`editor.appendToEnd(text)`（原文非空且未以换行结尾时补 `\n\n`）。
- `document`：整篇替换为 `text`（空正文拒绝；`target.path` 与当前文档不同 → 拒绝）。
- 预览模式下先切回分栏再写入，让用户看到写入位置。
- textarea 侧全部走 `execCommand('insertText')` 保留原生撤销栈；失败回退 `setRangeText` + 派发 `input`（走正常的 dirty / 自动保存链路）。实时渲染（live）模式下 `editor.replaceRange()` 由 `editor-proxy` 分发到 CM6 事务，同样走 `onContentChange` 的 dirty / 自动保存链路并可用 CM6 history 撤销。
- **v1.3 审阅态只使用 `replace` 与 `document` 两种模式**：`replace` 传选区 target；`append` / `insert` / `document` 的结果由 Agent 先用 `appendDocument` / `insertDocument` 合成整篇新文，再以 `document` 写回（target `{path}`），因此**无需修改 app.js**。

#### `stripAnswerChatter`（写回前剥离包装）

1. `stripAnswerWrapper`：剥掉整体 ``` 围栏（`^```lang\n…\n```$`）与首尾空白，CRLF → LF；正文内部的围栏不动。
2. 首行若 ≤40 字、以冒号结尾、以「好的 / 以下是 / 这是 / 下面是 / Sure / Here is / Below」等开头且不是标题 / 列表 → 去掉；末行若 ≤60 字、以「希望 / 如果需要 / 如需 / 以上 / Note / Hope」开头且不是标题 → 去掉。保守策略：单行内容不动。
3. 全文（`document`）模式改用 `stripOuterFence`：只剥整体围栏、不 trim，保留文档首尾空行；片段（replace / insert / append）模式用 `stripAnswerChatter`。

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
编辑器右键菜单（#context-menu）：原生「剪切 / 复制 / 粘贴 / 全选 / 查找」+「AI · <label>」（data-icon ai，不可用项 disabled）+「AI · 打开面板」
```

- 历史 DOM（v1.2 已移除，e2e 不应再引用）：`#ai-commands` 指令管理弹窗、`#ai-cmd-*` 表单、回答操作行 `button[data-apply-ai="replace|insert|append"]`；当前回答操作行只有「复制」，写回由 §3.12 审阅层接管。
- 「/」菜单：输入框内容匹配 `^\/([^\n]*)$` 时打开，按 label 关键字过滤；↑↓ 选择、Enter 执行、Esc 关闭；失焦 120ms 后关闭；位置按输入框实际 rect 贴在上方。
- 编辑器右键菜单替换 textarea 默认菜单（与侧栏 / 应用菜单一致的自绘菜单），原生编辑命令走 `runMenuCommand`。

#### e2e 断言（`src/main/e2e.js` 9.6b）

卡片数量与别名（内置 11 条）/ 自定义指令持久化清洗 / 「/」菜单过滤 / 选区指令只附带选中内容（`contextName` 以「选中内容」开头且 `contextChars` 等于选区长度）/ 编辑器右键菜单列出指令与禁用态 / **设置页 AI 指令子页**添加并同步 / 清理恢复。写回相关断言（选区润色、全文修正错别字、重新生成、切换文档自动撤销）见 §3.12；预览选区专项断言含「textarea 保留旧选区 → 预览选中「苟且」→ 润色替换到正确位置」和「自定义 selection+insert 在预览选区末尾插入」两条。mock 对含「只输出改写后的正文」的请求返回带 ``` 围栏与客套首尾的固定正文，用于验证剥离；`/__last-request` 额外记录 `isCommand / contextName / contextChars`。

#### 单测

`tests/ai-commands.test.mjs`（内置指令完整性、写回语义、`resolveEditPlan`、可用性、清洗、合并、导入导出、剥离）、`tests/ai-commands-contract.test.mjs`（两端常量 / 清洗一致、内置语义与设置页选项）、`tests/state-store.test.mjs`（`aiCustomCommands` 默认 / 清洗 / 上限）。

### 3.12 编辑区审阅态：AI 修改原位 diff（v1.3）

#### 目标

用户**明确要求 AI 改文档**（润色 / 续写 / 扩写 / 缩写 / 翻译 / 修正 / 润色全文 / 整理等）时，不再经过「回答 → 点按钮写回」，
而是直接在**编辑区原位**展示 diff，由用户选择**保留 / 撤销 / 重新生成**；超过 5000 行的长文降级为 `oversize` 显式确认
（不再静默整段替换）。回答操作行只保留「复制」；§3.11 的「替换选区 / 插入到光标 / 追加到文末 / 预览更改 / 重新生成」按钮已移除。

#### 写回语义（v1.3 核心）：scope = 附带内容；apply = 回答去向

| apply | 回答含义 | 实际附带内容 `contextScope` | 原文 / diff 基准 | 合成方式（`composeEditedText`） | keep 写回 |
| --- | --- | --- | --- | --- | --- |
| `none` | 仅对话，不写回 | 按 `scope` | 不进审阅 | — | 不写回 |
| `replace` | 选区的新文本 | `scope=selection`→选区；`scope=document`→整篇；`scope=none`→选区（强制） | 选区（`original = selection.text`） | 回答即新选区文本 | `applyAiResult('replace', finalText, 选区 target)` |
| `insert` | 插入片段 | 按 `scope` | 整篇文档 | `insertDocument(original, position, 回答)`；`position` = 有选区时选区末尾（预览选区用映射后的源码 `end`），否则光标位置；`selection` 无法映射的预览选区在发起前拒绝，不静默兜底 | `applyAiResult('document', finalText, { path })` |
| `append` | 追加片段 | 按 `scope` | 整篇文档 | `appendDocument(original, 回答)` | `applyAiResult('document', finalText, { path })` |
| `document` | 完整新文 | **强制整篇**（覆盖 `scope`） | 整篇文档 | 回答即新全文 | `applyAiResult('document', finalText, { path })` |

- prompt 尾注保持不变：`document` → `FULL_DOCUMENT_SUFFIX`；`replace`/`insert`/`append` → `OUTPUT_ONLY_SUFFIX`；`none` → 无。
- 剥壳：`document` 用 `stripOuterFence`（只剥整体围栏、保留首尾空行）；片段模式用 `stripAnswerChatter`（剥围栏 + 客套 + trim）。
- 续写（`builtin:continue`）为 `document+append`：回答追加到文末，不删除原文；整理为表格（`builtin:to-table`）为 `selection+replace`。
- `appendDocument(original, text)`：空原文直接返回 `text`；原文以 `\n\n` 结尾直接拼接；以单个 `\n` 结尾补一个 `\n`；否则补 `\n\n`；**不修改原文字节**。
- `insertDocument(original, position, text)`：位置 clamp 到 `[0, len]`；非数字 / 非有限值兜底文末，小数向下取整；不修改原文字节。
- `applyHunks` 往返：只新增「一个空行」的 hunk 其 `newText` 也是 `''`（与纯删除同形），实现按 `added` 行数判断是否纯删除，避免插入/保留首尾空行时被静默丢弃（`tests/diff.test.mjs` 新增「新增空行 / 首行空行」往返与专项断言）。
- `redo` / 「重新生成」用同一 `mode` + `contextScope` 重新执行（仍走同一 `apply` 去向），并复用发起时保存的文档 / 选区快照（`review.snapshot`），不因预览→分栏切换改读 textarea 旧选区。

#### `resolveEditPlan(command, { hasSelection, hasDocument })`（`src/renderer/js/ai-commands.js`，纯函数）

```ts
resolveEditPlan(command, { hasSelection, hasDocument }) => {
  ok, reason?,                 // 当前状态下是否可用（commandAvailability 直接复用）
  mode: 'replace' | 'insert' | 'append' | 'document' | 'none',
  contextScope: 'selection' | 'document' | 'none',
  requiresSelection: boolean,
  requiresDocument: boolean,
}
```

- `contextScope` 归一：`apply=document` → `document`（强制整篇）；`apply=replace` → `scope=document` 时 `document`，否则 `selection`；其余按 `scope`。
- `requiresSelection = apply==='replace' || contextScope==='selection'`；`requiresDocument = apply!=='none' || contextScope==='document'`。
  - 即：`apply=replace` 必须有选区；写回类必须有文档；`scope=selection`（或 replace/none 强制选区）仍需选区；`apply=document` 覆盖 scope、不要求选区。
  - 原因文案：缺选区「先在编辑器中选中文字」；缺文档「请先打开或新建一个文档」。
- `ai-panel.runCommand` 用同一 plan 分派：`mode='none'` → 普通对话（`forceContext = contextScope==='document'`、`selectionOnly = contextScope==='selection'`）；否则在切视图前快照文档 / 选区，并 `aiAgent.edit({ instruction, mode, contextScope, document, selection })`。`replace` 与带选区的 `insert` 若拿不到源码偏移（预览选区映射失败），卡片禁用并在执行前拒绝，不切视图、不发请求。
- 卡片 / 菜单副标题与 title 按 plan 显示：`替换选区 / 插入到光标 / 追加到文末 / 整篇替换 / 仅回答` + `附带选区 / 附带当前文档 / 不附带内容`。

#### Agent 接口（`src/renderer/js/ai-agent.js`）

```js
const agent = createAiAgent({ request, applyEdits, undo, toast, getSelection, getDocument })
await agent.edit({ instruction, mode: 'replace'|'insert'|'append'|'document', contextScope: 'selection'|'document'|'none', redoOf?, document?, selection? })
agent.keep() / agent.replaceDirect() / agent.discard() / agent.redo() / agent.isActive()
```

- review 记录：`mode` / `contextScope` / `instruction` / `original` / `target` / `position`（insert）/ `modified` / `hunks` / `selected` / `status` / `warning`，以及 `snapshot: { document, selection }`（重做复用）。
- `getSelection` 返回 `{start, end, text}`；编辑器选区与可映射的预览选区都带整数 `start/end`；预览选区映射失败时 `start/end=null`（不伪造成 0 偏移）：
  - `replace` 必须同时有非空选区与整数偏移；预览区选区映射失败 → 可用性禁用并在执行前提示「当前预览选区无法定位到源码，请在编辑器中选中文字后再试」，不切换视图、不发请求；
  - 其它写回模式必须已打开文档（`getDocument().hasDocument`）；`insert` 带选区时同样要求整数偏移，避免静默插入到文末；
  - 调用方传入的 `document` / `selection` 快照优先于重新读取编辑器状态；`runCommand` 在 `onRequestEditView` 前创建快照，`redo` 复用 `review.snapshot`。
- `request` 由 `ai-panel.js` 的 `requestEditText` 提供：按 `contextScope` 构造 `context`（`document` → `forceContext` 整篇；`selection` → `selectionOnly` 选区；`none` → `noContext` 不带，不回落到引用 chip / 「当前文档」开关）；复用同一条流式链路（回答仍出现在面板里），在 `finishRequest` 时通过 `request.settle` 回调交付完整文本。
- **约定式 Agent**：单轮请求 → 回答 → 剥壳 → `composeEditedText` 合成修改后文本 → `diffLines` → `resolveReviewOutcome` → 审阅态。预留「真 Agent（工具调用）」：换 request / parse 即可，edit / 审阅 / 应用逻辑不动。

#### 进入审阅态的判定

- 指令 `apply ≠ 'none'` → 进审阅态（写回类指令）；`apply = 'none'`（总结 / 大纲）→ 普通对话。
- **普通提问不进审阅态**：即使输入框带引用 chip，用户打字提问（如「这段什么意思」）也只是问答，回答只有「复制」。
- 审阅进行中再次触发指令 → 提示「请先处理当前修改」。
- 写回类指令在预览模式触发时先切回分栏（让用户看到编辑区里的 diff）。预览选区映射与上下文快照均发生在切换之前；映射失败会在切换之前拒绝，因此既不会读旧 textarea 选区，也不会出现「按规格应拒绝但已切走」的不可达分支。

#### 空 / 无效输出不写回（v1.3）

- 回复剥壳后为空（只含空白）：不进入可「保留全部」的审阅态——`composeEditedText` 返回 `{ ok:false }`，Agent 直接 toast「模型返回了空内容，未写回文档，请重试」、退出 loading、文档不变、返回 `{ ok:false }`，审阅层不显示。
- `document` 模式下原文非空而合成结果为空同样拒绝（避免把整篇文档静默清空）。
- 普通「没有检测到改动」`empty` 状态保留（回答与原文一致、diff hunks 为空）：审阅层显示「没有检测到改动」+「重新生成 / 关闭」，toast「没有检测到改动」，文档不变。

#### 长文降级：`oversize` 显式确认（v1.3）

- `MAX_REVIEW_LINES = 5000`（与 `ai-apply.js` 的 `DEFAULT_REVIEW_LINES` 同源）同时传给 `diffLines(..., { maxLines })` 与 `resolveReviewOutcome`；任一侧超过 5000 行时 `diffLines` 返回 `null`。
- **不再静默整段替换**：`resolveReviewOutcome` 返回 `status:'oversize'`，审阅层显示状态条「文档过长，无法逐块对比」+ 作用域标签 + 红色告警 `.ai-review-warning`（说明「超过 5000 行，无法逐块对比；直接替换会更新整篇文档 / 覆盖选中内容，可用 Ctrl+Z 撤销」）。
- 操作条：`重新生成` / `撤销` / `直接替换`（`button[data-review-action="replace"]`）；只有用户点击「直接替换」才写回（`replace` 模式 → 选区替换；`append` / `insert` / `document` → 整篇替换合成结果，`applyAiResult('document', modified, { path })`）。
- 成功后 toast「已直接替换整篇文档 / 已直接追加到文末 / 已直接插入到光标 / 已直接替换选中内容 · Ctrl+Z 可撤销」并带「撤销」操作；失败恢复审阅态并 toast 错误。
- 审阅层根节点带 `data-review-status="loading|ready|empty|oversize"` 与 `data-review-mode="replace|insert|append|document"`，便于 e2e 精确断言状态。

#### 审阅层（`#ai-review-layer.ai-review`，位于 `#editor-pane` 内）

- 进入时 `#editor-pane[data-reviewing="true"]`：textarea 设 `data-locked` 并 **`visibility: hidden`**（不是 `display:none`——Chromium 在 `display:none` 期间可能清空撤销栈）；实时渲染模式下 `#live-editor` 同样设 `data-locked`、失焦并 `visibility: hidden`，审阅层 `position:absolute; inset:0` 盖在上面。
- 头部：「正在生成修改…」/「文档过长，无法逐块对比」/「没有检测到改动」/「AI 建议修改 N 处」+ 作用域标签 `.ai-review-scope`：`replace` →「选中内容」、`document` →「全文」、`append` →「追加到文末」、`insert` →「插入到光标」（标签带 `data-review-mode`）；模型省略内容时显示红色告警 `.ai-review-warning`（带 `data-review-warning`）。
- 每个 hunk：`.ai-review-hunk[data-review-hunk]`，复选框（**默认全部勾选**，`input[data-review-check]`）+「第 N 处」+ `+a −b`；行按 `context / remove（红底删除线）/ add（绿底）` 显示。
- 悬浮操作条 `.ai-review-bar`（`position: sticky; bottom: 0`）：ready 为 `重新生成` / `撤销` / `保留全部 N 处`（取消部分后为「保留选中的 k 处」，无选中时禁用）；empty 为 `重新生成` / `关闭`；oversize 为 `重新生成` / `撤销` / `直接替换`；提示「Esc 撤销」。
- 任何勾选变化都会**重渲染整个审阅层**（外部脚本/测试需重新查询节点）。

#### 动作

| 动作 | 行为 |
| --- | --- |
| **保留**（ready） | `applyHunks(original, 选中的 hunks)` → **先退出审阅态**（textarea 恢复可见，保证 `execCommand` 可聚焦、写入撤销栈；实时渲染模式恢复 CM6 编辑面）→ `applyAiResult(mode, text, target)`（`replace` 用选区 target；其余用 `{path}`）；成功 toast「已应用 N 处修改 · Ctrl+Z 可撤销」带「撤销」；失败则**恢复审阅态**让用户调整后再试 |
| **直接替换**（oversize） | 用 `review.modified`（合成后的整篇新文 / 新选区文本）写回；成功 toast「已直接替换… · Ctrl+Z 可撤销」带「撤销」；失败恢复审阅态 |
| **撤销** | 丢弃修改、退出审阅态，文档不变；Esc 同效 |
| **重新生成** | 用同一指令 + 同一 `mode` + 同一 `contextScope` 再请求一次；审阅层先回到「生成中」再显示新结果（ready / empty / oversize） |

- `Esc` = 撤销；切换 / 新建 / 关闭文档时自动撤销（`app.js` 在 `applyDocument` / `resetToWelcome` 调 `aiPanel.discardReview()`）。

#### 终态处理（v1.3）

- **incomplete（回答被截断）不写回**：`finishRequest` 用 `buildEditSettlement` 结算 Agent 请求——仅 `status==='done'` 时 `ok:true`；`incomplete` 时 `ok:false` + `{ code:'INCOMPLETE', message:'回答被截断，未写回文档，请重试' }`，Agent toast 错误并退出 loading，文档不变、无审阅层。普通聊天仍按现状显示「回答被截断：<reason>」并落盘 `status:'incomplete'` + `incompleteReason`（恢复历史后提示不丢，`ai-store` 白名单已含 `incomplete`）。
- 用户停止生成（`cancelled`）：`ok:false` + `{ code:'CANCELLED', message:'已停止生成，未写回文档' }`，Agent 以 info toast 提示，不写回。
- 流提前 EOF / HTTP 错误 / 超时 / BUSY：`failed` 事件 → Agent 收到 `error.message` 后 toast 错误并退出 loading，不写回。

#### e2e（`src/main/e2e.js`，mock「完整文档」剧本为**翻转式**替换）

现有断言必须保持通过：
- 选区润色（自定义 `selection+replace`）：进入审阅态（textarea `visibility:hidden` + 锁定，面板回答只剩「复制」）/ diff 行与三按钮 / 作用域标签「选中内容」/ 保留写回 + Ctrl+Z / 撤销 / Esc 自动撤销 / 重新生成 / 切换文档自动撤销。
- 全文修正错别字（`document+document`）：附带整篇（`contextName='示例.md'`）/ 3 处默认全选 / 作用域标签「全文」/ 取消一处后按钮与写回数量 / Ctrl+Z 整体回退 / 重新生成回到生成中再就绪 / 切换文档自动撤销。
- 普通提问（含 chip、预览区选中）：不进审阅态，回答只有「复制」。

建议补充（选择器均已在实现中）：
- **续写 append**：`[data-ai-command="builtin:continue"]`（右键菜单「AI · 续写」也可）→ mock 返回「指令类」正文 → `#ai-review-layer[data-review-mode="append"]`、`.ai-review-scope` 文案「追加到文末」；hunk 只有尾部新增（`+` 行，无删除行）；点 `[data-review-action="keep"]` 后 `editor.value` 以原文为前缀且原文完整保留、末尾按 `appendDocument` 补空行；Ctrl+Z 一次回退。请求应满足 `hasContext=true`、`contextName='示例.md'`、`isCommand=true`。
- **整理为表格 replace**：选中一段文字 → `[data-ai-command="builtin:to-table"]` → `[data-review-mode="replace"]`、作用域「选中内容」；保留后选区被替换、不产生额外插入。
- **长文 oversize**：打开 >5000 行文档（或 mock 返回 >5000 行的完整文档）触发 `内置修正错别字` → `#ai-review-layer[data-review-status="oversize"]`、`.ai-review-warning` 含「无法逐块对比」与「Ctrl+Z」、无 `[data-review-action="keep"]`、存在 `[data-review-action="replace"]`（文案「直接替换」）；点击前 `editor.value` 不变；点击后整篇被替换、toast 含「直接替换」与「Ctrl+Z」，Ctrl+Z 可撤销。
- **incomplete 不写回**（需 mock 增加截断剧本）：请求返回 `response.incomplete` → 审阅层退出 loading 且不显示可保留的 hunk、toast 含「回答被截断，未写回文档」、`editor.value` 不变；面板消息 `data-status="incomplete"` 且保留「回答被截断」提示；恢复历史后提示仍在。
- **空回复**：mock 返回空白或仅围栏包裹的空白 → 审阅层不出现、toast「模型返回了空内容，未写回文档」、文档不变。
- **BUSY 竞态**：生成中再次触发写回指令 → 提示「请先处理当前修改（保留 / 撤销）…」或「正在生成上一条回答，请先停止」；主进程单测已覆盖并发 `send`。
- **提前 EOF**：mock 在 delta 后直接 `res.end()`（不写终态事件）→ 面板显示 `data-status="error"` 错误卡、错误码 `NETWORK`、文案「连接提前结束，回答可能不完整，请重试」；Agent 场景不进入审阅态、文档不变。

#### 单测

- `tests/ai-commands.test.mjs`：内置 11 条与写回语义（continue=document+append、to-table=selection+replace）、`resolveEditPlan` 全组合映射、`commandAvailability` 前置条件、prompt 尾注。
- `tests/ai-commands-contract.test.mjs`：两端枚举 / 清洗一致；内置指令落在共享枚举内；设置页 scope/apply 选项、11 条说明、标签覆盖全部枚举。
- `tests/diff.test.mjs`：diff 往返 / hunk / 超限；`appendDocument` / `insertDocument` / `composeEditedText` / `resolveReviewOutcome`（ready / empty / oversize）/ `buildEditSettlement`（仅 done 可写回，incomplete / cancelled 明确失败）。
- `tests/ai-responses.test.mjs`：`streamResponses` 终态判定（completed / incomplete / failed）与提前 EOF 失败（含已收到 delta 后 EOF）。
- `tests/ai-service.test.mjs`：提前 EOF → `failed` NETWORK；incomplete 事件；并发 `send` 同步占位（一成一 BUSY、fetch 只发一次）；NO_KEY / 异常清理占位；`ai:sessions:save` 返回摘要。
- `tests/ai-store.test.mjs`：`status` 白名单含 `incomplete`；incomplete + `incompleteReason` 落盘恢复。
- `tests/ai-credentials.test.mjs`：密文无法解密时按未配置处理、保留原文件、重新保存可覆盖。
- `tests/qa-ai-contract.test.mjs`：写回语义在渲染层模块间一致（resolveEditPlan → edit(mode, contextScope) → oversize / 直接替换 / buildEditSettlement / 纯函数导出）。
