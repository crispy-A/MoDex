# MoDex 接口契约

本文档是主进程、preload、渲染进程三方共同遵守的**唯一接口事实来源**。任何一方修改接口，必须先改本文档。

- 主进程：`src/main/**`
- 预加载：`src/preload/preload.js`（已定稿，渲染层只读不改）
- 渲染进程：`src/renderer/**`
- 测试：`tests/**`

渲染进程**只能**通过 `window.api` 访问系统能力，禁止 `require`、禁止 Node API、禁止远端网络资源。

## 1. 通用约定

### 结果信封

文件系统类调用统一返回（永远 resolve，不 reject）：

```ts
type Ok<T>  = { ok: true } & T
type Err    = { ok: false, code: ErrorCode, error: string }
type Result<T> = Ok<T> | Err

type ErrorCode =
  | 'EINVAL'      // 参数不合法（路径为空、非绝对路径等）
  | 'ENOENT'      // 不存在
  | 'EEXIST'      // 同名已存在
  | 'EACCES'      // 无权限 / 被占用
  | 'EISDIR'      // 期望文件却是目录
  | 'ENOTDIR'     // 期望目录却是文件
  | 'ENOTEMPTY'   // 目录非空，不能删除
  | 'TRASH_FAILED'// 无法移入系统回收站，删除中止（文件保留，不会静默永久删除）
  | 'CONFLICT'    // 保存前发现磁盘版本已变化或被删除；不会写入，见 SaveResult
  | 'TOO_LARGE'   // 超过 5 MB 文本上限
  | 'BAD_ENCODING'// 非 UTF-8 文本
  | 'NOT_MARKDOWN'// 新建文件扩展名不是 .md / .markdown
  | 'UNKNOWN'

interface Entry {
  name: string          // 文件名（不含目录）
  path: string          // 绝对路径
  isDirectory: boolean
  isMarkdown: boolean   // .md / .markdown，大小写不敏感
  size: number          // 字节数；目录为 0
  mtimeMs: number       // 修改时间戳；目录为 0
  hidden: boolean       // 以 . 开头
}

/** 文件版本令牌：保存时的乐观并发前置条件（hash 覆盖原始字节，含 BOM） */
interface FileVersion {
  mtimeMs: number
  size: number
  hash: string          // sha256 hex
}

type SaveResult =
  | { ok: true, path: string, version: FileVersion, size: number, mtimeMs: number }
  | { ok: false, code: 'CONFLICT', reason: 'changed' | 'deleted', current: FileVersion | null, error: string }
  | { ok: false, code: ErrorCode, error: string }
```

`listDir` 返回的 `entries` 已排序：目录在前、文件在后，同类按名称 `localeCompare`（numeric + 中文排序）。

### 路径

- 所有路径参数/返回值均为**绝对路径**（Windows 反斜杠形式，如 `D:\notes\a.md`）。
- 名字校验（用于 createFile / createFolder / rename 的 `name`）：
  - 去空白后非空，长度 ≤ 200；
  - 不含 `\ / : * ? " < > |`，不含控制字符；
  - 不是 `.`、`..`，不以空格或 `.` 结尾；
  - 不是 Windows 保留名（`CON PRN AUX NUL COM1-9 LPT1-9`，含带扩展名形式）；
  - 新建文件扩展名必须是 `.md` 或 `.markdown`（渲染层负责在缺省时补 `.md`，主进程仍严格校验）。
- 文本读取上限 5 MB；写入内容为 UTF-8 字符串，保留原换行符（不做 CRLF/LF 归一化）。

## 2. `window.api` 完整签名

