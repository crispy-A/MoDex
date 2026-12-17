# MoDex · 单条导航栏（原生菜单栏合并进工具栏）规格

> 用户需求：当前「系统原生菜单栏（文件 编辑 视图 帮助）+ 应用工具栏」是两条横条，希望**合并成一条**。
> 做法：隐藏 Windows 原生菜单栏，把四个菜单入口渲染进 40px 工具栏；菜单项与现有功能一一对应，**不新增功能**。

## 1. 总体结构

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ M MoDex  ▤   文件  编辑  视图  帮助        …spacer…        编辑  分栏  预览  ☾  AI  ⚙ │  40px
├───────────────────────────────────────────────────────────────────────────────┤
```

- 工具栏仍为 40px、`--bg` 底色、底部 1px `--border`。
- 左组顺序：品牌（M + MoDex）→ 侧栏开关 → 应用菜单（文件/编辑/视图/帮助 四个文本按钮）。
- 右组：视图 tabs（编辑/分栏/预览）+ 主题切换 + AI 面板图标 + **右侧新增的设置齿轮**
  （26×26 ghost 设置齿轮（14px 图标），与主题/AI 图标同规格，`data-action="open-settings"`、`title="设置 (Ctrl+,)"`）。
- **不再显示**原生菜单栏（`win.setMenuBarVisibility(false)`），但应用菜单对象继续保留，
  以维持原生快捷键与 `role` 行为（剪切/复制/粘贴、F12、Alt+F4）；撤销 / 重做 / 全选已改为渲染层菜单动作，
  由当前编辑面（textarea 或实时渲染 CM6）执行。

## 2. 应用菜单按钮与下拉

- 四个按钮：`data-app-menu="file|edit|view|help"`，文本 12.5px、`--muted`；hover `--hover` + `--text`；
  下拉打开时按钮显示 `--text` + `background: var(--active)`。**不使用 `data-action`**（避免与既有动作分发冲突）。
- 下拉面板：复用现有 popup 视觉（`--elevated` + 1px `--border-strong` + `--shadow-menu`、8px 圆角、4px 内边距），
  项高 28px、12.5px；项右侧显示快捷键提示（10.5px 等宽 `--faint`，右对齐）；支持分隔线；
  点击项后关闭；点击外部 / Esc / 再次点击按钮关闭；同一时间只允许一个下拉打开。
- 下拉通过已有 `createContextMenu` 能力扩展：新增容器 `#app-menu`（`ul`），在 `util.js` 中支持 `hint` 字段与
  `#app-menu` 样式（与 `#context-menu` 共用令牌；CSS 选择器改为 `#context-menu, #app-menu`）。
- 菜单项内容（与原生菜单完全一致，按组排列）：

| 菜单 | 项（含快捷键提示） |
| --- | --- |
| 文件 | 新建文档 Ctrl+N ｜ 打开文件… Ctrl+O ｜ 添加文件夹… ｜ （分隔）｜ 保存 Ctrl+S ｜ 另存为… Ctrl+Shift+S ｜ （分隔）｜ 关闭文档 Ctrl+W ｜ （分隔）｜ 退出 Alt+F4 |
| 编辑 | 撤销 Ctrl+Z ｜ 重做 Ctrl+Y ｜ （分隔）｜ 剪切 Ctrl+X ｜ 复制 Ctrl+C ｜ 粘贴 Ctrl+V ｜ 全选 Ctrl+A ｜ （分隔）｜ 查找… Ctrl+F |
| 视图 | 编辑模式 Ctrl+1 ｜ 分栏模式 Ctrl+2 ｜ 预览模式 Ctrl+3 ｜ 实时渲染 Ctrl+4 ｜ （分隔）｜ 显示/隐藏侧栏 Ctrl+Shift+E ｜ 切换浅色/深色主题 Ctrl+Shift+T ｜ （分隔）｜ 放大字号 Ctrl+= ｜ 缩小字号 Ctrl+- ｜ 重置字号 Ctrl+0 ｜ （分隔）｜ 预览样式（二级菜单，见 `docs/PREVIEW-STYLE-SPEC.md`）｜ AI 写作助手 Ctrl+Shift+A ｜ 全屏 ｜ 开发者工具 F12 |
| 帮助 | 设置… Ctrl+, ｜ （分隔）｜ 键盘快捷键（打开设置 › 快捷键）｜ 关于 MoDex（打开设置 › 关于与数据） |

- 视图菜单的「预览样式」二级菜单与「AI 写作助手」为 v1.2 新增，上表已按现行 `APP_MENU_DEFS`（`src/renderer/js/app.js`）补齐。
- 帮助菜单三项（v1.1+ 统一设置页）：**「设置…」打开设置页；「键盘快捷键 / 关于 MoDex」改为打开设置页对应分区**——
  原生快捷键 / 关于 MessageBox 不再是界面入口；主进程 `help:shortcuts` / `help:about` 命令保留为兼容兜底（见 §3）。
- 「键盘快捷键」打开的是设置页 › 快捷键分区，该页现已支持**自定义**：逐动作录制组合键、冲突检测 / 保留键拒绝、
  单行与「全部恢复默认」；菜单本身**不新增项**。菜单项右侧的快捷键提示仍为**默认组合**，实际按键以设置页当前方案为准。
