# MoDex 渲染层开发规格

> 视觉与样式以 `docs/CODEX-UI-DESIGN.md`（Codex 风格设计规范）为准；本文件保留 DOM 契约、交互行为与 `__qm` 钩子等非视觉约定。
> **多文件夹工作区与工具栏精简的最新约定以 `docs/MULTI-FOLDER-SPEC.md` 为准**（多根侧栏、根行 DOM、`setRoots`、
> `__qm` 的 `rootFolders/activeFolder`；工具栏 5 个操作按钮已删除）；本文件中单根侧栏与工具栏按钮的描述已被其替代。
> 工具栏 `[data-action]` 在 v1.1 统一设置页后为 **6 个**（`toggle-sidebar` / `view-edit|split|preview` / `theme-toggle` /
> `open-settings`，设置齿轮为新增；`data-ai-toggle` 不计入；见 `docs/APP-MENUBAR-SPEC.md` §5）。
> **单条导航栏（原生菜单合并进工具栏）的最新约定以 `docs/APP-MENUBAR-SPEC.md` 为准**（`data-app-menu`、`#app-menu`、
> `api.runMenuCommand`、原生菜单栏隐藏）。
> **自动保存（切换文件 / 关闭软件）的最新约定以 `docs/AUTOSAVE-SPEC.md` 为准**（`autoSaveBeforeLeave`、
> 关闭流程不再询问、`confirmUnsaved` 仅用于删除当前文件）。
> **预览样式选择（7 套内置样式）的最新约定以 `docs/PREVIEW-STYLE-SPEC.md` 为准**（Settings.previewStyle、
> 视图 → 预览样式 二级菜单、`#app[data-preview-style]`、`__qm.setPreviewStyle`）。
> **AI 对话面板（右侧 dock）的最新约定以 `docs/AI-PANEL-SPEC.md` 为准**（`window.api.ai`、面板 DOM id、
> 流式事件、上下文、历史会话；Key 只在主进程；AI 设置与指令管理界面见设置页 AI 分区）。
> **统一设置页（6 分区 + AI 指令子页）的最新约定以 `docs/SETTINGS-PROPOSAL.md` 为准**（`#settings`、
> `data-settings-page`、`data-settings-row`、`Ctrl+,`、渲染层动作 `app:settings`；旧 `#ai-settings` / `#ai-commands`
> 弹窗已退役，其 DOM 与打开逻辑删除、e2e 选择器迁移到 `#settings …`）。

渲染层是纯前端（ES Modules + 原生 DOM），运行时零构建；第三方库以离线产物形式内置：
- `src/renderer/vendor/markdown-it.min.js`（UMD，暴露全局 `window.markdownit`）；
- `src/renderer/vendor/live-editor.bundle.js`（实时渲染编辑器的 CodeMirror 6 离线 ESM 打包产物，
  由 `npm run build:live` 从 `src/renderer/live/` 生成并提交；CI 用 `npm run check:live` 校验源码与产物一致）。
开发依赖只用于生成该 bundle，不随安装包携带 node_modules。
接口只通过 `window.api`（见 `docs/CONTRACTS.md`）。

## 1. 交付文件（所有权：renderer-dev）

```
src/renderer/index.html
src/renderer/styles.css
src/renderer/js/app.js        # 启动、状态、动作分发、快捷键、未保存流程、toast、设置持久化
src/renderer/js/tree.js       # 文件树渲染、展开折叠、右键菜单、行内新建/重命名
src/renderer/js/editor.js     # textarea 编辑器增强、光标/字数统计、滚动同步（查找栏已迁移到 find-bar.js）
src/renderer/js/preview.js    # markdown 渲染、链接/图片处理、滚动同步、锚点
src/renderer/js/preview-source-map.js # 预览 DOM ↔ Markdown 源码偏移映射、选区换算（预览AI写回）
src/renderer/js/markdown.js   # markdown-it 配置、任务列表、标题 id、代码块语言标签
src/renderer/js/util.js       # DOM 助手、debounce、路径小工具（纯函数）、格式化
src/renderer/js/icons.js      # 内联 SVG 图标字符串（含设置页新增的 pencil/eye/keyboard/external/chevronLeft）
src/renderer/js/settings.js   # 统一设置页控制器：分区导航、搜索、控件绑定、AI Key/参数/指令子页、快捷键与关于
src/renderer/js/shortcuts.js  # 应用级快捷键默认表 / 事件→组合 / 覆盖合并 / 冲突检测 / 录制辅助（纯函数，可单测）
src/renderer/js/settings-backup.js # 设置备份导入导出纯函数（字段白名单、格式兼容、导入清洗；不含 Key/会话）
src/renderer/js/ai-panel.js   # AI 面板三态、流式消息、历史会话（设置入口深链到设置页）
src/renderer/js/ai-agent.js   # AI 编辑审阅态：编辑区原位行级 diff、逐块勾选、保留 / 撤销 / 重新生成
src/renderer/js/ai-apply.js   # AI 写回纯函数：hunk 应用、替换 / 追加 / 插入文本合成、截断与审阅状态判定
src/renderer/js/ai-commands.js # AI 指令定义与纯函数：内置 / 自定义指令、作用域与去向、回答清理
src/renderer/js/ai-options.js # AI 生成参数常量（主进程 ai-options 的镜像，契约测试对齐）
src/renderer/js/diff.js       # 行级 diff 纯函数（hunks / 上下文行 / 5000 行上限）
src/renderer/js/session-snapshot.js # AI 会话快照纯函数（持久化字段白名单、剔除流式中间态）
src/renderer/js/load-guard.js # 并发打开文档的请求令牌（纯逻辑，可单测）
src/renderer/js/editor-plans.js # Tab 缩进 / 列表续写 / 查找匹配纯函数（textarea 与 live 共用）
src/renderer/js/editor-proxy.js # 当前活动编辑器的统一接口（textarea / live 分发）
src/renderer/js/find-bar.js     # 共享查找栏（计数 / 循环 / 选中，两种编辑器共用）
src/renderer/js/markdown-images.js # 预览与实时块共用的图片路径解析 / 占位 / 安全处理
src/renderer/live/entry.js      # 实时渲染编辑器（CM6）：块渲染 Widget、输入事件、查找定位、撤销重做
src/renderer/live/blocks.js     # 实时块切分 / 活动块判定（纯函数）
src/renderer/vendor/live-editor.bundle.js # 实时渲染编辑器离线 bundle（生成产物，提交）
```

