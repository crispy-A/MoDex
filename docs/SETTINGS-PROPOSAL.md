# MoDex 设置页设计方案（v1 提案）

> 状态：**P0 / P1 / P2 已实现（2026-12-12）**。本文件保留为设计依据与实现记录。
> 实现落点：`src/renderer/js/settings.js`（控制器）+ `src/renderer/js/shortcuts.js`（快捷键默认表/录制/冲突）+ `src/renderer/js/settings-backup.js`（备份导入导出）+ `src/main/settings-shortcuts.js`（主进程清洗）+ `src/renderer/index.html`（设置页骨架）+ `styles.css`（设置页章节）；
> 旧 `#ai-settings` / `#ai-commands` 弹窗已退役，AI 指令改为设置子页。
> 设计图：[通用 · 浅色](mockups/settings-general-light.png) ·
> [编辑 · 浅色](mockups/settings-editor-light.png) ·
> [预览 · 浅色](mockups/settings-preview-light.png) ·
> [AI 助手 · 深色](mockups/settings-ai-dark.png) ·
> [快捷键 · 浅色](mockups/settings-shortcuts-light.png) ·
> [关于与数据 · 浅色](mockups/settings-about-light.png)
> 设计稿源：`docs/mockups/settings-mockup.html`（静态 HTML，打开时加 `?page=<分区>&theme=<light|dark>` 即可切换页面与主题；本次截图脚本 `artifacts/settings-design/capture.js` 不入库）。
>
> 关联文档：[CONTRACTS.md](CONTRACTS.md)（Settings 字段）、[CODEX-UI-DESIGN.md](CODEX-UI-DESIGN.md)（视觉令牌）、
> [AI-PANEL-SPEC.md](AI-PANEL-SPEC.md)（AI 生成参数与指令契约）、[APP-MENUBAR-SPEC.md](APP-MENUBAR-SPEC.md)（菜单入口）。

---

## 0. 结论摘要

1. 用一个 **Codex 式「设置页」**统一目前散落在 5 处的设置：左侧分组导航 + 右侧单页表单 + 顶部搜索 + 底部「已自动保存」，**即改即存，无 Save/Cancel**。
2. 设 **6 个分区**：通用 / 编辑 / 预览 / AI 助手 / 快捷键 / 关于与数据，约 35 行设置；一页一域，不学习成本。
3. **P0 只搬现有设置，零新增契约**；P1 增加 7 个偏好字段（启动 / 编辑器 / 预览）与数据目录；P2 实现快捷键自定义（录制 / 冲突 / 恢复默认）与设置备份导入导出。多语言与自动更新需单独立项（见 §14.4）。
4. 入口：工具栏新增设置齿轮、`Ctrl+,`（默认快捷键，可在设置页改）、帮助菜单「设置…」；**AI 面板的齿轮深链到「AI 助手」分区**；视图菜单的「预览样式」等快捷入口保留（设置页是权威，快捷入口不复制）。
5. 旧的三处弹窗（`#ai-settings`、`#ai-commands`、原生快捷键/关于 MessageBox）迁移进设置页后退役；
   **AI 指令管理落为设置子页**（`AI 助手 → 自定义指令 → 管理指令…`），不再使用独立弹窗。
6. 视觉完全复用 [CODEX-UI-DESIGN.md](CODEX-UI-DESIGN.md) 的令牌与密度：单色、发丝线、12.5px 基准、40px 工具栏、`--dur 120ms`；**不新增颜色、不引入网络字体或位图**（样式缩略图用现有 markdown-it + 样式 CSS 实时渲染）。
7. 纯原生实现：`settings.js` + `settings-schema.js` + DOM + CSS，无新依赖；行为变更以 e2e 断言守护。

---

## 1. 现状：设置散落在哪里

| 现有入口 | 内容 | 问题 |
| --- | --- | --- |
| 工具栏主题按钮 | 浅色 / 深色（无「跟随系统」显式选择） | 只有二态，无法表达设置里的 `theme: system` |
| 视图菜单 → 预览样式 ▸ | 7 套样式 | 只能改样式，看不到当前值以外的信息 |
| 字号快捷键 Ctrl+= / - / 0 | `fontSize` | 无界面、无范围提示 |
| AI 面板 → 齿轮 → `#ai-settings` 弹窗 | Key / 模型 / 上下文窗口 / 最大输出 / 思考等级 / 连接测试 | 只管 AI；与编辑器设置割裂；弹窗内还有保存流程 |
| AI 面板 → 指令按钮 → `#ai-commands` 弹窗 | 自定义指令增删改 / 导入导出 | 入口隐藏、与设置无关的弹窗 |
| 帮助菜单 → 原生 MessageBox | 快捷键表 / 关于与版本 | 不可搜索、不可跳转、样式与应用不一致 |
| 无 UI | `aiIncludeContext`（仅面板上下文栏）、面板宽度/面板模式（拖拽记忆）、`sidebarWidth` | 不可发现、不可恢复默认 |

**结论**：设置项并不少（Settings 已有 16 个字段 + 自定义指令数组），缺的是一个**权威的、可发现、可搜索、键盘可达**的落点。竞品（Codex / Hermes / VS Code 类）无一例外都走「设置 = 独立 surface + 左侧分类 + 搜索」。

---

## 2. 参考与调研

### 2.1 Codex App（OpenAI）