- 文件/编辑/视图/帮助 中除「原生 role 类」动作外，全部走既有 `dispatch(action)`（`file:*` / `edit:find` / `view:*` / `edit:undo|redo|select-all`）。
- 原生 role 类动作（剪切 / 复制 / 粘贴、全屏、开发者工具等）通过**新增 IPC** 完成：`api.runMenuCommand(command)`。
- 实时渲染模式下，工具栏的三态 `#view-switch` 隐藏；视图菜单与设置页仍提供四种视图切换。

## 3. 新增接口

```ts
// preload / CONTRACTS
runMenuCommand(command:
  | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'
  | 'togglefullscreen' | 'toggleDevTools'
  | 'help:about' | 'help:shortcuts'
  | 'app:quit'
): Promise<{ ok: boolean }>
```

- 主进程 `app:menu-command` handler 调用 `mainWindow.webContents.undo()/redo()/cut()/copy()/paste()/selectAll()`、
  `win.setFullScreen(!win.isFullScreen())`、`webContents.toggleDevTools()`、`showAbout(win)`、`showShortcuts(win)`；
  `app:quit` 调用 `win.close()`（走自动保存关闭流程：有未保存修改时渲染层先自动保存，失败/取消则保持窗口；见 `docs/AUTOSAVE-SPEC.md`）。
- **兼容说明（v1.1+ 统一设置页）**：`MenuAction` / `runMenuCommand` 契约保持不变；帮助菜单已不再发送
  `help:shortcuts` / `help:about`（改为渲染层动作 `app:settings-shortcuts` / `app:settings-about` 打开设置页），
  主进程的 `showShortcuts(win)` / `showAbout(win)` 分支保留为兼容兜底。
- 原生菜单栏隐藏：`BrowserWindow` 创建后 `win.setMenuBarVisibility(false)`；**保留** `Menu.setApplicationMenu(...)`，
  以便原生快捷键/F12/Alt+F4 继续工作。
- 其它 `window.api` 与 `__qm` 钩子不变。

## 4. 键盘与焦点

- 全局快捷键（渲染层 keydown）由**默认表 + 用户覆盖映射**驱动（`js/shortcuts.js`：17 个应用级动作，`settings.shortcuts`
  只存与默认值不同的项），不再是硬编码 switch；具体按键可在设置页 › 快捷键录制修改。编辑器内置键位仍由 `editor.js` 独占。
  textarea 侧仍由 `editor.js` 处理；实时渲染侧由 `live/entry.js` 的 CM6 keymap 处理。剪切 / 复制 / 粘贴等原生 role 快捷键由保留的应用菜单提供。
- 下拉打开时：Esc 关闭；点击其它菜单按钮切换到对应下拉；焦点保持在页面，不进入原生菜单栏。
- **mousedown 保焦点**：应用菜单、二级面板、右键菜单与 4 个工具栏菜单按钮通过 `keepFocusOnMousedown` 在 `mousedown` 时 `preventDefault()`（不阻止 pointerdown / click），点击菜单项不抢编辑器焦点；「编辑」菜单的撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选等原生命令因此作用于打开菜单前的焦点（编辑器）与选区。菜单开关、外部点击关闭与二级面板悬停逻辑不受影响。
- 焦点环样式沿用 `:focus-visible`（1.5px accent / offset 2）。

## 5. e2e 约定（Lead 维护）

- 新增断言（主进程侧）：`win.isMenuBarVisible() === false`。
- 新增断言（渲染层）：
  - `#toolbar` 中恰好 4 个 `[data-app-menu]`，顺序为 file/edit/view/help；工具栏 `[data-action]` 现为 **6 个**
    （`toggle-sidebar` / `view-edit|split|preview` / `theme-toggle` / `open-settings`，设置齿轮为新增项；AI 入口
    `data-ai-toggle` 不计入）；
  - 点击「文件」→ `#app-menu` 打开且包含「新建文档 / 保存 / 另存为 / 退出」等项，每项有快捷键提示文本；
  - 点击「视图」→「编辑模式」→ `#app` 的 `data-view` 变为 `edit`（验证下拉动作分发）；再切回分栏；
  - 「帮助」菜单包含「设置…」「键盘快捷键」「关于 MoDex」三项；键盘快捷键 / 关于改为打开设置页对应分区，
    不再弹原生对话框（设置页专项断言见 `src/main/e2e.js` 设置页验收块；快捷键分区支持录制 / 冲突检测 / 恢复默认，见 e2e P1/P2 专项）；
  - Esc / 点击外部关闭下拉；同一时间仅一个下拉打开。
- 截图新增：`17-app-menu.png`（文件菜单打开）、`18-single-navbar.png`（单条导航栏全貌）。

## 6. 验收

- `npm test` 全绿；`npm run smoke` 全绿（新增导航栏/菜单断言）；打包 exe smoke 全绿；
- 截图确认：**只有一条 40px 导航栏**，四个菜单与品牌、视图 tabs、主题、AI 与设置齿轮在同一行；900×600 无横向溢出；
- 四类菜单项与既有功能逐一对应；本轮帮助菜单新增「设置…」入口（快捷键 / 关于改为打开设置页对应分区），
  无删除功能；原生快捷键（Ctrl+S/Ctrl+Z/F12）仍有效。
- QA 复验后更新 `docs/QA-REPORT.md`（§14）。