不要修改 `index.html`、`styles.css`、`js/**`、`live/**` 之外的前端文件。新增运行时 npm 依赖仍禁止；
CM6 / esbuild 只作为开发依赖用于生成 `vendor/live-editor.bundle.js`。

## 2. 页面骨架与必需 DOM id

页面加载方式：`app://bundle/index.html`（自定义协议），脚本用 `<script type="module" src="js/app.js"></script>`。
markdown-it 在 module 之前以普通 `<script src="vendor/markdown-it.min.js"></script>` 引入。
**不允许内联 `<script>`、不允许内联 `on*` 事件属性**（CSP 限制），全部用 `addEventListener`。

```html
<div id="app" data-theme="light" data-view="split">
  <header id="toolbar">
    <div class="tb-group tb-brand"><span class="brand-mark"><!-- M 标记 SVG --></span><span class="brand-name">MoDex</span></div>
    <button data-action="toggle-sidebar" title="显示/隐藏侧栏 (Ctrl+Shift+E)" aria-label="切换侧栏">…</button>
    <div class="tb-group tb-menubar" role="group" aria-label="应用菜单">
      <button data-app-menu="file">文件</button>
      <button data-app-menu="edit">编辑</button>
      <button data-app-menu="view">视图</button>
      <button data-app-menu="help">帮助</button>
    </div>
    <div class="tb-spacer"></div>
    <div class="tb-group" id="view-switch">
      <button data-action="view-edit">编辑</button>
      <button data-action="view-split">分栏</button>
      <button data-action="view-preview">预览</button>
    </div>
    <button data-action="theme-toggle" title="切换主题 (Ctrl+Shift+T)">…</button>
    <button id="ai-toggle" data-ai-toggle title="AI 写作助手 (Ctrl+Shift+A)">…</button>
    <button id="settings-toggle" data-action="open-settings" title="设置 (Ctrl+,)">…</button>
  </header>

  <aside id="sidebar">
    <div id="sidebar-head">
      <span id="sidebar-title">文件夹</span>
      <div class="sidebar-actions">
        <button data-action="open-folder" title="添加文件夹">＋</button>
        <button data-action="refresh-tree" title="刷新全部">↻</button>
      </div>
    </div>
    <!-- 多根侧栏：根行（data-root="true"）与平铺子节点见 docs/MULTI-FOLDER-SPEC.md -->
    <div id="tree-scroll" hidden><ul id="tree" role="tree"></ul></div>
    <div id="sidebar-empty">尚未打开文件夹<br><button data-action="open-folder">添加文件夹</button></div>
    <div id="sidebar-foot"><span id="sidebar-root"></span></div>
  </aside>

  <div id="sidebar-resizer" role="separator" aria-orientation="vertical"></div>

  <main id="main">
    <div id="file-change-bar" hidden>… 重新加载 / 保留我的修改 / 重新创建 / 另存为… / 关闭 …</div>
    <div id="doc-head">
      <span id="doc-title">未命名.md</span>
      <span id="doc-dir"></span>
      <span id="doc-dirty" title="有未保存修改">●</span>
    </div>
    <div id="panes">
      <section id="editor-pane">
        <textarea id="editor" spellcheck="false" wrap="soft" aria-label="Markdown 编辑器"></textarea>
        <div id="live-editor" aria-label="Markdown 实时渲染编辑区"></div>
        <div id="ai-review-layer" class="ai-review" hidden></div>
      </section>
      <div id="pane-resizer" role="separator"></div>
      <section id="preview-pane">
        <article id="preview" class="markdown-body"></article>
      </section>
    </div>
    <div id="welcome"> … 欢迎页（无打开文档时显示）… </div>
  </main>

  <div id="findbar" hidden>
    <input id="find-input" type="text" placeholder="查找…" aria-label="查找">
    <span id="find-count">0/0</span>
    <button data-find="prev">上一个</button><button data-find="next">下一个</button>
    <button data-find="close">关闭</button>
  </div>

  <footer id="statusbar">
    <span id="status-path">就绪</span>
    <span id="status-spacer"></span>
    <span id="status-position">行 1, 列 1</span>
    <span id="status-words">0 字</span>
    <span id="status-save">已保存</span>
    <span id="status-mode">分栏</span>
  </footer>

  <div id="settings" class="settings" hidden>
    <!-- 统一设置页：遮罩 + 面板（左 208px 分区导航 / 右 标题 + 滚动内容 + 底栏） -->
    <div class="settings-scrim" data-settings-close></div>
    <section class="settings-panel" role="dialog" aria-modal="true">
      <aside class="settings-nav">
        <button class="settings-nav-item" data-settings-nav="general">通用</button>
        … editor / preview / ai / shortcuts / about …
      </aside>
      <div class="settings-main">
        <header class="settings-head">…<h1 id="settings-title">…</h1>…</header>
        <div class="settings-scroll" id="settings-scroll">
          <div id="settings-search-results" hidden>…</div>
          <div class="settings-page" data-settings-page="general">
            <div class="settings-row" data-settings-row="theme">…</div>
            …
          </div>
          … editor / preview / ai / shortcuts / about …
          <div class="settings-page" data-settings-page="ai-commands" data-settings-subpage="true">…</div>
        </div>
        <footer class="settings-foot">…<button id="settings-done">完成</button></footer>
      </div>
    </section>
  </div>

  <div id="toasts" aria-live="polite"></div>
  <ul id="context-menu" hidden></ul>
</div>
```

