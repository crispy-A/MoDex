# MoDex · 轻量化 Markdown 编辑器

<p align="left"><img src="assets/icon.png" width="88" alt="MoDex Logo"></p>

> 本地优先的 Markdown 桌面编辑器：编辑、实时预览、文件与文件夹管理，纯离线、无需账号。
> 界面采用 Codex 风格的单色设计语言：发丝线分区、精密排版、低装饰、键盘优先。
> 可选接入 **DeepSeek AI 写作助手**（右侧对话面板，Responses API，API Key 仅加密保存在本机）。
> 支持自定义应用级快捷键、导出 / 导入设置备份；偏好全部保存在本机。
> 基于 Electron（渲染层原生 ES Modules；实时渲染模式使用仓库内 CodeMirror 6 离线打包产物，运行时零构建）。

![MoDex 界面](docs/screenshots/18-single-navbar.png)

## 功能

| 分类 | 能力 |
| --- | --- |
| 导航 | **单条 40px 导航栏**：原生菜单栏已隐藏并合并进工具栏（文件/编辑/视图/帮助 自绘下拉 + 视图切换 + 主题 + AI + 设置齿轮），保留原生快捷键 |
| 预览样式 | **7 套内置 Markdown 预览样式**（Codex 极简 / GitHub / Vue / Notion / 飞书 / Tailwind Typography / 报刊衬线），「视图 → 预览样式」切换、持久化、重启恢复，深浅主题各自适配 |
| AI 助手（可选） | **右侧 AI 对话面板**：DeepSeek Responses API 流式对话、思考折叠、停止生成、错误重试、模型切换（deepseek-flash / deepseek-v4-pro）、当前文档上下文、**选中文字 →「添加到对话」引用 chip**（随下一条消息发送，预览区的选择也可引用）、本地会话历史；API Key 用系统密钥环加密存储、只在主进程使用（入口：工具栏 AI 图标 / `Ctrl+Shift+A`；AI 设置与 Key 配置在统一设置页，面板 header 齿轮深链「AI 助手」分区） |
| AI 指令 | **内置 11 条 + 自定义指令**（润色 / 润色全文 / 续写 / 扩写 / 缩写 / 中英互译 / 修正错别字 / 转表格 / 总结 / 大纲）：每条指令声明**附带内容** `scope`（选区 / 当前文档 / 不附带）与**回答去向** `apply`（`replace` 替换选区 / `insert` 插入到光标 / `append` 追加到文末 / `document` 整篇替换 / `none` 仅回答），两者独立；如续写 = 附带当前文档 + 追加到文末，整理为表格 = 附带选区 + 替换选区；入口有三处——欢迎区快捷卡片、输入框 `/` 命令菜单（按名称过滤，↑↓ Enter）、**编辑器右键菜单「AI · …」**；自定义指令在设置页「AI 指令」子页增删改、导入 / 导出 JSON，只保存在本机 |
| 写回文档 | **编辑区审阅态**：明确要求润色 / 续写 / 扩写 / 缩写 / 翻译 / 修正 / 润色全文 / 整理时，AI 的修改直接在**编辑区原位**以行级 diff 呈现（删除行红底、新增行绿底，多处修改逐块勾选），悬浮条选择**保留 / 撤销 / 重新生成**；保留后一次写入（`replace` 替换选区，其余整篇写入），**Ctrl+Z 一次回退**（toast 也可撤销）；续写 / 追加按原文结尾自动补空行；超 5000 行长文不逐块对比，审阅层显示「文档过长」并需显式点**直接替换**才写回；回答被截断或连接提前结束不写回；Esc 或切换文档 = 撤销；普通提问不改文档 |
| 自动保存 | **切换文件 / 新建 / 关闭文档 / 关闭软件时自动保存**：有路径静默写盘，未命名走另存为；保存失败或取消则中止操作、不丢数据（关闭软件不再弹保存询问）。**停止修改 10 秒也会自动保存一次**（有路径的文档静默写盘；未命名文档只提示、不弹窗；外部修改冲突仍会确认） |
| 工作区 | **同时打开多个文件夹**（Codex 项目列表式侧栏）：文件夹可展开/折叠/切换、从列表移除（不删除磁盘文件）、启动时可恢复上次打开的文件夹（可在设置中关闭）；每个文件夹独立监听外部变更 |
| 编辑 | Markdown 源码编辑、Tab 缩进、Enter 自动续写列表、加粗/斜体/链接/行内代码快捷键、查找（Ctrl+F）、**粘贴 / 拖入图片**（自动存到文档目录 `assets/` 并在光标处插入相对引用，Ctrl+Z 可撤销；未命名文档先另存为） |
| 预览 | 实时渲染（标题/列表/任务列表/表格/引用/代码块/图片/链接）、标题锚点、编辑与预览按比例双向滚动同步 |
| 实时渲染 | **第 4 种视图模式**：在编辑区原地把 Markdown 块渲染为 HTML（标题、段落、列表、任务列表、表格、引用、代码块、图片、分割线）。**源码仍是唯一事实源**：光标 / 选区所在的块显示 Markdown 源码，其余块渲染；按 Enter 离开 `# 标题` 后自动显示一级标题，点击已渲染块回到源码编辑；保存 / AI 写回 / 版本哈希仍针对原文，无 DOM↔Markdown 往返损失。支持通过 `Ctrl+4`、视图菜单或设置切换；**实时模式下隐藏编辑 / 分栏 / 预览三态切换**，需通过设置、视图菜单或 `Ctrl+1/2/3` 返回 |
| 视图 | 编辑 / 分栏 / 预览 / 实时渲染四种模式，侧栏可拖拽显隐与调宽，编辑/预览分隔条可拖拽；实时模式为单栏编辑面 |
| 设置 | **统一设置页**：Codex 式左侧分组导航（通用 / 编辑 / 预览 / AI 助手 / 快捷键 / 关于与数据 6 分区）+ 搜索 + 即改即存；AI 指令改为设置子页；**启动**（恢复上次文件夹 / 启动时打开欢迎页或上次文件）、**默认视图**（编辑 / 分栏 / 预览 / 实时渲染，切换立即生效并持久化）、**编辑器**（字体等宽或系统 / Tab 宽度 / 自动换行）、**预览**（同步滚动 / 内容宽度）、**快捷键自定义**（录制 / 冲突检测 / 恢复默认）、**设置备份**（导出 / 导入 JSON，不含 API Key 与会话）、**数据目录与最近记录**（打开目录 / 清空）；入口：工具栏最右齿轮 / `Ctrl+,` / 帮助菜单 |
| 文件 | 新建文档、打开文件（对话框/文件树/系统二次打开）、保存（Ctrl+S）、另存为（Ctrl+Shift+S）、关闭文档；工具栏为品牌/侧栏/应用菜单 + 视图/主题/AI/设置，操作入口保留在菜单与快捷键 |
| 数据安全 | 保存前比对磁盘**内容哈希版本**（sha256）：外部修改提示「覆盖保存 / 重新加载 / 另存为… / 取消」，外部删除提示「重新创建 / 另存为… / 取消」；当前文件被外部修改时干净文档自动重载、脏文档显示顶部提示条（重新加载 / 保留我的修改 / 另存为… / 关闭），被外部删除时显示提示条（重新创建 / 另存为… / 关闭）；关闭/切换文档与关闭软件自动保存、不弹保存询问（仅删除当前文件前保留「保存 / 不保存 / 取消」确认） |
| 文件夹 | 打开文件夹、文件树按需展开、外部变更自动刷新（fs.watch） |
| 文件管理 | 新建 Markdown 文件、新建文件夹、重命名、删除到系统回收站（仅删空文件夹，带确认）、在资源管理器中显示、复制路径 |
| 体验 | 浅色/深色主题、字号缩放、最近打开记录、窗口位置记忆、未保存修改提醒、操作 toast 提示 |
| 安全 | IPC 来源校验（仅 app://bundle 主窗口）、contextIsolation、自定义 `app://` 协议、严格 CSP、无 Node 直连、Markdown 禁止原始 HTML、本地图片扩展名白名单 + 图片响应 CSP |