```ts
interface Bootstrap {
  settings: Settings
  recentFiles: string[]        // 最多 10 条，最近在前
  recentFolders: string[]      // 最多 10 条
  initial: { file: string | null, root: string | null }  // 来自命令行参数
  paths: { home: string, documents: string, desktop: string, userData: string }  // userData 供设置页「关于与数据」展示与「打开目录」（走 revealInExplorer，无新 IPC）
  appVersion: string
}

interface Settings {
  theme: 'system' | 'light' | 'dark'
  viewMode: 'edit' | 'split' | 'preview' | 'live'
  sidebarVisible: boolean
  sidebarWidth: number          // 180–520，默认 260
  fontSize: number              // 12–24，默认 15
  autoSave: boolean             // 默认 false；仅为兼容旧配置保留，无 UI、不影响行为（自动保存固定开启，见 docs/AUTOSAVE-SPEC.md）
  lastFolder: string | null
  lastFile: string | null
  openFolders: string[]         // 已打开的文件夹（多根工作区，绝对路径、去重、最多 12，顺序=侧栏顺序）
  activeFolder: string | null   // 最近激活的文件夹根；必须在 openFolders 中或为 null
  previewStyle: 'codex' | 'github' | 'vue' | 'notion' | 'feishu' | 'tailwind' | 'serif'   // 预览样式，默认 codex
  aiPanelMode: 'closed' | 'open' | 'rail'   // AI 面板状态，默认 closed
  aiPanelWidth: number                       // 320–560，默认 360
  aiModel: 'deepseek-flash' | 'deepseek-v4-pro'   // 默认 deepseek-flash
  aiIncludeContext: boolean                  // 发送时附带当前文档，默认 false
  aiContextWindow: 'auto' | '32k' | '64k' | '128k' | '256k' | '512k' | '1m'
                                             // 输入预算（对话历史 + 当前文档），默认 '128k'；auto = 模型上限
  aiMaxOutputTokens: number                  // 最大输出 token（含思考内容），1024–393216，默认 8192
  aiCustomCommands: AiCommand[]              // 用户自定义 AI 指令，默认 []；主进程清洗（见 docs/AI-PANEL-SPEC.md §3.11）
  aiReasoningEffort: 'none' | 'low' | 'high' | 'max'
                                             // 思考等级（Responses API reasoning.effort），默认 'high'；none = 关闭思考
  // ---- P1：启动 / 编辑器 / 预览偏好（统一设置页；全部有默认值，主进程 state-store.js 清洗）----
  restoreFoldersOnStartup: boolean           // 启动时恢复上次打开的文件夹，默认 true；关闭后从欢迎页 / 命令行参数开始
  startupMode: 'welcome' | 'last-file'       // 启动时打开欢迎页或上次编辑的文件（settings.lastFile），默认 'welcome'
  editorFont: 'mono' | 'system'              // 编辑器字体：等宽 / 系统 UI 字体（作用于编辑区与 AI 审阅层），默认 'mono'
  tabSize: 2 | 4                             // Tab 键与多行缩进的空格数，默认 2
  wordWrap: boolean                          // 编辑区自动换行，默认 true；关闭后 textarea 横向滚动，不改变文件内容
  previewSyncScroll: boolean                 // 编辑 / 预览同步滚动，默认 true
  previewWidth: 'comfortable' | 'wide' | 'full'   // 预览正文最大宽度 680px / 820px / 100%，默认 'comfortable'
  // ---- P2：应用级快捷键覆盖（只保存与默认值不同的项）----
  shortcuts: Record<string, string>          // actionId → combo；默认组合见 src/renderer/js/shortcuts.js，
                                             // 清洗规则见 src/main/settings-shortcuts.js（action 白名单 / 组合规范化 /
                                             // 保留键拒绝 / 冲突丢弃 / 默认值省略）；非法项被主进程丢弃
}

/** 用户自定义 AI 指令；内置指令由渲染层 ai-commands.js 提供，不入 Settings。清洗规则见 docs/AI-PANEL-SPEC.md §3.11 */
interface AiCommand {
  id: string                                  // /^[A-Za-z0-9_-]{1,40}$/，自定义指令不得以 "builtin:" 开头
  label: string                               // 1–24 字符
  prompt: string                              // 1–2000 字符
  scope: 'selection' | 'document' | 'none'    // 附带内容：发送时附带选区 / 当前文档 / 不附带
  apply: 'replace' | 'insert' | 'append' | 'document' | 'none'
                                              // 回答去向：replace 替换选区；insert 插入到光标（有选区时插到选区末尾）；
                                              // append 追加到文末；document 回答为完整新文（整篇替换）；none 仅回答、不写回。
                                              // 写回类（apply ≠ none）一律进入编辑区审阅态，由用户保留 / 撤销 / 重新生成
                                              // （>5000 行降级为 oversize 显式确认）；「scope = 附带内容；apply = 回答去向」
                                              // 两者独立，映射与前置条件见 docs/AI-PANEL-SPEC.md §3.12（resolveEditPlan）
}

window.api = {
  platform: 'win32' | 'darwin' | 'linux'
  versions: { electron: string, chrome: string, node: string }

  // ---- 启动与窗口 ----
  bootstrap(): Promise<Bootstrap>
  setDirty(dirty: boolean): void          // 主进程据此维护未保存状态；脏文档关闭时走自动保存流程（见 onCloseRequested），不再弹保存确认
  requestClose(): void                    // 保存完成后请求真正关闭窗口
  cancelClose(): void                     // 关闭前保存被取消/失败时解除关闭确认锁，允许再次关闭

  // ---- 原生对话框（主进程弹窗） ----
  openFolder(): Promise<{ canceled: boolean, path?: string }>
  openFile(): Promise<{ canceled: boolean, path?: string, content?: string, mtimeMs?: number, size?: number, version?: FileVersion, hasBom?: boolean, error?: string }>
  saveFileAs(suggestedPath?: string | null): Promise<{ canceled: boolean, path?: string }>
  confirmUnsaved(fileName: string): Promise<'save' | 'discard' | 'cancel'>
  confirmDelete(displayPath: string): Promise<boolean>
  confirmFileConflict(fileName: string): Promise<'overwrite' | 'reload' | 'save-as' | 'cancel'>   // 保存前发现磁盘版本变化
  confirmFileDeleted(fileName: string): Promise<'recreate' | 'save-as' | 'cancel'>                // 保存前发现文件被删除
  messageBox(opts: { type?: 'info'|'warning'|'error', message: string, detail?: string }): Promise<void>
  runMenuCommand(command:
    | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'
    | 'togglefullscreen' | 'toggleDevTools'
    | 'help:about' | 'help:shortcuts'
    | 'app:quit'
  ): Promise<{ ok: boolean }>   // 单条导航栏自绘菜单触发的原生命令

  // ---- 文件系统 ----
  listDir(dirPath: string): Promise<Result<{ path: string, entries: Entry[] }>>
  readFile(filePath: string): Promise<Result<{
    path: string, content: string, size: number, mtimeMs: number,
    version: FileVersion, hasBom: boolean
  }>>
  /**
   * 主进程唯一写入口（原子写 + 版本校验 + 每路径串行）。
   * - update：必须带 baseVersion；磁盘 hash 不一致返回 CONFLICT/changed，文件被删返回 CONFLICT/deleted
   * - create：目标已存在返回 EEXIST
   * - overwrite：用户明确确认覆盖（另存为），跳过版本校验
   */
  saveFile(input: {
    filePath: string
    content: string
    baseVersion?: FileVersion | null
    mode?: 'update' | 'create' | 'overwrite'
    encoding?: 'utf8' | 'utf8-bom'
    requestId?: string
  }): Promise<SaveResult>
  /** @deprecated 兼容旧调用；等价于 mode:'overwrite'，新代码请用 saveFile */
  writeFile(filePath: string, content: string): Promise<Result<{ path: string, size: number, mtimeMs: number }>>
  createFile(dirPath: string, name: string, content?: string): Promise<Result<{ path: string, name: string }>>
  createFolder(dirPath: string, name: string): Promise<Result<{ path: string, name: string }>>
  rename(targetPath: string, newName: string): Promise<Result<{ path: string, name: string }>>
  remove(targetPath: string): Promise<Result<{ path: string, trashed: boolean }>>   // 文件/空目录 -> 回收站；回收站不可用返回 TRASH_FAILED 且不删除
  pathInfo(targetPath: string): Promise<Result<{
    path: string, name: string, dir: string, dirName: string,
    exists: boolean, isDirectory: boolean, isMarkdown: boolean,
    ext: string, size: number, mtimeMs: number
  }>>
  setRoots(rootPaths: string[]): Promise<{ ok: true, watched: string[] }>   // 同步多根监听集合（多文件夹工作区），返回实际监听中的根
  /**
   * 粘贴 / 拖入的图片落盘：写到 dirPath/assets/ 下，文件名 paste-YYYYMMDD-HHMMSS-<sha256 前 6 位>.<ext>。
   * 目录白名单（`fs:save-image` 先经 `fsService.resolveSaveImageDir` 校验，再调 `saveImage`）：
   * - dirPath 为空 / 非字符串 / 非绝对路径 / 含 NUL → EINVAL；
   * - 当前没有已保存的活动文档（未命名 / 未打开文档）→ EACCES；
   * - dirPath 不是当前活动文档所在目录（含其它已打开根及其子目录；Windows 大小写不敏感比较）→ EACCES；
   * 参数 / 数据校验（`saveImage`）：
   * - mime 只接受 image/png|jpeg|gif|webp|svg+xml|bmp|avif（扩展名由 mime 决定，不信任调用方文件名），否则 UNSUPPORTED_IMAGE；
   * - base64 非字符串 / 空串（含仅空白）/ 非法 base64（字符集或长度非法）→ EINVAL；
   * - 解码前按 base64 长度估算 > 20 MB → IMAGE_TOO_LARGE（避免先分配解码缓冲）；解码后仍按 20 MB 上限校验；
   * - 同名（同秒 + 同内容）已存在视为成功，不覆盖；返回 relative 供插入 Markdown
   */
  saveImage(dirPath: string, mime: string, base64: string): Promise<Result<{ path: string, relative: string, size: number }>>

  // ---- Shell ----
  revealInExplorer(targetPath: string): Promise<void>
  openExternal(url: string): Promise<Result<{}>>       // 仅 http/https，其余忽略

  // ---- 设置与最近列表 ----
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  addRecent(kind: 'file' | 'folder', targetPath: string): Promise<void>
  clearRecent(kind: 'file' | 'folder' | 'all'): Promise<void>

  // ---- AI 助手（DeepSeek Responses API；Key 与网络仅主进程） ----
  ai: {
    bootstrap(): Promise<AiBootstrap>
    send(payload: {
      requestId: string
      model: 'deepseek-flash' | 'deepseek-v4-pro'
      messages: Array<{ role: 'user' | 'assistant', content: string }>
      context?: { fileName: string, content: string, kind?: 'selection' | 'document' }
                                                // 由主进程拼进 instructions，并按上下文窗口预算截断（见 §AI 生成参数）。
                                                // 渲染层决定附带什么：输入框有「引用 chip」（选中文本 →「添加到对话」）→ 选区
                                                // （kind=selection，fileName 形如「选中内容 · 示例.md」）；否则按「当前文档」开关决定是否带整篇；
                                                // kind 仅渲染层使用，主进程只取 fileName/content。
                                                // 写回类指令（apply ≠ none）由 ai-panel.requestEditText 按 contextScope 构造：
                                                // document → 整篇、selection → 选区、none → 不带（不回落 chip / 开关）。
                                                // 并发：主进程在任何 await 前同步占位 active，第二个并发 send 立即返回 BUSY；
                                                // 无 Key 时返回 NO_KEY（并清理占位）。
    }): Promise<{ ok: true } | { ok: false, error: AiError }>
    cancel(requestId: string): Promise<{ ok: true, cancelled: boolean }>
    setKey(key: string): Promise<{ ok: true, hasKey: true, maskedKey: string } | { ok: false, error: AiError }>
    clearKey(): Promise<{ ok: true, hasKey: false }>
    testConnection(): Promise<{ ok: true, latencyMs: number } | { ok: false, error: AiError }>
    listSessions(): Promise<{ ok: true, sessions: AiSessionSummary[] }>
    getSession(id: string): Promise<{ ok: true, session: AiSession } | { ok: false, error: AiError }>
    saveSession(session: AiSession): Promise<{ ok: true, session: AiSessionSummary } | { ok: false, error: AiError }>
                                                // v1.3 与实现对齐：返回保存后的摘要 { id, title, model, messageCount, updatedAt }
    deleteSession(id: string): Promise<{ ok: true, removed: boolean }>
    onEvent(cb: (payload: AiEvent) => void): () => void
  }

  interface AiBootstrap {
    ok: true
    provider: { id: 'deepseek', name: 'DeepSeek' }
    models: Array<{
      id: string, label: string, description: string, capabilities: string[],
      contextWindowTokens: number,             // 官方上下文上限：1048576（1M）
      maxOutputTokens: number                  // 官方单次输出上限：393216（384K）
    }>
    defaultModel: string
    settings: {
      model: string,
      panelMode: 'closed'|'open'|'rail',
      panelWidth: number,
      includeContext: boolean,
      contextWindow: Settings['aiContextWindow'],
      maxOutputTokens: number,
      reasoningEffort: Settings['aiReasoningEffort'],
    }
    hasKey: boolean
    maskedKey: string          // 形如 '••••••••abcd'；不含明文
  }

  interface AiError { code: string, message: string, retryable: boolean, status?: number, detail?: string }

  type AiEvent =
    | { requestId: string, type: 'started', meta?: {
        contextChars: number, truncated: boolean, droppedMessages: number, messageTruncated: boolean,
        windowTokens: number, maxOutputTokens: number, reasoningEffort: string, estimatedInputTokens: number,
      } }   // meta 仅含预算/裁剪统计，不含文档内容
    | { requestId: string, type: 'text_delta', delta: string }
    | { requestId: string, type: 'reasoning_delta', delta: string }
    | { requestId: string, type: 'completed', usage: { input: number, output: number, total: number }, durationMs: number }
    | { requestId: string, type: 'incomplete', usage: { input: number, output: number, total: number }, reason: string }
    | { requestId: string, type: 'cancelled' }
    | { requestId: string, type: 'failed', error: AiError }
  // AiSession / AiSessionSummary 结构见 docs/AI-PANEL-SPEC.md §3.6
  // 终态约定（v1.3）：
  // - 流在收到 completed / incomplete / failed 之前关闭（提前 EOF）→ failed，error.code='NETWORK'，
  //   message='连接提前结束，回答可能不完整，请重试'，retryable=true；已推送的 text_delta 保留。
  // - completed 才算成功；incomplete 表示回答被输出上限截断（不视为成功）。
  //   写回类指令（ai-agent / 审阅态）只在 completed 时写回；incomplete 不写回、不进入审阅，
  //   Agent 走失败提示（「回答被截断，未写回文档，请重试」）；普通聊天仍展示「回答被截断：<reason>」。
  // - 会话持久化 status 白名单：done | error | cancelled | incomplete；incomplete 消息连同
  //   incompleteReason 一并保留，恢复历史后截断提示不丢（见 docs/AI-PANEL-SPEC.md §3.6）。

  // ---- 事件（返回取消订阅函数） ----
  onMenuAction(cb: (action: MenuAction) => void): () => void
  onTreeChanged(cb: (rootPath: string) => void): () => void
  setActiveFile(targetPath: string | null): Promise<{ ok: true, watched: string | null }>
          // 当前打开文件监听：监听当前文件所在父目录（fs.watch(dir) + basename 过滤），
          // 原子替换 / 删除重建后仍有效；同一路径重复调用复用 watcher（每次保存成功后渲染层会再次调用）；
          // 切换 / 清空时关闭旧 watcher；150ms 防抖；事件后 stat + sha256，自写抑制 3s + 哈希去重，
          // inspect 结果用 epoch 丢弃过期（切换文档 / 关窗 / 重设监听）；父目录不可监听时降级为不监听并记录日志
  onFileChanged(cb: (payload: { path: string, kind: 'changed' | 'deleted', version: FileVersion | null }) => void): () => void
  onCloseRequested(cb: () => void): () => void
  onOpenPath(cb: (targetPath: string) => void): () => void   // 应用已运行时第二实例/系统「用 MoDex 打开」转发的文件或文件夹路径

  // ---- 纯工具（同步） ----
  toAssetUrl(absPath: string): string     // 本地图片 -> 'app://file/<encoded>'，可直接放 <img src>
  dirname(p: string): string
  basename(p: string): string
  joinPath(base: string, ...parts: string[]): string
  extname(p: string): string
}

type MenuAction =
  | 'file:new' | 'file:open' | 'file:open-folder'
  | 'file:save' | 'file:save-as' | 'file:close'
  | 'edit:find'
  | 'edit:undo' | 'edit:redo' | 'edit:select-all'
  | 'view:edit' | 'view:split' | 'view:preview' | 'view:live'
  | 'view:toggle-sidebar' | 'view:theme-toggle'
  | 'view:zoom-in' | 'view:zoom-out' | 'view:zoom-reset'
  | 'ai:toggle'
  | 'help:shortcuts' | 'help:about'
```