要求：
- `#welcome` 无文档时铺满编辑区，含品牌区、三个主按钮（新建文档/打开文件/打开文件夹）和「最近打开」列表（文件/文件夹，带清空按钮）。
- **e2e 会用到的稳定选择器（必须遵守）**：
  - 文件树节点：`ul#tree > li.tree-item[data-path][data-type="file"|"dir"]`，每行包裹 `.tree-row`；展开状态加 `data-expanded="true"`。
  - 右键菜单项：`#context-menu li[data-menu-action]`，菜单打开时移除 `hidden` 属性。
  - 欢迎页最近项：`#welcome [data-recent-path]`。
  - 视图切换后 `#app` 的 `data-view` 必须同步为 `edit|split|preview|live`，主题切换后 `#app` 的 `data-theme` 必须同步为 `light|dark`。
  - 设置页：`#settings`（打开时移除 `hidden`，关闭时加回）、`#settings .settings-nav-item[data-settings-nav]`（6 项）、
    `.settings-page[data-settings-page="general|editor|preview|ai|shortcuts|about|ai-commands"]`（当前页 `.is-active`，
    其余带 `hidden`；`ai-commands` 为子页）、`.settings-row[data-settings-row]`、`#settings-search-input` 与
    `#settings-search-results .settings-search-result`。AI 设置/指令弹窗旧选择器（`#ai-settings`、`#ai-commands`）
    已随旧 DOM 移除，e2e 断言全部迁移到 `#settings …`。
  - 隐藏一个面板用 `display:none`（e2e 断言 `getComputedStyle(...).display === 'none'`）。
  - 设置页 P1/P2 控件（e2e 稳定选择器）：`#settings-restore-folders`、`#settings-startup-mode`、
    `#settings-editor-font`（按钮 `[data-editor-font="mono|system"]`）、`#settings-tab-size`（按钮 `[data-tab-size="2|4"]`）、
    `#settings-word-wrap`、`#settings-preview-sync`、`#settings-preview-width`、`#settings-shortcut-groups`
    （分组容器；行 `[data-shortcut-id]`、录制按钮 `[data-shortcut-record]`、行内恢复 `[data-shortcut-reset]`）、
    `#settings-shortcuts-reset-all`、`#settings-shortcuts-status`、`#settings-userdata-path`、`#settings-open-userdata`、
    `#settings-clear-recent`、`#settings-export-backup`、`#settings-import-file`、`#settings-import-backup`、
    `#settings-import-paste`、`#settings-backup-status`。
  - 设置应用后 `#app` 的 `data-editor-font` 必须同步为 `mono|system`（系统字体同时作用于编辑区与审阅层）、
    `data-word-wrap` 为 `on|off`；预览正文最大宽度由 CSS 变量 `--preview-max-width` 控制（`comfortable` 680px /
    `wide` 820px / `full` 100%）。
- 布局：`#app` 为 grid（工具栏行 / 主区 / 状态栏行），主区内 `sidebar | resizer | main`，`#panes` 在 split 下为 `1fr auto 1fr`，edit 模式隐藏 preview，preview 模式隐藏 editor；`live` 为单栏（隐藏 preview 与 resizer、隐藏 textarea、显示 `#live-editor`）。
- 实时渲染模式下隐藏工具栏 `#view-switch`（编辑 / 分栏 / 预览三态切换）；通过设置页「默认视图」、视图应用菜单或 `Ctrl+1/2/3/4` 切换。设置页的视图选项为 编辑 / 分栏 / 预览 / 实时渲染。
- 侧栏可拖拽改宽（180–520px），分栏可拖拽调比例（25%–75%），尺寸持久化到 settings（`sidebarWidth` 已有，分栏比例可放 localStorage）。
- 所有按钮用 `data-action` 统一委托（`app.js` 里一个 click listener）。