## 界面预览

| 分栏（浅色） | 分栏（深色） |
| --- | --- |
| ![浅色](docs/screenshots/03-split-light.png) | ![深色](docs/screenshots/06-split-dark.png) |

| 预览模式 | 右键菜单 |
| --- | --- |
| ![预览](docs/screenshots/04-preview-light.png) | ![菜单](docs/screenshots/08-context-menu.png) |

| 欢迎页 | 最小窗口 900×600 |
| --- | --- |
| ![欢迎](docs/screenshots/01-welcome.png) | ![最小窗口](docs/screenshots/11-min-window.png) |

| 查找（浮层） | 未保存状态 |
| --- | --- |
| ![查找](docs/screenshots/12-findbar.png) | ![未保存](docs/screenshots/13-dirty.png) |

| 多文件夹工作区（Codex 项目列表式） | 文件夹根菜单 |
| --- | --- |
| ![多文件夹](docs/screenshots/14-multi-root.png) | ![根菜单](docs/screenshots/15-root-menu.png) |

| 单条导航栏 + 应用菜单 | 单条导航栏全貌 |
| --- | --- |
| ![应用菜单](docs/screenshots/17-app-menu.png) | ![单条导航栏](docs/screenshots/18-single-navbar.png) |

| 预览样式菜单（7 套） | GitHub 文档风 |
| --- | --- |
| ![预览样式菜单](docs/screenshots/21-preview-style-menu.png) | ![GitHub 风](docs/screenshots/19-preview-style-github.png) |

| 深色 + Vue 文档风 |
| --- |
| ![深色 Vue 风](docs/screenshots/20-preview-style-dark.png) |

| AI 写作助手（浅色） | AI 写作助手（深色，流式回答） |
| --- | --- |
| ![AI 面板浅色](docs/screenshots/22-ai-panel-light.png) | ![AI 面板深色](docs/screenshots/23-ai-panel-dark.png) |

| 设置页 · AI 分区（浅色） | 设置页 · 通用分区（浅色） |
| --- | --- |
| ![设置页 AI 分区](docs/screenshots/24-settings-ai.png) | ![设置页通用分区](docs/screenshots/25-settings-general.png) |

| 设置页 · AI 分区（深色） | 设置页 · AI 指令子页 |
| --- | --- |
| ![设置页 AI 分区深色](docs/screenshots/26-settings-ai-dark.png) | ![设置页 AI 指令子页](docs/screenshots/27-settings-commands.png) |