`onCloseRequested`：主进程在用户关闭窗口且文档有未保存修改（`setDirty(true)` 之后）时触发，**不再弹出保存询问**。
渲染层应自动保存当前文档（有路径静默写盘，未命名走另存为），成功后调用 `requestClose()` 关闭窗口；
保存失败/用户取消则调用 `cancelClose()`，窗口保持打开。

> 自动保存语义见 `docs/AUTOSAVE-SPEC.md`：切换文件/新建/关闭文档/关闭软件时都会自动保存；停止修改 10 秒也会静默保存一次；
> `confirmUnsaved` 仅保留给「删除当前文件」这一破坏性确认路径。

> 渲染进程崩溃：`webContents` 触发 `render-process-gone` 时，主进程置 `rendererGone`、清 `isDirty` 与关闭确认锁
> （含 30s 兜底计时器）并停止当前文件监听；此后窗口 `close` 直接放行，**不等待自动保存**（渲染层已不存在，
> 崩溃时未保存内容无法落盘）。`rendererGone` 在下次创建窗口 / 窗口关闭时重置。

### AI 生成参数（上下文窗口 / 最大输出 / 思考等级）

- 三个参数属于 `Settings`，在 `ai:send` 时由**主进程**读取并换算进 Responses 请求体；渲染层不随请求传这些值（防伪造，也保证重启后续用）。
- 官方口径（DeepSeek，`deepseek-flash` / `deepseek-v4-pro` 一致）：上下文 **1M** token、单次输出上限 **384K** token、思考模式默认开启且 `reasoning.effort` 默认 `high`（`none` 关闭思考）。
- 上下文窗口是**输入预算**（对话历史 + 当前文档），不是固定的模型参数；当估算输入超出预算时，主进程按「文档最多占可用输入预算的 50%、历史消息从最旧开始丢弃、至少保留最后一条」裁剪，token 估算采用官方比例（中文 0.6 token/字、英文等 0.3 token/字符）。细节见 `docs/AI-PANEL-SPEC.md` §3.10。