## 3. 视觉设计（截图会被人工验收）

- 浅色：背景 `#fafaf8`、面板 `#ffffff`、正文 `#1b1b19`、次要 `#6f6f69`、边框 `#e7e6e0`、强调色 `#4a6b8a`。
- 深色：背景 `#0e0e0f`、面板 `#141415`、正文 `#ececea`、次要 `#8e8e88`、边框 `#252527`、强调色 `#8fb0cf`。
- 用 CSS 变量实现两套主题（`#app[data-theme="dark"]` 覆盖），`system` 用 `prefers-color-scheme` 解析后写到 data-theme。
- 工具栏 40px 高、状态栏 24px，按钮 hover/active/focus-visible 状态完整，禁用态半透明。
- 编辑器：默认等宽字体 `"Cascadia Code", "JetBrains Mono", Consolas, "Courier New", monospace`；`settings.editorFont='system'` 时
  `#app[data-editor-font="system"]` 切换为系统 UI 字体（编辑区与 AI 审阅层同时生效），行高 1.65，字号来自 settings.fontSize，
  自动换行由 `settings.wordWrap` 控制（`#app[data-word-wrap="off"]` + `textarea.wrap="off"` 横向滚动），右侧留白，选中底色使用强调色 18% 透明。
- 预览排版要精致：标题层级、行内代码底色、代码块圆角+语言标签、表格斑马纹、引用左侧色条、任务列表复选框、hr、图片最大宽度 100%、链接强调色、段落间距 0.9em。
- 空状态、加载态、错误 toast（右下角、3 秒消失、可堆叠，success/error 两种颜色）。
- 窗口最小 900×600 时不出现横向滚动条；各面板独立滚动。
- 无外部字体/图片资源（离线可用），图标全部内联 SVG。

## 4. 交互行为

### 文档生命周期
- 启动：`api.bootstrap()` → 应用 settings（主题/视图/字号/侧栏/编辑器字体/自动换行/预览同步与宽度等）、最近列表；
  启动根由纯函数 `resolveStartupRoots(settings, initial.root)` 决定：`restoreFoldersOnStartup !== false` 且 `settings.openFolders`
  非空 → 恢复这些根（`activeFolder` 激活，不在列表则回落第一个）；否则若命令行 `initial.root` 存在 → 只打开该目录
  （打开失败时清空运行时根）；否则**清空运行时根 / 监听 / 侧栏状态，但保留 `settings.openFolders` 持久值**
  （用户之后重新开启「启动时恢复上次文件夹」仍可恢复）。`initial.file` 优先，否则 `startupMode === 'last-file'` 时打开
  `settings.lastFile`；`settings.lastFolder` 只用于填充最近列表与默认保存目录，不单独自动打开。
- 新建文档：内存缓冲，`path=null`、`name=未命名.md`、内容为空模板（`# 未命名\n\n` 可选空），标记 dirty 但尚未写盘；首次保存走 `saveFileAs`。
- 打开文件：`api.openFile()` 或点击树节点 → 先 `autoSaveBeforeLeave`（当前文档 dirty 时有路径静默写盘、未命名走另存为，失败/取消则中止打开）→ 成功则显示内容并重置 dirty。
- 保存：有 path → `api.saveFile({ filePath, content, baseVersion, mode:'update', encoding: doc.encoding || 'utf8' })`；无 path → `saveFileAs` 后以 `mode:'overwrite'` 写入。主进程做版本校验与原子写；成功后更新 `baseVersion`、dirty=false、toast「已保存」、`api.setDirty(false)`、`api.addRecent('file', path)`。`doc.encoding` 由读取时的 `hasBom` 决定（见 `app.js:806`），保存回写原 BOM。
- 另存为：`saveFileAs(当前 path 或 最近目录/未命名.md)` → `api.saveFile({ mode:'overwrite', encoding })` → 当前文档切换到新路径并保留 BOM 编码。
- 关闭文档（菜单 `file:close`）：`autoSaveBeforeLeave` 成功后清空编辑区并显示欢迎页（不再弹保存询问）。
- 未保存状态：内容变化即 dirty=true；`api.setDirty(true/false)` 同步主进程；标题变 `● 文件名 — MoDex`。
- 窗口关闭：主进程 `isDirty` 时发 `onCloseRequested`；渲染层自动保存成功后 `api.requestClose()`，失败/取消则 `api.cancelClose()` 保持窗口。**不再弹「保存/不保存/取消」**。渲染进程崩溃（`render-process-gone`）时主进程直接放行关窗、不等待自动保存（见 `docs/CONTRACTS.md` 与 `docs/AUTOSAVE-SPEC.md` §1.2）。
- 自动保存：切换文件 / 新建 / 关闭文档 / 关闭软件统一走 `autoSaveBeforeLeave`；另有空闲自动保存（停止修改 10 秒后静默写盘，未命名文档只提示一次，见 `docs/AUTOSAVE-SPEC.md` §1.1b）。`settings.autoSave` 仅为兼容旧配置保留（默认 false、无 UI），不再影响任何自动保存行为。
- 外部变更：`api.setActiveFile(path)` 让主进程监听当前文件所在父目录（basename 过滤；同路径复用 watcher）。渲染层收到
  `onFileChanged` 后按纯函数 `resolveExternalChangeAction` 决策：
  - 事件版本哈希等于 `doc.baseVersion.hash` 或命中 `selfWrittenHashes`（自身保存写出的最近 20 个版本，含保存链中间轮次）→ 忽略；
  - 其余情况：干净文档自动重载（toast「已重新加载磁盘上的修改」）；脏文档显示顶部提示条（重新加载 / 保留我的修改 / 另存为… / 关闭提示条）；被删除时显示「此文件已从磁盘删除」（重新创建 / 另存为… / 关闭提示条）；
  - **保存链期间**收到的外部事件暂存到 `pendingFileChange`（记录序号），保存链结束后 `replayPendingFileChange` 重放；重放 `deleted` 时先用 `api.pathInfo` 复核：文件仍存在则按「已修改（无版本）」处理（干净重载 / 脏提示条），避免误报删除；复核期间又起保存链则留待下一轮重放；
  - 切换 / 强制重载文档、关闭文档、另存为换路径时清空 pending；冲突解决（覆盖 / 重建 / 另存为）成功后清掉解决前已存在的 pending 并隐藏旧提示条，解决期间新到的事件（序号变化）保留重放。
  每次保存成功、切换 / 打开 / 关闭文档后会重新调用 `setActiveFile`（同路径复用父目录 watcher）。