| 实时渲染（输入 `# 标题` + 回车后） |
| --- |
| ![实时渲染](docs/screenshots/28-live-render.png) |

> **截图口径（29 个文件 / 28 张现行）**：`docs/screenshots/` 共 29 个 PNG。其中 `24-ai-settings.png` 是 v1.1 及更早版本的旧「AI 设置」弹窗历史截图（v1.2 统一设置页后该弹窗已退役，保留用于 `docs/QA-REPORT.md` §17 引用）；现行有效截图为 **28 张**，由 `npm run smoke` 生成。`docs/screenshots/SHA256SUMS.txt` 记录当前 28 张的 SHA256；`npm run screenshots:sync` 从 `artifacts/e2e/screenshots/` 同步并写清单，`npm run screenshots:check` 只读校验（已纳入发版 checklist）。

## 设计语言（Codex 风格）

- **单色体系**：黑白灰承担全部层级，仅一个低饱和石板蓝用于焦点/选中/链接，无彩色图标、无渐变、无发光。
- **单条导航栏**：隐藏 Windows 原生菜单栏，文件/编辑/视图/帮助 与品牌、视图切换、主题、AI、设置同处一条 40px 工具栏（应用菜单对象仍保留以维持原生快捷键）。
- **发丝线分区**：面板之间用 1px 边框而不是阴影；阴影只给右键菜单、查找栏、toast 等浮层。
- **精密排版**：UI 12.5px、微标签 10.5px 大写 + 0.08em 字距、路径与状态用等宽字体；树行 24px、状态栏 24px、工具栏 40px。
- **暖白/近黑中性色**：浅色为纸感暖白（`#fafaf8`），深色为近黑中性（`#0e0e0f`），整体低饱和。
- **克制微交互**：hover 仅 2–4% 明度浮起，激活项用左缘 2px 竖线或底部下划线，过渡 120ms ease-out；菜单/面板/消息出现为
  ≤200ms 的轻量淡入/滑入，侧栏与 AI 面板开合有 190ms 列宽过渡，按钮按压 90ms `scale(.97)`；`prefers-reduced-motion` 时全部关闭。
- **默认窗口比例**：1280×800（16:10），贴近 Codex 桌面窗口的宽高比例；用户调整后仍记忆恢复。
- 完整设计规范见 [docs/CODEX-UI-DESIGN.md](docs/CODEX-UI-DESIGN.md)。

## 运行

```powershell
cd MoDex
npm install      # 首次安装 electron / markdown-it（vendor）/ sharp（图标生成）/ rcedit（写 exe 资源）
npm start        # 启动应用
```

> `npm start` 通过 `scripts/start.mjs` 拉起 Electron，并会清除继承的 `ELECTRON_RUN_AS_NODE`
> 环境变量，避免 Electron 被当成 Node 解释器执行。

## AI 写作助手（可选，需自备 DeepSeek API Key）