### AI 写回语义与审阅态（渲染层内部 + 主进程事件终态，v1.3）

- 指令 **`scope` = 附带内容、`apply` = 回答去向**。`resolveEditPlan(command, { hasSelection, hasDocument })`
  （`src/renderer/js/ai-commands.js` 纯函数）统一给出 `mode / contextScope / requiresSelection / requiresDocument` 与可用性：
  `apply=replace` 需选区；写回类（`apply ≠ none`）需文档；`scope=selection`（以及 replace / scope=none 强制选区）需选区；
  `apply=document` 上下文强制整篇、不要求选区。`commandAvailability` 复用同一结果。
- 写回类统一进入编辑区审阅态 `#ai-review-layer`（保留 / 撤销 / 重新生成）：
  - `mode=replace`：以选区为原文，keep 调 `applyAiResult('replace', text, 选区 target)`；
  - `mode=insert | append | document`：以整篇文档为原文，回答经 `appendDocument` / `insertDocument` 合成后，
    keep 调 `applyAiResult('document', text, { path })`。`app.js` 的 `applyAiResult` 契约不变
    （仍支持 `insert | append | replace | document`，审阅态只用 `replace` 与 `document`）。
- 预览选区写回：`preview-source-map.js` 把预览 DOM 选区映射为 Markdown 源码 `{start,end,text}`；`runCommand` 在切回分栏前快照文档/选区并传给 `aiAgent.edit`，`redo` 复用快照。映射失败时 `replace` 与带选区 `insert` 禁用/执行前拒绝，不切视图、不发请求、不复用旧 textarea 选区。不新增 `window.api` 通道。
- 空回答（剥壳后为空白）不进入审阅、不写回；`diffLines` 返回 `null`（任一侧 >5000 行）进入 `oversize` 状态，
  只有用户点「直接替换」才写回；`incomplete` / `cancelled` / `failed` 均不写回（`incomplete` 的 Agent 结算见上）。