### 文件树
- 数据：`api.listDir(dir)` 递归按需展开（点击目录时仅加载该层，缓存展开状态）。
- 行渲染：缩进按层级 14px，目录有 ▸/▾ 箭头，`.md` 文件显示 md 角标；当前打开文件高亮。
- 新建文件/文件夹：根行 `＋` 直接对根新建文件，根行右键菜单 / `···` 提供新建文件、新建文件夹（嵌套目录右键菜单同样提供）；若选中目录则建在其中，否则建在根目录；行内输入框（Enter 确认 / Esc 取消 / 失焦取消），创建成功自动刷新并打开新文件（新建文件时）。
- 右键菜单：新建文件、新建文件夹、重命名、删除、在资源管理器中显示、复制路径（`navigator.clipboard` 不可用时用隐藏 input 兜底）。
- 重命名：行内编辑，扩展名可改；成功刷新并同步当前文档路径。
- 删除：`api.confirmDelete` → `api.remove`（移入系统回收站）；回收站不可用时返回 `TRASH_FAILED` 且**文件保留**，失败 toast 显示 `error`。若删的是当前文档，先确认未保存，然后回到欢迎页。
- 刷新：重新加载已展开节点；`api.onTreeChanged(root)` 事件后 300ms 防抖刷新。
- 拖放：把 .md/.markdown 文件拖到窗口空白处打开（额外加分，可后置）。