- 打开：工具栏右侧 AI 图标或 `Ctrl+Shift+A`（也可从「视图 → AI 写作助手」）；面板可拖拽宽度、收起为 40px 侧条。侧条不再提供独立展开按钮：点侧条顶部的 AI 标识、工具栏 AI 图标，或侧条内的「新对话 / 历史」即可展开。
- 首次使用：点面板 header 的齿轮（深链设置页「AI 助手」分区），或工具栏齿轮 / `Ctrl+,` 打开设置页 → 「配置密钥」→ 粘贴 [DeepSeek API Key](https://platform.deepseek.com/api_keys) → 「保存并验证」；
  Key 使用系统密钥环（Electron `safeStorage` / Windows DPAPI）加密后保存在本机 `userData/ai/api-key.bin`，
  **不会写入文档、不会进仓库、日志不记录**，渲染层只能看到掩码后的 `••••••••xxxx`。
- 模型：`deepseek-flash`（默认，快）/ `deepseek-v4-pro`（更强推理）可在面板内临时切换；**默认模型**在设置页「AI 助手」分区选择。
- 生成参数：设置页「AI 助手」分区可调**上下文窗口**（自动 1M / 32K / 64K / 128K / 256K / 512K / 1M，默认 128K）、
  **最大输出 token**（4K–384K，默认 8K）、**思考等级**（关闭 / 低 / 高（默认）/ 最高）。
  数值上限取自 DeepSeek 官方（两个模型均为上下文 1M、单次输出 384K），超出窗口时自动裁剪最早消息。
- 能力：多轮对话、流式回答、思考过程折叠、停止生成、错误重试、Markdown/代码块渲染与复制、**AI 指令**（见下）、当前文档上下文开关、本地会话历史（最多 200 个）。
- **AI 指令与写回**：内置 11 条指令（润色选中 / 续写 / 扩写 / 缩写 / 译成英文 / 译成中文 / 修正错别字 / 润色全文 / 整理为表格 / 总结当前文档 / 生成文档大纲）。每条声明**附带内容** `scope`（`selection` 选区 / `document` 当前文档 / `none` 不附带）与**回答去向** `apply`（`replace` 替换选区 / `insert` 插入到光标 / `append` 追加到文末 / `document` 整篇替换 / `none` 仅回答），两者独立；`resolveEditPlan` 统一归一上下文与前置条件（`replace` 需选区、写回类需文档；实际附带选区时也需选区）。内置指令中**续写 = 附带当前文档 + 追加到文末**，**整理为表格 = 附带选区 + 替换选区**。
  写回类指令（`apply ≠ none`）会在提示词末尾自动追加输出约束（片段类「只输出正文」、全文类「输出完整文档」），回答完成后**在编辑区原位进入审阅态**：行级 diff 逐处勾选，悬浮条「保留 / 撤销 / 重新生成」，长文显示「文档过长」并需显式点**直接替换**才写回。`append` / `insert` 先按原文合成整篇再写回（追加分隔规则：空原文直拼；原文以 `\n\n` 结尾直拼、以单个 `\n` 结尾补一个 `\n`、否则补 `\n\n`；不修改原文）。保留后经 `execCommand('insertText')` 写入原生撤销栈，Ctrl+Z 一次回退；Esc 或切换文档即撤销。空回答、回答被截断（`incomplete`）或连接提前结束（`NETWORK`）均不写回并提示重试；普通提问不改文档。
  自定义指令（最多 40 条）在设置页「AI 指令」子页增删改、导入 / 导出 JSON（AI 面板输入框工具条的「管理指令…」深链直达），持久化在 `settings.aiCustomCommands`（主进程清洗）；写回类自定义指令同样进入审阅态。
  入口：欢迎区快捷卡片、输入框 `/` 命令菜单、编辑器右键菜单「AI · …」。契约见 `docs/AI-PANEL-SPEC.md` §3.11（指令字段与清洗）与 §3.12（写回语义与审阅态）。
- 网络与隐私：所有请求由主进程通过 Electron `net.fetch` 发出（走系统代理），渲染层没有网络权限；
  只有打开「当前文档」上下文开关（或快捷提问）时才会把当前文档内容发给 DeepSeek，发送量受「上下文窗口」预算约束
  （默认 128K 窗口下约 10 万字符，最大约 50 万字符，超出截断）。
- 未配置 Key 时应用完全离线可用，AI 面板会引导配置；测试/CI 使用本地 mock SSE 服务，不需要真实 Key。

## 下载（GitHub Releases）

- **Windows 安装包**：[MoDex-1.3.0-setup.exe](https://github.com/crispy-A/MoDex/releases/download/v1.3.0/MoDex-1.3.0-setup.exe)（94.8 MB）
- **绿色便携版**：[MoDex-1.3.0-win32-x64-portable.zip](https://github.com/crispy-A/MoDex/releases/download/v1.3.0/MoDex-1.3.0-win32-x64-portable.zip)（132.1 MB，解压即用）
- 校验文件（`.sha256`）与安装包/便携版同一 Release 页面提供；更新说明见 [docs/RELEASE-NOTES-v1.3.0.md](docs/RELEASE-NOTES-v1.3.0.md)。
- 仓库不再提交二进制文件（安装包/便携版通过 [Releases](https://github.com/crispy-A/MoDex/releases) 分发），保持仓库轻量。

## 打包便携版

```powershell
npm run package
# 产物：release/MoDex-1.3.0-win32-x64/MoDex.exe
```

打包脚本复用 `node_modules/electron/dist` 已解压的运行时，**只把 `src/` 与 `assets/` 放进
`resources/app/`**，无需 electron-builder、无需联网下载，产物为绿色免安装目录，双击 exe 即用。
`docs/`（设计规范、SAVE-SPEC、QA 报告）属于仓库资产，不会进入发行包。

## Logo

- 品牌标识「光标 M」：近黑圆角磁贴 + 暖白几何 M + 石板蓝输入光标；矢量源 `assets/logo/modex-logo.svg`。
- 统一用于窗口/任务栏、桌面与开始菜单快捷方式、`MoDex.exe` 文件图标与安装包（打包时用 rcedit 写入）。
- 重新生成：`npm run icons`；设计说明与候选对比见 [docs/LOGO.md](docs/LOGO.md)。

## 生成 Windows 安装包

```powershell
winget install JRSoftware.InnoSetup   # 首次：安装 Inno Setup 6（仅构建机需要）
npm run installer
# 产物：release/MoDex-1.3.0-setup.exe（约 94.8 MB）
```

![安装向导](docs/installer/installer-wizard.png)

- 按用户安装到 `%LOCALAPPDATA%\Programs\MoDex`，**无需管理员权限**；创建开始菜单/桌面快捷方式与标准卸载程序；
- 升级使用固定 AppId 覆盖安装；**卸载保留** `%APPDATA%\MoDex`（设置、AI 会话与加密后的 API Key），重装自动恢复；
- 安装包未签名，首次运行 SmartScreen 可能提示「未知发布者」；桌面/开始菜单图标为 MoDex Logo；详细说明、构建参数与验证记录见
  [docs/INSTALLER.md](docs/INSTALLER.md)。
- **v1.3.0 发布时**已用「安装 → 已安装 exe 跑完整两阶段 smoke → 静默卸载」验证清理干净；便携版与已安装 exe 的 smoke 均通过（具体断言数、文件数、哈希与体积见 [docs/INSTALLER.md](docs/INSTALLER.md)）。
- 安装包与便携版通过 **GitHub Releases** 分发（含 `.sha256` 校验）；仓库只保留源码与构建脚本，二进制不入库。

## 测试与验收

```powershell
npm test                                   # 单元测试：文件系统 / 保存服务 / 状态 / AI 指令 / 协议与预算 / 审阅态纯函数（ai-commands、ai-responses、ai-service、ai-store、diff、session-snapshot、qa-ai-contract）/ 设置页（qa-settings-page）/ 快捷键（shortcuts、settings-shortcuts）/ 设置备份（settings-backup）/ 实时渲染（live-blocks、live-proxy、live-mode-contract）/ 预览源码映射（preview-source-map）/ 主进程与渲染修复（main-hardening、qa-main-security、qa-render-fixes、qa-render-helpers、qa-editor）/ 安全回归 / 契约一致性（283 项）
npm run check                              # 语法门禁：src / scripts / tests 下全部 JS/MJS 可解析（86 个文件）
npm run build:live                         # 重新生成实时渲染编辑器 CM6 离线 bundle（修改 src/renderer/live/ 后执行）
npm run check:live                         # 校验已提交 bundle 与源码一致（CI 门禁）
npm run screenshots:sync                   # npm run smoke 后同步 28 张截图到 docs/screenshots/ 并写 SHA256SUMS.txt
npm run screenshots:check                  # 校验 docs/screenshots/ 与 artifacts/e2e/screenshots/、SHA256SUMS.txt 一致
npm run smoke                              # 两阶段端到端验收：界面断言 239 项 + 关闭自动保存
npm run smoke -- --app "release/MoDex-1.3.0-win32-x64/MoDex.exe"   # 验收打包产物
```

> CI：`.github/workflows/ci.yml` 在 `windows-latest` 上执行 `npm ci --ignore-scripts` → `npm run check` → `npm run check:live` → `npm test`；
> E2E 需要真实桌面窗口，保持为本地/发布前门禁。

`npm run smoke` 会：

1. 在 `artifacts/e2e/workspace/` 生成一套示例 Markdown 工作区（含图片、子目录、表格、任务列表）；
2. 用隔离的 `--user-data` 启动应用，执行 `src/main/e2e.js` 中的端到端驱动；
3. 验证初始化、文件树展开/点击打开、打开文档、Markdown 渲染（含 `app://file` 本地图片）、四种视图（含实时渲染）、深浅主题、
   全局快捷键、查找栏、编辑保存落地、右键菜单、侧栏 UI 新建文件、新建文件/文件夹、刷新、重命名、删除到回收站、
   最小窗口布局、设置持久化、**AI 面板（本地 mock Responses 服务）**等 **239 项断言**（含多文件夹工作区、精简工具栏、
   单条导航栏与应用菜单、自动保存（切换 / 关闭 / **空闲 10 秒**）、7 套预览样式切换、AI 流式/停止/错误/历史/上下文、**外部修改自动重载与提示条**、
   **父目录改名后已打开文档的路径迁移**、**AI 指令与写回文档**：快捷卡片 / `/` 菜单 / 编辑器右键（不抢焦点）/ 自定义指令持久化 /
   **编辑区审阅态**（原位 diff / 保留 / 撤销 / 重新生成）、**粘贴图片**：拦截 → 落盘 `assets/` → 光标处插入相对引用 → 预览加载 → Ctrl+Z 撤销、
   **设置页专项**：齿轮 / `Ctrl+,` / 主题 / 默认视图 / 侧栏 / 字号 / 7 套样式卡 / 搜索跳转 / 快捷键与关于分区 / Esc 焦点还原 /
   900×600 面板不溢出 / 旧 AI 设置与指令弹窗退役；**P1/P2 专项**：启动偏好持久化、编辑器字体 / Tab 4 空格实际生效 / 自动换行、
   预览同步滚动与内容宽度、数据目录与最近记录、清空最近记录、快捷键录制（旧键失效 / 新键生效）与冲突拒绝、全部恢复默认、
   设置备份导出 / 导入）；
   **本轮新增（2026-12-16 起）**：续写 append 审阅与 Ctrl+Z 撤销、incomplete / 提前 EOF / 空回复不写回（incomplete 随会话持久化）、长文 oversize 仅「直接替换」写回、应用菜单编辑命令保焦点、多行 Tab/Shift+Tab 与空列表项回车可撤销、设置页快捷键隔离与 `app:settings` 改绑放行、设置备份三态导入（保留 / 清空 / 覆盖）、`saveImage` 目录白名单 / base64 / 解码前 20MB 校验、原子替换 / 删除重建后当前文件监听仍有效、渲染进程崩溃后关窗 3s 内放行；**实时渲染模式**：Ctrl+4 / 设置页切换、实时模式隐藏三态切换、输入 `# 标题` 后 Enter 自动渲染 H1、Ctrl+Z 撤销、共享查找栏、AI 选区进入审阅态并恢复、切回分栏；**预览选区写回**：预览渲染 DOM→源码映射，保留 textarea 旧选区时预览选中「苟且」→ 润色仍替换到正确位置，自定义 selection+insert 按映射选区末尾写入并可撤销；
4. 第二阶段的关闭验证：再启动一次应用，打开文件 → 编辑 → 触发窗口关闭，断言**无保存询问**、进程正常退出且内容落盘；
5. 把截图（**28 张**）写入 `artifacts/e2e/screenshots/`（稳定副本在 `docs/screenshots/`；该目录另保留 1 张 v1.1 历史截图，见上文「截图口径」），结果写入 `artifacts/e2e/results.json`，
   两阶段全绿才返回 0。AI 部分通过 `--ai-base-url` 指向 `scripts/smoke.mjs` 启动的本地 mock 服务，不调用真实 API。

### 独立 QA 审计

`docs/QA-REPORT.md` 是独立 QA 成员的验收报告：需求覆盖证据表、安全审计（CSP 实测、7 类 XSS 载荷、
40 项路径/文件名边界、`app://` 协议 22 项、原生对话框 6 项）、健壮性边界与缺陷分级。
该报告是 **v1.0.0 审计快照**，当时累计通过 **500 项**检查（86 单测 + 141 端到端 + 30 AI 助手专项 + 20 预览样式专项 +
24 单条导航栏专项 + 100 CDP 运行时审计 + 23 更名/设计还原 + 18 多文件夹专项 + 17 加固复验 + 14 自动保存专项 +
11 行内编辑竞态复验 + 16 微动效专项）；
P0=0、P1=0；P2 中的「外部修改覆盖」「IPC 来源校验」「CSP 补全」「图片响应 CSP」「第二实例打开」已修复，
其余 P2 为不阻塞的后续建议。*（报告中的「轻墨」为更名前名称，即本产品 MoDex。）*
**v1.1 起的增量**（AI 生成参数、回收站失败中止、并发打开令牌、主进程安全模块单测、AI 指令与写回、统一设置页、设置页 P1/P2 偏好与快捷键自定义等）不在该快照内。
**2026-12-16 修复批次**（未发版）进一步补齐：AI 写回语义重构（续写追加 / 整理为表格替换）、提前 EOF / 空回复 / incomplete 不写回且 incomplete 随会话持久化、长文 oversize 显式确认、BUSY 竞态；设置备份对裸 settings 保留现有指令、启动恢复状态一致、设置页快捷键隔离与 `app:settings` 改绑、菜单保焦点、多行缩进 / 空列表回车可撤销、保存期间外部变更重放；`saveImage` 目录白名单与 base64 严格校验、当前文件父目录监听、渲染崩溃关窗不挂死；以及文档漂移清理。
当前单测为 **283 项**、`npm run check` **86 个文件**、`npm run check:live` 通过（bundle 284.8 KB）、源码两阶段 smoke **239/239 + 阶段二**（v1.3.0，2026-12-17）；便携版与已安装 exe 的验证记录见 [docs/INSTALLER.md](docs/INSTALLER.md)，以 `npm test` 与 git 历史为准。
多文件夹、单条导航栏、自动保存、预览样式、AI 助手、微动效与安装包的验收见报告 §13/§14/§15/§16/§17/§18/§19；AI 实现契约见
`docs/AI-PANEL-SPEC.md`，设计稿见 `docs/mockups/`；7 套预览样式的调研对比见 `docs/MARKDOWN-STYLE-GALLERY.md`。
当前未解决问题、技术债与发版前待办统一见 [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md)（2026-12-17 盘点）。

## 快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
| --- | --- | --- | --- |
| Ctrl+N | 新建文档 | Ctrl+S | 保存 |
| Ctrl+O | 打开文件 | Ctrl+Shift+S | 另存为 |
| Ctrl+W | 关闭文档 | Ctrl+F | 查找 |
| Ctrl+1 / 2 / 3 / 4 | 编辑 / 分栏 / 预览 / 实时渲染 | Ctrl+Shift+E | 显示/隐藏侧栏 |
| Ctrl+Shift+T | 切换主题 | Ctrl+= / - / 0 | 放大 / 缩小 / 重置字号 |
| Ctrl+B | 加粗（编辑器内）/ 侧栏（编辑器外） | Ctrl+I | 斜体 |
| Ctrl+K | 插入链接 | Tab / Shift+Tab | 缩进 / 反缩进 |
| Ctrl+Shift+A | 打开 / 收起 AI 写作助手 | Esc | 关闭查找栏 / 菜单 / 设置 / AI 面板 |
| `/`（AI 输入框内） | 唤起 AI 指令菜单（↑↓ 选择，Enter 执行） | Enter | 自动续写列表 |
| Ctrl+, | 打开 / 关闭设置页 | — | — |

> 上表为默认组合键。**除编辑器内置键位**（Ctrl+B / I / K、Ctrl+`、Ctrl+Z / Y / X / C / V / A、Tab、Enter 等）外，
> 其余应用级快捷键均可在 **设置 → 快捷键** 自定义：点动作行的「录制」后按下新组合键即保存（Esc 取消），
> 与保留键位或其它动作冲突时会提示并拒绝；支持单行「恢复默认」与顶部「全部恢复默认」。自定义只保存在本机
>（`settings.shortcuts` 仅存与默认值不同的覆盖，由主进程清洗）。

## 目录结构

```text
MoDex/
├── assets/                 应用图标（assets/logo/*.svg → npm run icons → icon.ico/png）
├── docs/                   接口契约、渲染层规格、Codex 风格设计规范、QA 报告、截图
├── scripts/                启动器、语法门禁、端到端验收、便携版/安装包打包、发布、图标生成
├── src/
│   ├── main/               主进程：窗口/IPC/菜单/文件服务/状态存储/app 协议/端到端驱动
│   │   ├── ai/             AI 服务：provider 注册表 / Responses 客户端 / SSE 解析 / 会话与 Key 存储 / 指令契约
│   │   └── settings-shortcuts.js  快捷键覆盖清洗（action 白名单 / 组合规范化 / 保留键 / 冲突丢弃）
│   ├── preload/            预加载：contextBridge 暴露 window.api（含 api.ai）
│   └── renderer/           渲染层：原生 ES Modules；vendor 内置 markdown-it 与实时编辑器 CM6 离线 bundle；
│                           live/ 为 CM6 实时渲染源码（scripts/build-live.mjs 构建），js/ai-commands.js 为指令定义，
│                           js/ai-agent.js + js/ai-apply.js + js/diff.js 为编辑区审阅态（写回合成 / 行级 diff），
│                           js/session-snapshot.js 为 AI 会话快照；js/settings.js 为设置页控制器，
│                           js/shortcuts.js 为快捷键默认表与录制逻辑，js/settings-backup.js 为设置备份纯函数
└── tests/                  node:test 单元测试（含 QA 回归用例）
```

## 安全设计

- 渲染层 `contextIsolation: true`、`nodeIntegration: false`，只能通过 `window.api` 访问受控能力；
- 所有 IPC 通道校验来源：仅接受主窗口 `webContents` 且 `senderFrame.url` 为 `app://bundle/` 的调用，其余返回 `EACCES`；
- 页面通过自定义协议 `app://bundle/` 加载并附带严格 CSP（`script-src 'self'`、`object-src 'none'`、
  `base-uri 'none'`、`frame-ancestors 'none'`、`form-action 'none'`，禁止内联脚本与远程资源）；
- 本地图片经 `app://file/` 代理，仅允许图片扩展名、限制 30 MB、必须绝对路径，响应带 `CSP: default-src 'none'`；
- Markdown 渲染固定 `html: false`，预览只接受 markdown-it 输出，避免原始 HTML 注入；链接只允许 http/https 交给系统浏览器；
- 主进程对所有路径做绝对路径校验，文件名经非法字符/保留名/长度校验；文本读取限制 5 MB、强制 UTF-8；
- 删除只允许文件或空文件夹，并移入系统回收站；回收站不可用时中止删除并提示（不会静默永久删除）；保存前比对内容哈希版本，外部修改/删除不会静默覆盖；
- **AI API Key 仅主进程持有**：`safeStorage` 加密存储、渲染层只能拿到掩码；AI 网络请求全部在主进程发出，
  渲染层 CSP 仍是 `connect-src 'self'`；AI 回答走与预览相同的 markdown-it（`html:false`），不会执行模型输出的 HTML/脚本。

## 已知限制

> 下表是用户可见的产品边界；工程侧未解决问题、技术债、发版前待办与待决策事项统一记录在 **[docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md)**（2026-12-17 盘点，含证据行号与建议方向）。

- 单文档编辑（无多标签页），未做协同/云同步；
- 查找不提供替换；暂不支持把文件拖入窗口**打开**（拖入图片会插入文档，但拖入 .md 不会打开；Electron 40 移除了 `File.path`，需改用 `webUtils.getPathForFile`）；
- 粘贴 / 拖入图片只接受 PNG / JPEG / GIF / WebP / SVG / BMP / AVIF，单张 ≤ 20 MB；其它类型（如剪贴板里的 HTML `<img>` 外链）不会下载；
- Markdown 中的 `http(s)` 远程图片不加载（离线模式），预览区显示「远程图片（离线模式不加载）」占位与原文链接；仅 `data:`、本地与相对路径图片会显示；
- 文本上限 5 MB，仅支持 UTF-8 编码；**保留原文件的 UTF-8 BOM**：读取时剥离 BOM 供编辑（`fs-service.js` 返回 `hasBom`），保存时按 `doc.encoding` 回写（`app.js:806` 记录 `utf8-bom`，`save-service.js` 写回 BOM）；新建文件默认无 BOM，另存为沿用当前文档编码；换行符原样保留（不做 CRLF/LF 归一化）；
- 空闲自动保存固定为 10 秒、没有开关；未命名文档在空闲时不会自动另存为（只提示一次），需要 Ctrl+S 命名后才会自动保存；
- 未实现草稿 / 崩溃恢复：强杀进程、崩溃或断电会丢失尚未保存到磁盘的修改；`docs/SAVE-SPEC.md` 的 P2（`userData/drafts/` 定时快照 + 启动恢复提示）仍为待实现设计；
- 最近打开列表不自动清理已被外部删除的条目（点击时会提示失败）；
- 实时渲染模式当前为**块级**实时渲染：光标 / 选区所在的块（含多行列表、表格、引用）整体显示 Markdown 源码，离开块后渲染；块内行级隐藏标记、表格单元格直接编辑等细化交互尚未实现。点击已渲染块会回到源码编辑；查找与复制均基于源码文本。实时模式下隐藏编辑/分栏/预览三态切换（设计如此），可通过设置页默认视图、视图菜单或 `Ctrl+1/2/3/4` 切换；长文档上每次输入都会同步重新解析块，性能基线待补充；
- AI 助手为可选功能：v1 仅 DeepSeek 两个模型；不做图片/附件、联网搜索、会话导出（后续版本）；
- AI 写回文档是**单次文本写入**：diff 按**行**对比（不做字符级 / 多文件 patch）；任一侧超过 5000 行时不逐块对比，进入审阅层「文档过长」显式确认（直接替换 / 撤销 / 重新生成），只有点「直接替换」才写回，可 Ctrl+Z 撤销；回答被截断（`incomplete`）或连接提前结束（`NETWORK`）时不写回并提示重试，截断状态随会话持久化；本期为「约定式 Agent」（单轮请求 + diff 推导），工具调用多轮回路预留接口未实现；
- 已知的**长文本渲染 / 写回性能**限制尚未消除：大文件预览仍在输入停顿后全量解析重建，实时渲染每次输入全量解析并重建全部块，AI 整篇写回仍走原生撤销兼容路径、审阅层一次性渲染全部 diff 行（详见 `docs/KNOWN-ISSUES.md` 的 KI-UI-14 / KI-LIVE-02 / KI-AI-01）；
- 预览区选中文字执行 AI 写回时，先通过 `preview-source-map.js` 把渲染选区映射回 Markdown 源码（覆盖行内格式、链接、软换行、列表 / 表格、任务列表、代码块等）；HTML 实体 / 反斜杠转义等源码与渲染文本非等长的片段、或仅覆盖图片 / 分隔线的选区无法可靠定位，此时替换与带选区插入会在切换视图前明确拒绝，不会复用旧 textarea 选区；
- 长文整篇写回（含 oversize「直接替换」）仍走 `execCommand('insertText')` 以保留原生撤销栈：Chromium 在 5000 行级文本上可能阻塞数秒至十余秒（实测约 18–21s）；后续可评估改 `setRangeText` + 应用级撤销栈，当前以审阅确认避免误覆盖；
- 设置页快捷键仅可自定义**应用级动作**（17 项），编辑器内置键位（Ctrl+Z / Y / X / C / V / A / B / I / K、Ctrl+`、Tab、Enter 等）为保留键、不可覆盖；设置备份只含可移植偏好（外观 / 编辑器 / 预览 / AI 生成参数 / 快捷键 / 自定义指令），**不含 API Key、会话、最近列表与已打开文件夹**；
- 界面语言目前仅**简体中文**，多语言 / 英文界面需要全量 i18n，单独立项；**不提供自动更新 / 检查更新**（依赖代码签名与更新服务器，当前仍通过 GitHub Releases 手动更新）；
- 便携版目录约 330 MB 中，Electron/Chromium 运行时占 99% 以上，应用自身代码与资源不足 1 MB。

## 工程说明

- 渲染层运行时零构建：`src/renderer/vendor/markdown-it.min.js` 与 `src/renderer/vendor/live-editor.bundle.js` 为内置第三方 / 离线打包产物（`npm run build:live` 由 `src/renderer/live/` 生成并提交，CI 用 `npm run check:live` 校验一致），其余全部为原生 ES Module。
- 设置页为纯原生 DOM/CSS 实现（`js/settings.js` + `index.html` 的 `#settings` + `styles.css` 设置页章节），无第三方依赖；P1 偏好复用既有 `saveSettings` IPC（仅扩展 `Settings` 字段与 `Bootstrap.paths.userData`），快捷键默认表 / 录制（`js/shortcuts.js` + `src/main/settings-shortcuts.js`）与设置备份（`js/settings-backup.js`）同样为纯原生、可单测的纯函数实现。
- 主进程只依赖 Node 内置模块与 Electron，因此打包无需携带 `node_modules`。
- 自定义协议 `app://bundle/` 提供 ES Module 与 CSP；`app://file/` 只代理图片扩展名，供预览本地图片。
- 应用图标以 `assets/logo/modex-logo.svg` 为单一矢量源：`npm run icons` 用 sharp 生成多尺寸 ICO/PNG，`npm run package` 用 rcedit 把图标与产品版本信息写入 `MoDex.exe`；安装包/快捷方式使用该 exe 图标。
- 端到端验收通过 CDP `Page.captureScreenshot` 截图（能包含右键菜单等浮层），失败时回退 `webContents.capturePage`。
- 更名说明：应用原名为「轻墨 / QingMo」，本版本更名为 **MoDex**；用户数据目录随产品名变为 `%APPDATA%\MoDex`。

## 提交与推送约定

- **每轮修改功能或修复 bug，完成实现并通过相关验证后自动在本地当前分支提交**，无需再次询问。
- **推送只在用户明确说明时执行**；未明确说明时只做本地提交，不执行 `git push`（也不创建或推送 tag、release 分支与远端 release）。
- 提交前核对 `git status` 与 `git diff --cached`：只纳入本轮相关源码、测试与文档；不提交 `2026-12-01.md`、`未命名.md`、`release/`、`artifacts/`、`.acl-recovery/` 等本地/产物文件；`PROJECT-INFO.local.md` 永久本地，不提交。
- 提交信息沿用 `feat:` / `fix:` / `docs:` 等前缀；修复 `docs/KNOWN-ISSUES.md` 条目时引用编号（如 `KI-AI-02`）。完整执行约定见 [AGENTS.md](AGENTS.md)。

## 许可证

MIT License，版权归 crispy-A 所有；详见 [LICENSE](LICENSE)。第三方组件声明见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)。