- 审阅态不新增 `window.api` 通道；它由既有 `ai:send` / `ai:event` 终态驱动。细节与 e2e 选择器见 `docs/AI-PANEL-SPEC.md` §3.12。

## 3. 按钮 → 动作（渲染层内部动作名，供 e2e 钩子与菜单共用）

`file:new` 新建文档（内存未命名缓冲）、`file:open` 打开文件、`file:open-folder` 添加文件夹（多根）、
`file:save` 保存、`file:save-as` 另存为、`file:close` 关闭当前文档、
`edit:find` 查找、`edit:undo|redo|select-all` 编辑命令、`view:edit|split|preview|live` 切换视图、`view:toggle-sidebar` 侧栏显隐、
`view:theme-toggle` 浅色/深色切换、`view:zoom-in|out|reset` 字号、
`app:settings` 打开设置页（工具栏齿轮 `data-action="open-settings"` 映射；帮助菜单的快捷键/关于分别为 `app:settings-shortcuts` / `app:settings-about`）。

> 工具栏精简后（见 `docs/MULTI-FOLDER-SPEC.md`），`file:new/open/open-folder/save/save-as` 只保留在应用菜单、
> 全局快捷键、欢迎页与右键菜单中；工具栏保留 `toggle-sidebar`、三个视图入口、`theme-toggle` 与 `open-settings`
> （对应渲染层动作 `app:settings`），另有 AI 面板入口 `data-ai-toggle`（不计入 `data-action`）。
> 工具栏现共 **6 个 `[data-action]`**：`toggle-sidebar` / `view-edit|split|preview` / `theme-toggle` / `open-settings`；
> 实时渲染模式下三态视图入口 `#view-switch` 隐藏（设置页 / 视图菜单 / `Ctrl+1~4` 切换）。
> 原生菜单栏已隐藏并合并为单条导航栏（见 `docs/APP-MENUBAR-SPEC.md`）：四个菜单入口在渲染层自绘
> （`data-app-menu="file|edit|view|help"`），role 类动作通过 `api.runMenuCommand(command)` 调用主进程。
> `onTreeChanged(rootPath)` 在多根下携带**发生变更的那个根**；主进程按「变更路径所属根」精确通知。