### 编辑器
- 输入 → 120ms 防抖更新预览 + 字数统计。
- Tab 插入 `settings.tabSize` 个空格（默认 2，可设 4）；多行选区 Tab / Shift+Tab 按行缩进 / 反缩进（保持选区与光标偏移，Shift+Tab 无缩进可删时不改内容）。Enter 自动续写列表前缀（`- ` `* ` `+ ` `1. ` `> `、任务列表 `- [ ] `）与有序列表递增；**空列表项 Enter 退出列表（只保留缩进）**；代码块内 Enter 不续写。上述 Tab / Shift+Tab / 空列表项退出均走 `execCommand('insertText')` 的可撤销写入（Ctrl+Z 一次回退），失败时回退 `setRangeText`。
- 快捷键（textarea 聚焦时，编辑器内置键位，不可在设置页覆盖）：Ctrl+B `**选区**`、Ctrl+I `*选区*`、Ctrl+K `[选区](url)`、Ctrl+` 行内代码、Ctrl+F 查找栏、Esc 关闭查找栏；Ctrl+Z / Y / X / C / V / A 走原生编辑行为。
- 查找：输入即时统计 `n/m`，Enter/下一个、Shift+Enter/上一个，循环；命中通过共享查找栏选中并滚动到可见（textarea 用 `setSelectionRange`，实时编辑器用 CM6 selection + `scrollIntoView`）。不实现替换。查找栏状态由 `js/find-bar.js` 持有，两种编辑器共用。
- 状态栏：`行 x, 列 y`、字数（中文字符按 1 字，英文按空白分词）、`已保存/未保存`、当前视图名。
- 滚动同步（split 模式）：按比例双向同步，用 `isProgrammatic` 标志防止回环；preview 模式不同步；受 `settings.previewSyncScroll` 控制（默认开，设置页「预览 › 阅读」可关闭）。
- 字号：Ctrl+= / Ctrl+- / Ctrl+0 调整并持久化（默认组合，可在设置页改）。
- 点击「打开文件」/「新建文档」时 tab 焦点回到编辑器。

### 实时渲染（live 视图）
- 以 CodeMirror 6 为编辑内核；`state.doc` 的 Markdown 源码是唯一事实源，渲染只是视图层（Decorations / Widgets），不改变保存内容、版本哈希与 AI 写回偏移。
- 块级实时渲染：按 markdown-it 顶层 token 的 `map` 切分块；光标 / 选区所在块显示 Markdown 源码，其余块用 `Decoration.replace({ block: true })` 替换为渲染后的 `.live-block.markdown-body` Widget。按 Enter 离开 `# 标题` 后标题块即渲染为 `<h1>标题</h1>`；点击已渲染块把选区移到该块并回到源码编辑。
- 块渲染用全文档 token 流 + 同一个 env（保证引用式链接等跨块语义），图片处理复用 `markdown-images.js`；样式复用当前 7 套预览样式（Widget 外层加 `.markdown-body`，另补实时块专用的字体 / 字号作用域），受主题切换影响。
- 工具栏编辑键位在 live 聚焦时由 CM6 keymap 处理：Tab / Shift+Tab（`planTabEdit`）、Enter 列表续写（`planListEnterEdit`）、Ctrl+B/I/K/`（包裹）、Ctrl+Z/Y（CM6 history）、Ctrl+A；`Ctrl+F` 打开共享查找栏。全文查找与 AI 选区偏移都直接对应源码偏移。
- 实时模式输入通过 updateListener 调用 `ctx.onContentChange`，复用 dirty / 字数 / 空闲自动保存 / 外部变更流程；`renderPreview` 在 edit 与 live 下跳过。
- 实时编辑器与 textarea 由 `editor-proxy.js` 统一分发；`find-bar.js` 由两边共用。切换视图时同步内容并尽量保留选区偏移；切换文档时与 textarea 一样重置编辑历史。
- AI 审阅态进入时隐藏并失焦实时编辑器（`#editor-pane[data-reviewing="true"] #live-editor`）；审阅的保留 / 撤销 / 重新生成通过代理写回 CM6 事务。
- 已知边界：当前块的源码整体显示（列表 / 表格整块进入源码态）；块内行级即时隐藏标记与复杂块的交互渲染留待后续阶段（见 README「已知限制」）。

### 预览
- `markdown.js`：`window.markdownit({ html:false, linkify:true, typographer:false, breaks:false, highlight: 可选 })`；
  任务列表 `- [ ] / - [x]` 渲染成 `<input type="checkbox" disabled>`，代码围栏加 `data-lang` 标签；标题生成 slug id（中文保留）。
- `preview.js`：`parseMarkdown` → 按顶层 token 块渲染（共用全文档 env）；空内容显示占位提示「开始输入 Markdown…」。顶层块根元素带 `data-src-start/end`（`token.map` 换算的字符偏移）。
- `preview-source-map.js`：为行内 `text`/`code_inline` token 写入精确源码 `meta`（`markdown.js` 渲染成 `.md-src-text` span），为 `fence`/`code_block`（含列表/引用内嵌套）按行生成 `.md-src-line` span；覆盖行内格式、链接、软换行、标题、列表、表格、任务列表。`preview.getSelectionSource()` 把 `#preview` 内 DOM Range 换算为 `{start,end,text}` 源码范围，无法映射时返回 `null`（例如实体/转义导致的非等长源码，或只覆盖图片/分隔线）；映射纯函数与 token 标注见 `tests/preview-source-map.test.mjs`。
- 链接点击拦截：外部 http(s) → `api.openExternal`；`#id` → 容器内滚动；相对/绝对 `.md` 路径 → 应用内打开（`api.joinPath(当前目录, href)` 后 `readFile`）。
- 图片：`src` 为 `data:` 时保持原样；`http(s):` 图片不加载，替换为 `.remote-image` 占位（「远程图片（离线模式不加载）」+ 原文链接，点击走外部打开）；本地/相对路径 → `api.toAssetUrl(绝对路径)`；解析 base 为当前文档目录；路径无法解析或加载失败显示 `.image-broken` 占位。
- 预览区滚轮/滚动不同步到编辑器以外的情况要安全（无报错）。

### 键盘（全局）
**快捷键的唯一拥有者是渲染层**：主进程菜单项只用于展示提示（`registerAccelerator:false`），不会抢占按键；点击菜单时主进程会发 `onMenuAction`，渲染层必须让菜单动作与键盘动作走**同一个 dispatch 函数**（单点分发，避免重复逻辑）。

**全局快捷键不再硬编码**：应用级动作的默认表、事件 → 组合、覆盖合并与冲突检测都在 `js/shortcuts.js`（17 个动作，
主进程 `src/main/settings-shortcuts.js` 保存同源白名单，`tests/shortcuts.test.mjs` 对拍）。实际按键 = 默认表 +
`settings.shortcuts` 覆盖（只存与默认值不同的项），由 `resolveShortcuts` / `resolveShortcutAction` 解析并 `dispatch`；
设置页「快捷键」分区负责录制 / 单行恢复 / 全部恢复（冲突与保留键拒绝保存）。菜单项右侧快捷键提示仍显示**默认组合**，
实际按键以设置页当前方案为准。