- 从 app menu 或 `Cmd/Ctrl+,` 打开 **Settings panel**；左侧分类包含 General、Profile、Keyboard shortcuts、Notifications、Agent configuration、Appearance、Git、Integrations & MCP、Browser、Computer Use、Personalization、Context-aware suggestions、Memories、Archived threads（[官方设置文档镜像](https://github.com/crasuna/openai-dev-docs-cn-mirror/blob/main/docs/mirror/codex/app/settings.md)）。
- **常用项做进 in-app 控件，高级项指向 `config.toml` 逃生舱**；agent 配置与 CLI/IDE 同源（[developer-settings](https://raw.githubusercontent.com/mehmetbaykar/codex-docs-skill/main/skills/codex-docs/references/developer-settings.md)）。
- **Appearance** 是独立一页：base theme、accent/background/foreground 颜色、UI 与代码字体，甚至可分享自定义主题。
- 快捷键页支持「按命令名搜索」与「按按键组合搜索」，可改绑定 / 恢复默认。
- **可借鉴**：设置页是「命令中心」而非功能列表；视觉偏好（Appearance）必须能被完整表达；搜索 + 键盘是标配。

### 2.2 Hermes Desktop（NousResearch）

- 侧边栏底部**齿轮打开设置索引**；分类含 Model、Workspace、Safety、Memory & Context、Voice、Chat、Advanced、Tools & Keys、Providers、Gateways、Machines、Appearance、Window & layout 等（[Hermes Desktop 文档](https://github.com/NousResearch/hermes-agent/blob/bf0203a794a07aac3ff764972ab9087baa4e4f4e/website/docs/user-guide/desktop.md)）。
- 多 agent / 多 profile 时设置页顶部有 **「Applies to」作用域条**，选择本次编辑作用于哪个 agent；**模型/思考档等高频控制留在 composer**，设置页只管默认值（[issue #167930](https://github.com/NousResearch/hermes-agent/issues/167930)）。
- 窄窗口时侧栏折叠为分组 `<select>`；设置页把插件/工具/能力拆成独立页面，**避免单页无限堆叠**（[PR #57590](https://github.com/NousResearch/hermes-agent/pull/57590)）。
- **可借鉴**：高频快捷控制与「默认值管理」分离；需要作用域时给单页加 scope 行（MoDex 当前单用户单 provider，暂不需要）。

### 2.3 其它设置壳（Agent / 编辑器类）

| 来源 | 关键做法 |
| --- | --- |
| [agentmux settings modal spec](https://raw.githubusercontent.com/agentmuxai/agentmux/main/docs/specs/settings-modal.md) | 左栏 tab + 右侧滚动表单；`Ctrl+,`；**设置注册表（registry）作为唯一事实源**；视觉项 apply-on-change、行为项 Save 的混合语义；外部修改提示；危险项二次确认；保留高级文件逃生舱 |
| [MulmoTerminal settings 分类 PR](https://github.com/receptron/mulmoterminal/blob/5bfa02422ba7bc4493776924baa7fe1e361a3466/plans/feat-1563-settings-categories.md) | 24 个平铺标题 → **9 组 / 24 tab**；一 tab 一 section；对话框 780×85vh、nav 独立滚动；窄屏侧栏改 `<select>`；`role=tablist` + roving tabindex |
| [Kun settings UI polish](https://github.com/KunAgent/Kun/blob/master/docs/settings-ui-polish.md) | 23 个分类；按钮分层（primary/secondary/ghost/danger）；36px 默认触达；`SettingRow` 关联标题与说明；reduced-motion / forced-colors；settings-origin 对话框也属于设置面 |
| [agent-native toolkit](https://raw.githubusercontent.com/builderio/agent-native/89e73f0e8989598f767b9ffc2e1aa2958766bd1a/packages/core/src/templates/chat/.agents/skills/agent-native-toolkit/SKILL.md) | 稳定 URL 分段 `/settings/<page>/<sub>`；每行一个搜索锚点；持久设置不放侧边栏；快捷控制可以留在上下文 |

### 2.4 对 MoDex 的取舍

| 借鉴点 | MoDex 的处理 |
| --- | --- |
| 设置是独立 surface | 大面板设置页（1000×664，视口内 overlay），不是小弹窗 |
| 左侧分组 + 右侧单页 | 6 分区：一页一域，行数控制在 4–10 行 |
| 注册表驱动 | `settings-schema.js` 声明式描述分区/行/控件/字段，UI 由 schema 渲染 |
| 即改即存 vs 显式保存 | MoDex 已有 `saveSettings(patch)` + 自动保存，采用**即改即存**，只保留「完成」 |
| 高级逃生舱 | 暂不做 config 文件；留「关于与数据 → 打开数据目录」作为本机数据入口 |
| 作用域（Applies to） | 不需要（单 provider、单实例） |
| 搜索 / 键盘 | 必做：顶栏搜索、`Ctrl+F`、`Ctrl+,`、↑↓ 切分区、Esc 关闭 |
| 设置变成第二个设置 app | 快捷入口（主题按钮、预览样式菜单）保留，但都指向同一份设置状态 |

---

## 3. 设计原则

1. **一个设置只有一个权威界面**：同一字段在快捷入口与设置页之间是「映射」而非「复制」；保存路径统一走 `api.saveSettings`。
2. **只放真实可用的设置**：固定行为（自动保存 10s、文本 5MB）用「固定」标签解释而不是假开关；未发布能力不出现（P2 项在文档标注，不放进页面）。
3. **即改即存 + 可恢复**：每次变更 120ms 防抖后落盘；页面底部「恢复本页默认值」；错误时回滚控件并 toast。
4. **单色、发丝线、紧凑**：沿用 Codex 令牌；设置页只新增尺寸与布局，不新增颜色、阴影层级或图标风格。
5. **键盘优先、可搜索**：所有控件可 Tab 到达；方向键切分区；搜索过滤行并可跳转；焦点陷阱与关闭后焦点还原。
6. **破坏性操作显式确认**：清除 API Key、清除会话、清空最近记录都要二次确认（沿用现有「再次点击确认」或主进程 confirm 对话框）。

---

## 4. 信息架构（6 个分区）

### 4.1 通用

| 分组 | 行 | 控件 | 字段 / 来源 |
| --- | --- | --- | --- |
| 外观 | 主题（跟随系统 / 浅色 / 深色） | 分段控件 | `theme`（现有） |
| 启动 | 恢复上次打开的文件夹 | 开关 | `restoreFoldersOnStartup`（默认 `true`） |
| 启动 | 启动时打开（欢迎页 / 上次文件） | 下拉 | `startupMode`（默认 `'welcome'`） |
| 界面 | 默认视图（编辑 / 分栏 / 预览 / 实时渲染） | 分段控件 | `viewMode`（现有；`live` 为实时渲染） |
| 界面 | 显示侧栏 | 开关 | `sidebarVisible`（现有） |
| 界面 | 侧栏宽度 | 步进器（180–520） | `sidebarWidth`（现有） |

### 4.2 编辑

| 分组 | 行 | 控件 | 字段 / 来源 |
| --- | --- | --- | --- |
| 文字 | 正文字号（12–24px） | 步进器 | `fontSize`（现有） |
| 文字 | 编辑器字体（等宽 / 系统） | 分段控件 | `editorFont`（默认 `'mono'`） |
| 输入 | Tab 宽度（2 / 4 空格） | 分段控件 | `tabSize`（默认 `2`） |
| 输入 | 自动换行 | 开关 | `wordWrap`（默认 `true`） |
| 文件与保存 | 自动保存（固定开启 · 空闲 10 秒） | 只读 + 「固定」标签 | 固定行为，说明用 |
| 文件与保存 | 粘贴图片（`assets/` · 7 种格式） | 只读值 | 固定行为，说明用 |
| 文件与保存 | 文本上限（5 MB · UTF-8） | 只读值 | 固定行为，说明用 |

> 自动保存间隔**不开放**：README 明确「固定 10 秒、没有开关」是产品决策（避免用户关掉后丢数据）。若未来要开放，先在
> [AUTOSAVE-SPEC.md](AUTOSAVE-SPEC.md) 里改语义，再进设置页。

### 4.3 预览

| 分组 | 行 | 控件 | 字段 / 来源 |
| --- | --- | --- | --- |
| 预览样式 | 7 套样式卡片（Codex / GitHub / Vue / Notion / 飞书 / Tailwind / 报刊衬线） | 卡片单选 + CSS 缩略图 | `previewStyle`（现有） |
| 预览样式 | 自定义样式（规划中） | 非交互信息卡 | 路线图，不提假入口 |
| 阅读 | 同步滚动 | 开关 | `previewSyncScroll`（默认 `true`） |
| 阅读 | 内容宽度（舒适 680 / 宽松 820 / 全宽） | 下拉 | `previewWidth`（默认 `'comfortable'`） |
| 安全 | 预览不执行原始 HTML、外链只允许 http(s) | 说明条 | 固定行为，说明用 |

### 4.4 AI 助手

| 分组 | 行 | 控件 | 字段 / 来源 |
| --- | --- | --- | --- |
| 连接 | 供应商（DeepSeek · Responses API） | 只读 | 固定 |
| 连接 | API Key（已配置 / 未配置 / 验证失败） | 掩码字段 + 状态 chip + 测试连接 / 更换 / 清除 | 走现有 `api.ai.setKey / clearKey / testConnection` |
| 生成参数 | 默认模型 | 两张模型卡（名称 + 定位 + 1M/384K） | `aiModel`（现有） |
| 生成参数 | 思考等级（关闭 / 低 / 高 / 最高） | 分段控件 | `aiReasoningEffort`（现有） |
| 生成参数 | 上下文窗口（自动 1M / 32K…1M） | 下拉 + 预算说明 | `aiContextWindow`（现有） |
| 生成参数 | 最大输出（4K…384K） | 下拉 + 说明 | `aiMaxOutputTokens`（现有） |
| 生成参数 | 默认附带当前文档 | 开关 | `aiIncludeContext`（现有，从面板上移为权威值） |
| 指令与数据 | 自定义指令（11 条内置 · N 条自定义） | 值 + 「管理指令…」 | `aiCustomCommands`（现有，打开管理弹窗/子页） |
| 指令与数据 | 本地会话（N 个 / 清除） | 值 + 危险按钮 | 现有 `listSessions / deleteSession`，新增「清除全部」编排 |
| 指令与数据 | 隐私说明 | 说明条 | 固定 |

### 4.5 快捷键

- 分组快捷键表（17 个应用级动作）：文件 5、编辑 1、视图 9、AI 与设置 2；数据来自 `shortcuts.js` 默认表（与 `APP_MENU_DEFS` / `onGlobalKeydown` 单一来源）。
- 已实现 P2 自定义：点「录制」后按下新组合键即保存（Esc 取消）；冲突检测与保留键拒绝；单行「恢复默认」与「全部恢复默认」。`settings.shortcuts` 只存与默认值不同的覆盖，实际按键 = 默认表 + 覆盖（`resolveShortcuts` / `resolveShortcutAction`）；菜单项右侧提示仍显示默认组合。
- **设置页快捷键隔离**：`settings.js` 在 window capture 阶段处理录制态、Esc、Tab 焦点循环与 Ctrl+F 聚焦搜索；除 `app:settings`（默认 Ctrl+,，或用户改绑后的组合，经 `isSettingsShortcutPassthrough` 判定）外，其余 Ctrl/Meta 组合只 `stopPropagation()`、不 `preventDefault()`——不会误触后台动作，撤销 / 复制 / 粘贴等默认编辑行为仍作用于当前控件。`app.js` `onGlobalKeydown` 以 `isShortcutAllowedInSettings(action)`（仅 `app:settings`）兜底。
- 页面内搜索也覆盖快捷键名称（如搜「侧栏」可直接命中）。

### 4.6 关于与数据

| 分组 | 行 | 动作 / 来源 |
| --- | --- | --- |
| 版本 | MoDex 版本（`bootstrap.appVersion`）、运行环境（`api.versions`）、界面语言（简体中文） | 「查看更新日志」用 `openExternal` 打开 GitHub Releases |
| 本机数据 | 数据目录 `userData`、最近打开记录、AI 本地数据 | 打开目录 / 清空记录 / 清除全部 AI 数据 |
| 设置备份 | 导出（复制 JSON）/ 导入（文件或剪贴板）/ 状态提示 | `settings-backup.js` + `applyImportedSettings`；导入语义见 §7.5 |
| 开源与致谢 | MIT License、第三方组件、项目主页 | 打开 LICENSE / THIRD-PARTY-NOTICES / GitHub |
| 隐私说明 | 本地优先、不上传、唯一联网功能是 AI | 说明条 |

> 「数据目录」需要 `Bootstrap.paths.userData`（当前契约只有 home/documents/desktop）——P1 附带一个小契约变更。

---

## 5. 入口与迁移

### 5.1 新入口

| 入口 | 行为 | 备注 |
| --- | --- | --- |
| 工具栏最右齿轮（新增） | 打开设置，记忆上次分区 | 与主题/AI 图标同为 26px ghost 图标按钮，`title="设置 (Ctrl+,)"` |
| `Ctrl+,` | 打开 / 关闭设置（全局） | 需在 `onGlobalKeydown` 中拦截；避免与输入法/文本框冲突 |
| 帮助菜单 →「设置…」（新增项） | 打开设置（通用页） | 与 Codex 一致（设置从应用菜单可达） |
| AI 面板 header 齿轮（现有 `#ai-settings-open`） | 深链到「AI 助手」页 | 行为不变，落点改变 |
| 视图菜单 → 预览样式 ▸ | 保留快捷切换 | 设置页预览分区为权威；菜单项数量、e2e 断言不变 |
| 帮助菜单 → 键盘快捷键 / 关于 MoDex | 改为打开设置对应分区 | 原生 MessageBox 退役（菜单项文案可保留） |

### 5.2 旧表面迁移

| 旧表面 | 迁移目标 | 处理 |
| --- | --- | --- |
| `#ai-settings` 弹窗（Key/模型/参数/测试连接） | AI 助手页「连接」「生成参数」 | 逻辑从 `ai-panel.js` 抽到 `settings.js`；旧 DOM 与打开逻辑删除；e2e 同步改断言 |
| `#ai-commands` 弹窗（自定义指令管理） | **AI 指令子页**（`data-settings-page="ai-commands"`，从 AI 助手页「管理指令…」进入，带返回） | 内置指令只读列表 + 自定义指令增删改 + 导入 / 导出 + 新建表单；复用 `ai-commands.js` 纯函数清洗 |
| 原生快捷键 MessageBox（`help:shortcuts`） | 快捷键页 | 菜单项由 `command` 改为 `action: 'open-settings:shortcuts'` |
| 原生关于 MessageBox（`help:about`） | 关于与数据页 | 同上；保留 `runMenuCommand` 里的命令用于兼容回退（可留一轮） |

---

## 6. 布局与视觉规范

### 6.1 尺寸

| 元素 | 规格 |
| --- | --- |
| 遮罩 | `rgba(20,20,18,.34)`（深色 `rgba(0,0,0,.56)`），**不加模糊**（与现有弹窗一致） |
| 面板 | 宽 `min(1000px, calc(100vw - 48px))`，高 `min(664px, calc(100vh - 48px))`；圆角 10px；1px `--border-strong`；`--shadow-menu` |
| 两栏 | `grid-template-columns: 208px minmax(0,1fr)` |
| 左侧导航 | `--panel-soft` 底、右缘 1px `--border`；padding 12px 8px；项高 30px、圆角 6、图标 14px；激活 `--active` + `inset 2px 0 0 var(--accent)` |
| 导航头 | 「设置」12.5px/600 + `<kbd>Ctrl ,</kbd>`；下方搜索框 28px |
| 分区标题 | 10px / 600 / `--faint` / `letter-spacing .08em`（与侧栏标题、状态栏同类微标签） |
| 内容头 | 高 64px，标题 15px/600，副标题 11.5px `--muted`，右侧 26px 关闭按钮 |
| 内容区 | 上下 6/18px、左右 22px 滚动；行最小 42px；行标签 12.5px、说明 10.5px `--muted`；控件靠右，控制列最宽 460px |
| 底栏 | 高 46px；左侧「已自动保存 · 设置仅保存在本机」10px `--faint` + success 圆点；右侧 `Esc 关闭` + 主按钮「完成」 |
| 最小窗口 900×600 | 面板收缩为 `calc(100vw - 48px) × calc(100vh - 48px)`，内容滚动；不换行、不横向溢出 |

### 6.2 组件

| 组件 | 规格 | 状态 / a11y |
| --- | --- | --- |
| 分段控件 `.set-seg` | 高 28px，容器 `--panel-soft` + 1px 边；项高 23px；激活项 `--panel` + 1px `--border` + 文字 `--text` | `role=group`；项为 `<button aria-pressed>` |
| 开关 `.set-switch` | 30×17，圆角 9；开：`--accent` 底 + 白钮；关：`--panel-soft` + `--faint` 钮 | `role=switch aria-checked`；32px 触达区 |
| 下拉 `.set-select` | 高 28px；1px `--border-strong`；11.5px；只读态隐藏箭头、`--panel-soft` 底 | 原生 `<select>`，保留键盘行为 |
| 步进器 `.set-stepper` | 高 28px；−/+ 26px；值等宽 11.5px；右侧单位 10.5px `--faint` | `aria-label`；边界值禁用；失焦钳制 |
| 样式卡 | 4 列网格；62px 缩略图 + 26px 名称行；激活 1px `--accent` + 勾选圆点 | `role=radiogroup` / `aria-checked`；缩略图用真实 markdown-it 渲染固定样例（加 `data-preview-style`），保证与预览一致 |
| 模型卡 | 2 列；名称 12px/600 + 定位 10px + 元信息 9px 等宽；激活同样描边 + 勾选 | 单选语义；整卡可点 |
| Key 字段 | 29px 掩码框（等宽、点号）+ 状态 chip + 行内「测试连接 / 清除密钥」链接 + 验证时间 | 明文永不回显；清除需二次确认 |
| 说明条 `.set-note` | `--panel-soft` 底 + 1px `--border` + 13px 图标 + 10px 文字 | 只读说明，不抢焦点 |
| kbd | 16–17px 高，1px 边 + 底部加深，等宽 9px | 快捷键表右侧对齐 |

### 6.3 动效

- 打开：遮罩淡入 120ms + 面板上移 6px/0.99 淡入 150ms（复用现有 `qm-modal-in` 曲线）；关闭仅淡出 100ms。
- 切分区：内容淡入 100ms（不做左右滑动，避免打扰）。
- `prefers-reduced-motion: reduce` 下全部降为 0.01ms（沿用现有全局规则）。
- 不做逐行入场、不做骨架屏（本地渲染 <16ms）。

### 6.4 响应式与无障碍

- ≥1000px：两栏；<1000px：面板收窄，导航仍为 208px；<760px（未来小窗/缩放场景）：导航折叠为顶部横向滚动 chips（不新增 select，保持单行）。
- 焦点：打开时聚焦当前分区；`Tab` 在面板内循环；`Esc` 关闭并还原到触发按钮；`Ctrl+F` 聚焦搜索；搜索框 `↑/↓` 在结果间移动、`Enter` 跳转。
- 行：`label` 与控件通过 `for`/`aria-labelledby` 关联；说明文字用 `aria-describedby`；保存状态 `role=status aria-live=polite`。
- 对比度：沿用现有令牌（正文/说明均满足 4.5:1）；`:focus-visible` 使用 1.5px `--accent` 环。

---

## 7. 交互规范

### 7.1 打开 / 关闭 / 深链

- `openSettings(pageId?)`：默认打开上次访问的分区（内存记忆，不落盘）；`app:settings`（默认 `Ctrl+,`，可在设置页改绑）在开/关间切换。
- AI 面板齿轮 → `openSettings('ai')`；帮助菜单两项 → `openSettings('shortcuts' | 'about')`。
- 关闭：`Esc`、右上 ×、底栏「完成」、点击遮罩；关闭后焦点回到触发元素。
- 打开设置时关闭其它浮层（查找栏、应用菜单、AI 弹层），避免 Esc 抢焦点；设置页 z-index 300，低于 toast 999。

### 7.2 保存模型

- 每个控件变更 → `api.saveSettings({ [field]: value })`（120ms 防抖合并）；成功后底栏「已自动保存」保持常驻，失败则回滚控件 + toast + `aria-live` 播报。
- 无「保存 / 取消」：避免出现「关掉页面丢改动」的第二种心智；「恢复本页默认值」是唯一的批量回退，且**不重置 API Key / 会话**（AI 页文案标注）。
- 主题、字号、预览样式改动立即作用于背后应用（用户能直接看到效果），符合项目现有交互。

### 7.3 搜索

- 输入即过滤：按行标签、说明、分组名匹配（不含 Key 值、不含文档内容）；结果按分区分组显示，并显示「分区 › 行」面包屑。
- `↑/↓` 选中结果、`Enter` 跳到该行（滚动 + 2px 高亮 400ms）、`Esc` 先清空搜索再关闭页面。
- 无结果：显示「没有找到“xxx”」+ 建议（如「试试：字号 / 预览样式 / API Key」）。
- 中文输入法：`compositionstart` 期间不触发过滤，`compositionend` 后一次过滤。

### 7.4 AI Key 流程

- 未配置：掩码框 placeholder「尚未配置 API Key」+ 主按钮「配置密钥」→ 展开输入行 +「保存并验证」（走现有 `setKey` + `testConnection`）。
- 已配置：掩码 + `已配置` chip；「测试连接」显示 loading → 成功显示延迟；「更换密钥」展开输入；「清除密钥」第一次点击变为「再次点击确认」，取消后恢复（沿用面板现有交互）。
- 验证失败：红色状态文字 + 错误消息；不阻塞其它设置。

### 7.5 自定义指令 / 会话 / 数据

- 「管理指令…」进入 **AI 指令子页**：内置 11 条只读列表、自定义指令增删改、导入 / 导出 JSON、新建 / 编辑表单；保存后行内计数同步刷新。
- 「清除本地会话」：确认框列出数量，默认**保留当前对话**、删除其余历史；完成后行内计数更新。
- 「清空最近记录」「清除 AI 数据」「打开数据目录」走现有 `clearRecent` / `deleteSession` / `revealInExplorer`；数据目录路径取自新增的 `paths.userData`。
- **设置备份导入**（`importSettingsBackup`）：`parseSettingsBackup` 返回 `{ patch, commands }`。自定义指令语义为「显式数组才覆盖」：来源显式提供 `aiCustomCommands` 数组（顶层备份字段或 `settings.aiCustomCommands`）→ 覆盖（`[]` 表示清空）；未提供（如裸 settings 对象）→ `commands = null`，保留现有指令，避免误清空。三种成功状态文案均含「已导入设置」并 toast「设置已导入」：
  - 未提供指令 →「已导入设置（备份未包含自定义指令，已保留现有指令）」；
  - 导入 N 条（N > 0）→「已导入设置，并导入 N 条自定义指令」；
  - 显式 `[]` →「已导入设置，已清空自定义指令」。
- 备份导入经 `applyImportedSettings` 交由主进程按 Settings 契约清洗并即时应用（外观 / 面板 / 设置页同步）；失败时设置不变，状态显示「导入失败：…」。

---

## 8. 设置项与代码映射

| 分区 | 行 | 控件 | 字段 | 阶段 |
| --- | --- | --- | --- | --- |
| 通用 | 主题 | seg | `theme` | P0 |
| 通用 | 恢复上次打开的文件夹 | switch | `restoreFoldersOnStartup` | P1（新字段） |
| 通用 | 启动时打开 | select | `startupMode` | P1（新字段） |
| 通用 | 默认视图（含实时渲染） | seg | `viewMode` | P0 |
| 通用 | 显示侧栏 | switch | `sidebarVisible` | P0 |
| 通用 | 侧栏宽度 | stepper | `sidebarWidth` | P0 |
| 编辑 | 正文字号 | stepper | `fontSize` | P0 |
| 编辑 | 编辑器字体 | seg | `editorFont` | P1（新字段） |
| 编辑 | Tab 宽度 | seg | `tabSize` | P1（新字段） |
| 编辑 | 自动换行 | switch | `wordWrap` | P1（新字段） |
| 编辑 | 自动保存 / 粘贴图片 / 文本上限 | 只读说明 | 固定行为 | P0 |
| 预览 | 7 套样式 | 卡片单选 | `previewStyle` | P0 |
| 预览 | 同步滚动 | switch | `previewSyncScroll` | P1（新字段） |
| 预览 | 内容宽度 | select | `previewWidth` | P1（新字段） |
| AI | API Key | 行内流程 | `api.ai.*` | P0（从弹窗迁移） |
| AI | 默认模型 | 模型卡 | `aiModel` | P0 |
| AI | 思考等级 | seg | `aiReasoningEffort` | P0 |
| AI | 上下文窗口 | select | `aiContextWindow` | P0 |
| AI | 最大输出 | select | `aiMaxOutputTokens` | P0 |
| AI | 默认附带当前文档 | switch | `aiIncludeContext` | P0 |
| AI | 自定义指令 | 行 + 管理弹窗 | `aiCustomCommands` | P0 |
| AI | 本地会话 | 行 + 清除 | `api.ai.listSessions/deleteSession` | P1（编排） |
| 快捷键 | 分组表 + 录制 | 可录制 / 冲突检测 / 恢复默认 | `settings.shortcuts`（默认表 + 覆盖） | P2 已实现 |
| 关于 | 版本 / 环境 / 语言 | 只读 | `bootstrap.appVersion` / `api.versions` | P0 |
| 关于 | 数据目录 | 行 + 打开 | `Bootstrap.paths.userData`（新增） | P1 已实现 |
| 关于 | 最近记录 / AI 数据 | 危险动作 | 现有 IPC | P1 已实现 |
| 关于 | 链接（LICENSE / 第三方 / GitHub） | `openExternal` | 常量 | P0 |

新增 Settings 字段（P1，全部需要同步 CONTRACTS / state-store 清洗 / 单测）：

```ts
restoreFoldersOnStartup: boolean   // 默认 true
startupMode: 'welcome' | 'last-file'   // 默认 'welcome'
editorFont: 'mono' | 'system'      // 默认 'mono'
tabSize: 2 | 4                     // 默认 2
wordWrap: boolean                  // 默认 true
previewSyncScroll: boolean         // 默认 true
previewWidth: 'comfortable' | 'wide' | 'full'   // 默认 'comfortable'
```

---

## 9. 实现映射（文件级）

| 文件 | 改动 |
| --- | --- |
| `src/renderer/js/settings.js`（新，P0） | 设置页控制器：打开/关闭/深链、分区路由、搜索、键盘与焦点陷阱、控件渲染与变更提交、恢复默认、AI Key / 模型 / 会话 / 指令子页、状态播报 |
| `src/renderer/index.html`（改） | 设置页静态骨架（6 分区 + AI 指令子页）：分区/行/控件保持声明式 `data-settings-*` 约定，便于 e2e 与后续维护；35 行设置不引入额外 schema 渲染层 |
| `src/renderer/index.html` | 新增 `#settings` 骨架（遮罩 + 左导航 + 右标题/滚动区/底栏）；工具栏加齿轮按钮；删除 `#ai-settings` 弹窗（迁移完成后） |
| `src/renderer/styles.css` | 新增「设置页」章节（约 350–450 行）：布局、行、控件、样式卡、搜索、响应式、动效；复用现有令牌 |
| `src/renderer/js/app.js` | `initSettings()` 接线；`ACTION_HANDLERS['open-settings']`；`onGlobalKeydown` 处理 `Ctrl+,`；`APP_MENU_DEFS` 帮助菜单加「设置…」、快捷键/关于改 action；`openSettings(page)` 传进 `initAiPanel` |
| `src/renderer/js/ai-panel.js` | 移除内部设置弹窗逻辑；`#ai-settings-open` → `ctx.openSettings('ai')`；Key/参数读写改由设置页调用同一 `api.ai.*` |
| `src/renderer/js/icons.js` | 新增 `pencil` / `eye` / `keyboard` / `external`（settings / search / info / close 已有） |
| `src/main/state-store.js` | P1 新字段默认值与清洗、`DEFAULT_SETTINGS` 同步 |
| `src/main/main.js` | `app:bootstrap` 增加 `paths.userData`（P1） |
| `src/main/e2e.js` | 新增设置页验收块（见 §11）；更新因「工具栏多一个入口」「AI 设置弹窗退役」而受影响的既有断言 |
| `tests/*.test.mjs` | 新字段清洗单测；`settings-schema` 的纯函数测（唯一 key、默认值、分区 id 稳定） |
| `docs/CONTRACTS.md` | Settings 新字段 + `Bootstrap.paths.userData`；菜单动作/入口说明 |
| `docs/CODEX-UI-DESIGN.md` | 新增 §13「设置页」视觉规范（本文件 §6 抽为正式条目） |
| `docs/APP-MENUBAR-SPEC.md` / `docs/RENDERER-SPEC.md` / `README.md` | 入口、文件清单、功能表更新；`docs/AI-PANEL-SPEC.md` 指向设置页 |

> 目录约定沿用现状：渲染层零构建、`index.html` + `styles.css` + ES Module，不引入框架/构建步骤。

---

## 10. 分阶段

| 阶段 | 范围 | 预估 |
| --- | --- | --- |
| **P0**（已实现） | 设置页骨架 + 搜索 + 键盘；迁移主题/视图/侧栏/字号/预览样式/AI 全部现有设置；入口（齿轮、Ctrl+,、帮助菜单、AI 面板深链）；AI 指令子页；快捷键页与关于页；旧 AI 设置/指令弹窗退役；e2e/单测同步 | `settings.js` ~950 行、CSS ~900 行、HTML ~470 行；单测 190 项；e2e 185 断言（含设置页专项） |
| **P1**（已实现） | 7 个新偏好字段 + 启动模式 + 编辑器字体/Tab/换行 + 同步滚动/宽度 + 会话清除 + 数据目录；契约/清洗/单测/响应式 | 已落地：`state-store` 清洗、`app.js` 应用函数、设置页控件与 e2e |
| **P2**（已实现部分） | 快捷键自定义 / 冲突检测 / 恢复默认、设置备份导入导出（JSON，不含 Key/会话） | 已落地：`shortcuts.js` + `settings-shortcuts.js` + `settings-backup.js` + 设置页 UI + 单测/e2e |
| **P2**（未做，明确延后） | 多语言 / 自动更新 | 多语言需全量 i18n；自动更新需代码签名与更新服务器，继续走 GitHub Releases |

**先做 P0 的理由**：现有 12 个字段已经足够撑起一个完整设置页；先统一入口与视觉，再逐步加新开关，可以避免「先加字段后搬家」的双倍回归成本。

---

## 11. 验收清单

**视觉**（对照设计图 + [CODEX-UI-DESIGN.md](CODEX-UI-DESIGN.md)）

- [ ] 深浅主题下：单色、发丝线、无渐变/彩色图标/大阴影；与现有工具栏、AI 面板密度一致。
- [ ] 1280×800 默认窗口与 900×600 最小窗口均无横向溢出；内容区可滚动、底栏固定。
- [ ] 7 套预览样式缩略图与真实预览一致（同一套 markdown-it + CSS 渲染）。
- [ ] `prefers-reduced-motion: reduce` 时无过渡。

**行为**

- [ ] 工具栏齿轮 / `Ctrl+,` / 帮助菜单 / AI 面板齿轮均能打开，且落点正确；Esc/×/完成/遮罩均可关闭。
- [ ] 任何控件变更 120ms 后落盘；重启应用后值保持；失败回滚并提示。
- [ ] 搜索：中文/英文/快捷键名均可命中；↑↓ + Enter 跳转；无结果状态正确；IME 组合输入不抖动。
- [ ] Key 流程：未配置→配置→测试→更换→清除（二次确认）；明文不出现在 DOM。
- [ ] 恢复本页默认值不重置密钥/会话；危险操作均有确认。
- [ ] 关闭后焦点回到触发元素；Tab 焦点不逃出面板；层级低于 toast、高于其它浮层。

**e2e（新增断言草案）**

1. 工具栏存在设置入口；点击 → `#settings` 可见，默认「通用」；`Ctrl+,` 打开/关闭。
2. 切到「预览」→ 点第 3 张样式卡 → `#app[data-preview-style]` 与设置持久化一致（复用现有样式断言）。
3. 「编辑」→ 字号步进 + / − → `fontSize` 与编辑器字号变量同步、上限/下限钳制。
4. 「通用」→ 主题「深色」→ `#app[data-theme=dark]`；再切回「跟随系统」行为不变。
5. 「AI 助手」→ 未配置 Key 状态；保存 mock Key → 「已配置」+ 测试连接成功；切页再回来状态保持。
6. 「AI 助手」→ 上下文窗口 128K → 发送 mock 请求，`/__last-request` 的 `instructions` 预算 meta 与设置一致（复用现有预算断言）。
7. 「AI 助手」→ 自定义指令计数正确；打开管理弹窗、保存一条 → 回到设置页计数 +1。
8. 「快捷键」→ 表内包含 Ctrl+S/Ctrl+Shift+A/Ctrl+, 等；搜索「侧栏」过滤出侧栏行。
9. 搜索「字号」→ 结果包含「编辑 › 正文字号」；Enter 跳转并高亮。
10. 「关于与数据」→ 版本号等于 `bootstrap.appVersion`；链接调用 `openExternal` 白名单。
11. 900×600 窗口：面板 `scrollWidth === clientWidth`；底栏「完成」可点。
12. 关闭设置后焦点回到齿轮；AI 面板齿轮深链到 AI 分区。
13. 回归：工具栏入口数量断言、AI 面板功能、预览样式菜单、自动保存、搜索/查找栏、右键菜单全部不变。

**单测**

- `settings-schema`：字段唯一、默认值与 `DEFAULT_SETTINGS` 一致、分区 id 稳定、每行控件类型合法。
- `state-store`：7 个新字段默认值/非法值清洗/持久化（与现有 sanitize 风格一致）。
- 契约一致性：`CONTRACTS.md` 的 Settings 字段与 `DEFAULT_SETTINGS` 对拍（沿用现有 `qa-ai-contract` 模式）。

---

## 12. 风险与对策

| 风险 | 对策 |
| --- | --- |
| e2e 大量断言依赖 `#ai-settings` / `#ai-commands` 弹窗 | 分两步提交：① 新增设置页并让旧弹窗仍可从设置页打开；② 断言迁移完成后再删旧 DOM。每步跑 `npm run smoke`。 |
| 迁移后 `help:shortcuts` / `help:about` 的原生命令仍被 `runMenuCommand` 引用 | 菜单项先改 action 指向设置页；`app:menu-command` 里的分支保留一个版本（兼容），P1 再删。 |
| 工具化断言「工具栏只保留 5 个入口」被破坏 | 这是设计变更的**预期结果**：同步更新 e2e 与 README/CODEX-UI-DESIGN 的旧约束（新增入口需在规范中登记）。 |
| 新字段破坏旧 `state.json` | 全部新字段有默认值且 `sanitizeSettings` 容错；缺字段回落默认，损坏文件仍是现有回退逻辑。 |
| 搜索过滤使 IME/焦点抖动 | `compositionstart/end` 门控；搜索只读 schema，不触发设置写入。 |
| 设置页与快捷入口状态不一致 | 单一数据源 `state.settings`；设置页与快捷入口都读写同一字段，关闭后刷新控件值（`refreshFromSettings()`）。 |
| 面板过高在 900×600 溢出 | `min(1000px, 100vw - 48px) × min(664px, 100vh - 48px)` + 内容滚动；e2e 断言无横向滚动。 |
| 新增 P1 字段需要同时改契约/清洗/单测 | 一次集中改：CONTRACTS 表格 + STATE 测试 + e2e；字段命名与 README 同步。 |

---

## 13. 参考链接

- Codex app 设置（官方文档非官方镜像）：<https://github.com/crasuna/openai-dev-docs-cn-mirror/blob/main/docs/mirror/codex/app/settings.md>
- Codex developer settings（settings 总览 / agent 配置 / config.toml）：<https://raw.githubusercontent.com/mehmetbaykar/codex-docs-skill/main/skills/codex-docs/references/developer-settings.md>
- Codex App 中文图文（设置-常规 / Appearance / Approval 与 Sandbox）：<https://cloud.tencent.com.cn/developer/article/2646848>
- Hermes Desktop 用户指南（设置索引、分类、作用域、窄屏）：<https://github.com/NousResearch/hermes-agent/blob/bf0203a794a07aac3ff764972ab9087baa4e4f4e/website/docs/user-guide/desktop.md>
- Hermes Desktop 设置体验 issue（分类与导航打磨）：<https://github.com/NousResearch/hermes-agent/issues/167930>
- Hermes Capabilities 页与响应式导航 PR：<https://github.com/NousResearch/hermes-agent/pull/57590>
- agentmux Settings Modal 规格（左栏 tab、registry、混合 apply、危险确认）：<https://raw.githubusercontent.com/agentmuxai/agentmux/main/docs/specs/settings-modal.md>
- MulmoTerminal 设置分类重构（24 → 9 组/24 tab）：<https://github.com/receptron/mulmoterminal/blob/5bfa02422ba7bc4493776924baa7fe1e361a3466/plans/feat-1563-settings-categories.md>
- Kun Settings UI polish（23 分类、按钮层级、触达尺寸、窄屏）：<https://github.com/KunAgent/Kun/blob/master/docs/settings-ui-polish.md>
- agent-native toolkit 的 Settings 方向（稳定路由、搜索锚点）：<https://raw.githubusercontent.com/builderio/agent-native/89e73f0e8989598f767b9ffc2e1aa2958766bd1a/packages/core/src/templates/chat/.agents/skills/agent-native-toolkit/SKILL.md>

---

## 14. 实现记录（P0，2026-12-12）

### 14.1 已落地

| 项 | 说明 |
| --- | --- |
| 设置页骨架 | `#settings`：遮罩 + 左侧 6 分区导航（含搜索）+ 右侧标题/内容/底栏；`Ctrl+,` / 工具栏齿轮 / 帮助菜单「设置…」/ AI 面板齿轮（深链 AI 分区） |
| 通用 / 编辑 / 预览 | 主题三态、默认视图、侧栏显隐与宽度、正文字号、7 套预览样式卡片、固定行为说明、安全说明 |
| AI 助手 | API Key 掩码 + 测试 / 更换 / 清除（二次确认）、默认模型卡片、思考等级、上下文窗口、最大输出、默认附带当前文档、本地会话计数与清除（二次确认）、隐私说明 |
| AI 指令子页 | 内置 11 条只读表 + 自定义指令列表 / 新建 / 编辑 / 删除 / 导入文件 / 剪贴板导入 / 导出 JSON；沿用 `ai-commands.js` 的清洗与上限（40 条） |
| 快捷键 / 关于 | 只读分组快捷键表；版本 / 运行环境 / 许可证 / 第三方 / 项目主页 / 更新日志链接；隐私说明 |
| 旧界面退役 | `#ai-settings`、`#ai-commands` 两个弹窗 DOM 与 `ai-panel.js` 内对应逻辑删除；面板所有「设置」入口走 `deps.openSettings(page)` |
| 工程 | `settings.js` 新增；`app.js` 接线（入口 / 快捷键 / 保存 / 面板同步）；`styles.css` 新增设置页章节；`icons.js` 新增 pencil/eye/keyboard/external/chevronLeft；e2e 专项断言与单测（`tests/qa-settings-page.test.mjs`） |
| P1 偏好 | `restoreFoldersOnStartup` / `startupMode` / `editorFont` / `tabSize` / `wordWrap` / `previewSyncScroll` / `previewWidth`：设置页控件 + 启动恢复逻辑 + 编辑器 Tab/字体/换行 + 预览同步/宽度 + `Bootstrap.paths.userData` 与「本机数据」 |
| P2 快捷键 | 17 个应用级动作可自定义；默认表 + `settings.shortcuts` 覆盖；录制 / 冲突检测 / 行重置 / 全部恢复；编辑器内置键位为保留键；`app.js` 全局 keydown 改为映射驱动；设置页打开时只放行 `app:settings`（含改绑），其余 Ctrl/Meta 组合捕获隔离且不阻止默认编辑 |
| P2 设置备份 | 「关于与数据 → 设置备份」复制 JSON 导出、文件/剪贴板导入；只含可移植偏好（不含 Key、会话、最近列表、已打开文件夹、窗口位置），导入经主进程清洗并即时应用；自定义指令按「显式数组才覆盖 / `[]` 清空 / 未提供保留」处理，三种成功状态文案均含「已导入设置」 |

### 14.2 与设计稿的差异（有意）

- 预览样式缩略图使用 CSS 抽象缩略图（与设计图一致），不实时渲染 markdown 样例：避免 7 个缩略图各自实例化 markdown-it 与样式作用域，保持设置页打开开销 <16ms；真实预览仍用原样式。
- 设置页不引入 `settings-schema.js`：当前 6 分区 / 约 35 行采用静态 HTML + 单控制器，减少一层动态渲染；搜索、键盘、e2e 均由 `data-settings-*` 约定驱动。行数增长到 60+ 时再考虑 schema 化。
- P1 / P2 已全部按 §4 / §8 落地；页面没有假开关。
- 快捷键自定义**有意只覆盖应用级动作**：编辑器内置键位（Ctrl+Z/X/C/V/A/B/I/K、Tab、Enter 等）不参与自定义，避免破坏编辑体验；录制时与保留键位或其它动作冲突会被拒绝。
- 设置备份**有意不含** API Key、AI 会话、最近列表、已打开文件夹与窗口位置：前两者敏感，后三者机器相关。
- 设置备份导入对自定义指令采用「**显式提供才覆盖**」：裸 settings 备份不会清空现有指令，只有显式空数组才清空；避免换机导入偏好时误删本机自定义指令。

### 14.3 验证（2026-12-12 历史记录）

> 下列数字为 2026-12-12 设置页落地时的历史记录；当前基线以 `README.md` 测试区与 `npm test` 为准。

- `npm run check`：70/70 源文件语法通过。
- `npm test`：207/207（设置页契约、快捷键纯函数、设置备份纯函数、P1/P2 清洗与持久化等）。
- `npm run smoke`：196/196 断言 + 阶段二关闭自动保存；设置页专项覆盖 P0 12 项 + P1/P2 10 项（启动偏好 / 字体 / Tab / 换行 / 预览同步与宽度 / 数据目录 / 清空最近 / 快捷键录制与冲突 / 恢复默认 / 设置备份导入导出）。
- 截图：`24-settings-ai`、`25-settings-general`、`26-settings-ai-dark`、`27-settings-commands`（`artifacts/e2e/screenshots/`，稳定副本见 `docs/screenshots/`）。

### 14.4 后续 / 明确延后

- **多语言 / 英文界面**：需要全量 i18n（界面字符串、菜单、状态栏、AI 面板、设置页），单独立项；当前界面语言仍为简体中文。
- **自动更新 / 检查更新**：需要代码签名与更新服务器（当前安装包未签名），继续通过 GitHub Releases 手动更新；关于页提供「查看更新日志」。
- 若设置项增长到 60+，把静态 HTML 抽为 `settings-schema.js` 并保留现有 `data-settings-*` 选择器。