### 设置页（渲染层内部界面，v1.1+）

- 设置页是**渲染层内部界面**，不新增 `window.api`；继续沿用既有 `api.bootstrap().settings` /
  `api.saveSettings(patch)` 与 `api.ai.*`；P1 新增的 7 个偏好字段与 P2 的 `shortcuts` 见 §2 `Settings`
  （主进程 `state-store.js` 清洗；`Bootstrap.paths.userData` 供「关于与数据」展示数据目录）。
- 入口：工具栏最右设置齿轮（`data-action="open-settings"` → 渲染层动作 `app:settings`）、全局 `app:settings`（默认 `Ctrl+,`，可在设置页改绑；开/关），
  帮助菜单「设置…」（`app:settings`）/「键盘快捷键」（`app:settings-shortcuts`）/「关于 MoDex」（`app:settings-about`）；
  AI 面板 header 齿轮与「管理指令…」深链到 `#settings` 的 `ai` / `ai-commands` 分区。
- DOM：根节点 `#settings`（遮罩 + 面板），分区 `[data-settings-page="general|editor|preview|ai|shortcuts|about|ai-commands"]`，
  设置行 `[data-settings-row]`；旧 AI 设置/指令弹窗 `#ai-settings` / `#ai-commands` 的 DOM 与打开逻辑已删除，
  e2e 选择器相应迁移到 `#settings …`。