渲染层 `window.addEventListener('keydown')` 负责（括号内为默认组合，均可在设置页改）：
- 新建 Ctrl+N、打开 Ctrl+O、保存 Ctrl+S、另存为 Ctrl+Shift+S、查找 Ctrl+F、关闭文档 Ctrl+W
- 编辑 Ctrl+1、分栏 Ctrl+2、预览 Ctrl+3、实时渲染 Ctrl+4（实时模式隐藏三态切换，应用菜单与设置页仍可切换）
- 侧栏显隐 Ctrl+Shift+E、主题切换 Ctrl+Shift+T、字号 Ctrl+= / Ctrl+- / Ctrl+0
- AI 面板 Ctrl+Shift+A；设置页默认 Ctrl+,（打开 / 关闭；可在设置页改绑为其它组合，解析到 `app:settings` 时同样生效；在输入框内也生效；设置页打开时 Esc 关闭并还原焦点到触发按钮）
- Ctrl+B 为兼容行为（不进入自定义表，避免抢占编辑器内置键位）：焦点在 `#editor` 内 → 由 `editor.js` 处理为加粗；否则 → 侧栏显隐（注意 preventDefault）
- 编辑器内置键位（Ctrl+B / I / K、Ctrl+`、Ctrl+Z / Y / X / C / V / A、Tab、Enter）为保留键、不可覆盖：textarea 在 `editor.js` 内处理；实时编辑器由 `live/entry.js` 的 CM6 keymap 处理。原生菜单的撤销 / 重做 / 全选改为渲染层菜单动作，按焦点分发给当前编辑面，避免 Electron role 绕过 CM6 历史。
- Esc：优先关闭查找栏/右键菜单/设置页
- 在输入框（查找栏、行内重命名等）内时，只放行 `file:new` / `file:open` / `file:save` / `ai:toggle` / `app:settings`（默认 Ctrl+N / O / S、Ctrl+Shift+A、Ctrl+,）与 Esc，避免误触
- **设置页快捷键隔离**（`settings.js` window capture + `app.js` 兜底）：
  - `settings.js` 在 capture 阶段处理录制态、Esc、Tab 焦点循环与 Ctrl+F 聚焦搜索（`isSettingsShortcutPassthrough`）；
  - 除 `app:settings`（默认 Ctrl+, 或用户改绑后的组合）外，设置页打开时所有 Ctrl/Meta 组合只 `stopPropagation()`、不 `preventDefault()`——不会误触后台动作，撤销 / 复制 / 粘贴等默认编辑行为仍作用于当前控件；
  - `app.js` `onGlobalKeydown` 在设置页打开时只放行 `isShortcutAllowedInSettings(action)`（`action === 'app:settings'`），作为事件直接派发到 window 时的兜底。
- **菜单焦点保持**：应用菜单、二级面板、右键菜单与 4 个应用菜单按钮通过 `keepFocusOnMousedown` 在 `mousedown` 时 `preventDefault()`（不阻止 pointerdown / click），点击菜单项不抢编辑器焦点；「编辑」菜单的撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选与右键菜单原生编辑命令作用于编辑器当前焦点 / 选区，菜单开关与外部点击关闭不受影响。
- `onMenuAction` 的 `help:*` 由主进程自己弹窗（兼容兜底）；帮助菜单的「键盘快捷键 / 关于 MoDex」现已改为渲染层
  `app:settings-shortcuts` / `app:settings-about` 打开设置页对应分区，不再走 `help:*`。

## 5. `window.__qm` 测试钩子（e2e 必需）

```js
window.__qm = {
  ready: Promise<void>,                  // 初始化完成后 resolve
  getState(): {                                 // 供断言
    filePath: string|null, fileName: string, content: string, dirty: boolean,
    viewMode: 'edit'|'split'|'preview'|'live', theme: 'light'|'dark',
    rootFolders: string[], activeFolder: string|null, sidebarVisible: boolean,
    wordCount: number, treeFileCount: number       // 所有根已加载目录中的 Markdown 文件数（根目录总会加载，子目录仅在展开/刷新后计入；非磁盘全部文件数）
    previewStyle: 'codex'|'github'|'vue'|'notion'|'feishu'|'tailwind'|'serif'
    aiPanelMode: 'closed'|'open'|'rail', aiPanelWidth: number, aiModel: string, aiIncludeContext: boolean,
    aiContextWindow: string, aiMaxOutputTokens: number, aiReasoningEffort: string
  },
  async openPath(path: string): Promise<void>        // 走真实打开语义：当前文档 dirty 时会先自动保存（见 AUTOSAVE-SPEC）
  async openRoot(path: string): Promise<void>        // 添加一个文件夹根（已存在则展开并激活）
  async openRoots(paths: string[]): Promise<void>    // 用给定列表替换当前根
  async removeRoot(path: string): Promise<void>      // 移除一个根（不删除磁盘内容）
  setViewMode(mode): Promise<void>
  async setSelection(start, end?): Promise<void>    // 设置当前编辑器选区（源码偏移）
  async focusEditor(): Promise<void>                // 聚焦当前编辑器
  setTheme(theme: 'light'|'dark'): Promise<void>     // 只改 DOM，不持久化
  async save(): Promise<void>
  async setPreviewStyle(style: 'codex'|'github'|'vue'|'notion'|'feishu'|'tailwind'|'serif'): Promise<void>  // 应用并持久化预览样式
  async setAiCustomCommands(list): Promise<AiCommand[]>  // 设置自定义 AI 指令（主进程清洗后返回并同步面板 / 设置页）
}
```
`app.js` 末尾在 e2e / 自动保存验收模式（`?e2e=1`）下注册 `window.__qm`，并在 `ready` resolve 之后再触发 `document.documentElement.dataset.ready='1'`。

## 6. AI 对话面板（v1.1；v1.3 写回审阅态见 `docs/AI-PANEL-SPEC.md` §3.12）

完整契约见 `docs/AI-PANEL-SPEC.md`，这里只列渲染层要点：

- 入口：工具栏 `#ai-toggle`（`data-ai-toggle`，不计入 data-action）、`Ctrl+Shift+A`、视图菜单「AI 写作助手」。
- 三态：`closed` / `open`（360px dock，≥1180px）/ `rail`（40px 侧条）；<1180px 为覆盖预览区的 overlay。
  `rail` 不提供独立的展开按钮：侧条顶部 AI 标识 `#ai-rail-mark`（按钮，点击 `openPanel`）、工具栏 `#ai-toggle`（`togglePanel`，`rail → open`）或侧条内的新对话 / 历史按钮均可展开。