- `MenuAction` 与 `runMenuCommand` 契约**保持不变**；原生 `help:shortcuts` / `help:about` 命令仍在主进程保留为
  兼容兜底，但界面入口已指向设置页对应分区（见 `docs/APP-MENUBAR-SPEC.md` §2）。
- **应用级快捷键由默认表 + 覆盖映射驱动**：`src/renderer/js/shortcuts.js` 提供 17 个应用级动作的默认组合
  （`SHORTCUT_ACTIONS` / `resolveShortcuts`）、事件 → 组合（`comboFromEvent`）与冲突检测；实际按键 =
  默认表 + `settings.shortcuts` 覆盖（`resolveShortcutAction`），渲染层不再硬编码 switch。`app:settings` 也是其中一项
  （默认 `Ctrl+,` 打开 / 关闭设置页，可在设置页修改；设置页内按 `isSettingsShortcutPassthrough` / `isShortcutAllowedInSettings` 只放行该动作）。编辑器内置键位（Ctrl+Z / Y / X / C / V / A / B / I / K、Ctrl+`、Tab、
  Enter 等）由 editor.js 处理，为保留键、不可覆盖。
- **设置备份**：导出 / 导入是渲染层功能（`src/renderer/js/settings-backup.js` 纯函数，入口在设置页「关于与数据」），
  导入仍走既有 `api.saveSettings(patch)`，由主进程按本契约清洗并即时应用。备份只含可移植偏好（外观 / 编辑器 / 预览 /
  AI 生成参数 / 快捷键 / 自定义指令），**不会写入 API Key、会话、最近列表、已打开文件夹与窗口位置**。

## 4. 安全性约束

- 渲染进程：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: false`（仅 preload 用 Node）。
- 页面通过自定义协议 `app://bundle/...` 加载（支持 ES Module），**不要使用 `file://`**。
- CSP：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' app: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`。
- 所有 `ipcMain.handle/on` 通道都会校验来源：只接受主窗口 `webContents` 且 `senderFrame.url` 以 `app://bundle/` 开头的调用，其余返回 `EACCES`。
- `app://file/` 图片响应带 `CSP: default-src 'none'`，SVG 等图片内不允许执行脚本或加载子资源。
- Markdown 渲染必须 `html: false`（禁止原始 HTML），预览 `innerHTML` 只接受 markdown-it 输出。
- 预览中的链接：`http/https` → `api.openExternal`；`#锚点` → 预览内滚动；相对 `.md` 链接 → 应用内打开（解析失败则提示）。
- 预览中的图片：相对/本地路径 → `api.toAssetUrl(绝对路径)`；`http/https` 图片不自动加载（离线应用），显示为链接占位。
- 粘贴/拖入图片（`saveImage`）只允许写入当前活动文档所在目录的 `assets/`：无活动文档、其它已打开根或其子目录一律 EACCES；
  目录非法 EINVAL，base64 与 20 MB 上限校验见 §2 `saveImage` 注释。
- 保存冲突：所有写盘由主进程 `saveFile` 统一执行（内容哈希版本 + 每路径串行 + 临时文件 fsync + rename）。
  磁盘版本不一致时返回 `CONFLICT`：`changed` → 「覆盖保存 / 重新加载 / 另存为… / 取消」；
  `deleted` → 「重新创建 / 另存为… / 取消」。只有用户明确选择覆盖/重建才写入，其余不写盘。
- 当前文件被外部修改/删除：主进程监听当前文件所在父目录（`fs.watch(dir)` 按 basename 过滤，原子替换 / 删除重建后仍有效；
  同路径复用 watcher），哈希去重后推 `onFileChanged`；渲染层在文档干净时自动重载，
  脏时显示非阻塞提示条（重新加载 / 保留我的修改 / 另存为…；被删除时提供重新创建）。
- 应用已运行时再次「用 MoDex 打开」文件/文件夹：主进程 `second-instance` 解析参数后通过 `onOpenPath` 转发路径。