- 面板结构、必需 id/data 见 spec §4.1；消息状态 `data-status="streaming|done|error|cancelled|incomplete"`（`incomplete` 带「回答被截断」提示，随会话持久化）。
- 流式渲染：`api.ai.onEvent` → `text_delta` 追加渲染（节流）、`reasoning_delta` 折叠区、`completed` 写 usage、
  `failed` 错误卡片（带重试）、`cancelled` 标记停止；发送时 `requestId` 用 `crypto.randomUUID()`。
- 写回类指令（`apply ≠ none`）由 `ai-agent.js` 接管，进入编辑区审阅层 `#ai-review-layer`（行级 diff / 逐块勾选 / 保留 / 撤销 / 重新生成；任一侧 >5000 行走 `oversize`「直接替换」显式确认）；空回答、`incomplete`、`cancelled` 与提前 EOF（`NETWORK`）不写回；普通提问不改文档。详见 `docs/AI-PANEL-SPEC.md` §3.12。
- 预览选区执行写回：`preview-source-map.js` 先把 DOM 选区换算为源码 `start/end`；`runCommand` 在切回分栏前快照文档与选区并传给 `aiAgent.edit`，重做复用该快照；映射失败时 `replace` / 带选区 `insert` 在可用性与执行前双重拒绝，不切视图、不发请求、不读 textarea 旧选区。
- 上下文：`aiIncludeContext` 默认 false；快捷提问 summary/outline 自动携带当前文档、polish 使用选区；
  文档内容通过 `ai:send({ context: { fileName, content } })` 交给主进程，渲染层不直接调网络。
- 设置与指令入口：面板 header 齿轮（`#ai-settings-open`）与输入框工具条「管理指令…」（`#ai-commands-open`）
  深链到统一设置页（`deps.openSettings('ai' | 'ai-commands')`），旧 `#ai-settings` / `#ai-commands` 弹窗已移除。
- 生成参数：设置页「AI 助手」分区提供**上下文窗口 / 最大输出 token / 思考等级**并持久化到 settings；发送时由主进程读取并换算预算与
  `reasoning.effort`，渲染层不随 `ai:send` 传这些参数（防伪造，见 `docs/AI-PANEL-SPEC.md` §3.10）。
- 历史：主进程持久化；渲染层每轮结束保存，新对话/历史恢复/删除走 `api.ai.*`。
- 安全：`api.ai` 不返回明文 Key；只显示 maskedKey；assistant 内容一律 `renderMarkdown`（禁原始 HTML）。

## 7. 健壮性要求

- 所有 `window.api` 调用 try/catch；`ok:false` 时 `toast(res.error, 'error')`，不要让 Promise 未捕获。
- 初始化异常时在页面显示错误块（含 message），不得白屏。
- 不使用 `document.write`、`eval`、`new Function`；不拼接不可信 HTML（预览一律走 markdown-it）。
- 代码注释用中文，文件头写模块用途；函数保持单一职责。「单文件建议 < 450 行」是早期软性建议、未纳入 `npm run check` 门禁；当前多个大文件已超出（见 `docs/QA-REPORT.md` P2-06），是否拆分以后续重构排期为准。
- 兼容 Node/Electron 40（Chromium 144）：可用 `structuredClone`、`Array.at`、`CSS :has` 等现代特性。
