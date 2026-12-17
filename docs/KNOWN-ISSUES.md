# MoDex 已知问题与未解决事项（KNOWN-ISSUES）

> **盘点日期**：2026-12-16
> **代码基线**：`d1e7b4d`（v1.2.0）+ 2026-12-16 工作树修复批次 + 实时渲染模式（**未提交、未发版、未重新打包**）
> **验证基线**：`npm test` 277/277；`npm run check` 83/83；`npm run check:live` 通过（bundle 284.8 KB）；`npm run smoke` 237/237 + 阶段二通过（28 张截图）；`git diff --check` 通过
> **定位**：README「已知限制」面向用户描述产品边界；`docs/QA-REPORT.md` 是 v1.0.0 历史审计快照；本文件是**工程侧未解决问题、技术债与后续改进项的唯一汇总**，用于排期、发版前检查与后续审计。
> **行号说明**：证据中的 `文件:行号` 基于上述工作树；后续改动后可能漂移，请按函数名/关键字定位。
> **关联文档**：[README](../README.md)（已知限制）、[CONTRACTS](CONTRACTS.md)、[AI-PANEL-SPEC](AI-PANEL-SPEC.md)、[SAVE-SPEC](SAVE-SPEC.md)、[RENDERER-SPEC](RENDERER-SPEC.md)、[SETTINGS-PROPOSAL](SETTINGS-PROPOSAL.md)、[QA-REPORT](QA-REPORT.md)、`PROJECT-INFO.local.md`（本地，不提交）。

## 0. 约定

- **优先级**：`P1` 发版前必须完成（交付/发布状态，非代码缺陷）；`P2` 下一轮优先修复（明显用户影响、数据风险或门禁风险）；`P3` 低概率/边角/技术债/设计取舍/待决策。
- **状态**：未解决 / 部分解决 / 设计取舍 / 待决策 / 待验证。
- **维护规则**：修复后用条目编号（如 `KI-AI-02`）在提交信息/发布说明中引用，并把条目移入 §1 或删除；每次发版前复核 P1/P2；新增已知限制时同步 README，新增未解决问题时更新本文件并注明证据行号。
- **本轮已修复项不重复列入下文**，见 §1；产品边界与已文档化限制见 §6。

## 1. 本轮已修复（2026-12-16 工作树，未发版）

| 域 | 修复内容 | 回归/文档 |
| --- | --- | --- |
| AI 写回语义 | `scope`=附带内容、`apply`=回答去向；`builtin:continue` 改 `document+append`（续写追加，不再替换整篇）、`builtin:to-table` 改 `selection+replace`；`insert`/`append`/`document` 按去向正确合成整篇；`resolveEditPlan` 统一前置条件 | `tests/ai-commands.test.mjs`、`diff.test.mjs`、`qa-ai-contract.test.mjs`、e2e 续写/润色/全文 |
| AI 终态 | 提前 EOF→`NETWORK` 失败；空/空白回复拒绝进入审阅；`incomplete` 不写回且随会话持久化（`ai-store` 状态白名单）；BUSY 并发占位；`applyHunks` 纯新增空行修复 | `ai-responses`、`ai-service`、`ai-store`、`ai-credentials`、`diff`、e2e（EOF/incomplete/空回复） |
| AI 长文 | >5000 行不再静默整段替换，进入 `oversize` 审阅态，仅点「直接替换」才写回（可 Ctrl+Z） | `ai-apply` 纯函数、`diff.test.mjs`、e2e oversize |
| 设置备份 | 裸 settings 导入保留现有自定义指令；显式 `[]` 清空；数组才覆盖 | `tests/settings-backup.test.mjs`、e2e 三态 |
| 启动恢复 | `restoreFoldersOnStartup=false` 且无 `initial.root` 时清空运行时根/刷新/监听，保留 `settings.openFolders` | `qa-render-helpers`、`qa-render-fixes`、README/RENDERER-SPEC |
| 设置页快捷键 | 设置页打开时只放行 `app:settings`（含改绑组合），其余 Ctrl/Meta 在 capture 阶段 `stopPropagation` 且不阻止默认编辑 | `shortcuts.test.mjs`、e2e 隔离/改绑 |
| 菜单与编辑 | 应用菜单/二级面板/工具栏菜单按钮 mousedown 保编辑器焦点；多行 Tab/Shift+Tab、单行反缩进、空列表项 Enter 可撤销 | `qa-editor`、`qa-render-helpers`、e2e |
| 外部变更 | 保存链期间事件暂存并在结束后重放（deleted 先 `pathInfo` 复核）；`selfWrittenHashes` 过滤自身写入；冲突解决时清理旧 pending | `qa-render-helpers`、`qa-render-fixes`、e2e 原子替换/删除重建 |
| 主进程 | `saveImage` 先校验再 resolve、仅当前活动文档目录、base64 严格校验与解码前 20MB 上限；当前文件改父目录监听（同路径复用、epoch）；渲染崩溃后关窗直接放行；`sendToRenderer` 防御 | `fs-service`、`qa-main-security`、`main-hardening`、e2e 粘贴/监听/崩溃关窗 |
| 实时渲染模式 | 新增第 4 种视图 `live`（CodeMirror 6 离线 bundle；块级实时渲染，源码唯一事实源；当前块源码、其余块 HTML Widget）；设置页 / 视图菜单 / `Ctrl+4` 切换；实时模式隐藏三态切换；接入共享查找栏、AI 选区与审阅、图片粘贴、撤销重做；7 套预览样式复用 | `tests/live-blocks.test.mjs`、`live-proxy`、`live-mode-contract`、`npm run check:live`、e2e 实时渲染专项（输入 `# 标题` 自动渲染 H1 / 查找 / AI 审阅 / 设置切换） |
| 文档 | README/CONTRACTS/AI-PANEL-SPEC/RENDERER-SPEC/SAVE-SPEC/AUTOSAVE-SPEC/SETTINGS-PROPOSAL/MULTI-FOLDER-SPEC/APP-MENUBAR-SPEC/QA-REPORT 口径对齐；截图 29/28 口径；`.acl-recovery/` 忽略；本文件 | `git diff`（未提交） |

## 2. 发版前待办（P1）

- **KI-REL-01｜发布资产与安装验证未随本轮修复重建**（P1，未解决）
  现象：`release/` 仍是 v1.2.0（12/14）产物；本轮未重新 `npm run package` / `npm run installer`，未跑 `npm run smoke -- --app <便携或已安装 exe>`，未做安装/卸载复验；`docs/INSTALLER.md:44`（安装后约 338.8 MB / 150 个文件）与 `:51`（196/196）未复测。README/PROJECT-INFO 已注明「未重打包/未重跑」，但直接复用旧资产会漏掉本轮修复。
  建议：发版前重打包 → 便携版与已安装 exe 各跑一次两阶段 smoke → 复测安装目录体积/文件数/哈希 → 更新 `docs/INSTALLER.md`、README 下载区、PROJECT-INFO §12。

- **KI-REL-02｜本轮修复与实时渲染模式未提交、CI 未验证，新增文件未跟踪**（P1，未解决）
  现象：HEAD 与 CI 记录仍是 `d1e7b4d`；当前工作树累积此前 42 文件修复与实时渲染模式的修改 / 新增文件，包括未跟踪的 `docs/KNOWN-ISSUES.md`、此前 3 个新测试、本轮 3 个新测试、`src/renderer/live/`、`src/renderer/vendor/live-editor.bundle.js`、`scripts/build-live.mjs` 等；若提交漏 `git add`，仓库/CI 会缺新测试或功能（当前单测 277）。`2026-12-01.md` 仍为本地残留（见 KI-ENG-03）。
  建议：按功能分两批提交（此前修复批次；实时渲染模式批次），确保本轮新源码 / bundle / 测试 / 文档与 `scripts/build-live.mjs` 全部加入；不要误加 `2026-12-01.md` / `未命名.md` / `.acl-recovery/`；提交后推送并确认 CI 通过，更新 PROJECT-INFO 的 CI/提交记录。

- **KI-DOC-01｜`docs/screenshots/` 与最新 E2E 产物不一致**（P1，未解决）
  现象：`docs/screenshots/` 共 29 个 PNG（28 现行 + 历史 `24-ai-settings.png`）；本轮新增的 `28-live-render.png` 已从 `artifacts/e2e/screenshots/` 同步，但其余 27 张现行截图仍是 12/14 快照，未与最新 28 张 E2E 产物逐一核对（哈希可能漂移）。README 已注明增量来源，历史漂移尚未清理。
  建议：发版前把 `artifacts/e2e/screenshots/` 的 28 张同步到 `docs/screenshots/`（保留历史 24 号文件），并在发版 checklist 固化；中长期脚本化/校验哈希。

## 3. 未解决问题 · P2（下一轮优先）

### 3.1 AI 写回 / 审阅 / 会话

- **KI-AI-01｜长文整篇写回与审阅渲染性能**（P2，未解决）
  现象：整篇写回走 `editor.replaceRange()` 的 `execCommand('insertText')` 以保留原生撤销栈；document 写回在 edit 模式先切分栏同步渲染。长→长整篇替换实测约 18–21s（5001 行 `x\n`，约 10KB；E2E 排障时的 Chromium 探针，本轮曾因长→长 mock 使 `ai-oversize-replace` 30s 超时而把 mock 改为返回短新全文，最终 E2E 不再覆盖该路径），undo 约 1.2s；5000 行以内的全文指令（润色全文 / 修正错别字）同样走整篇 replace；审阅层一次性渲染全部 diff 行；输入后 120ms 全量重解析预览。最新 run3 的 `openMs≈1584`、`trigger≈152` 不能代表长→长写回。
  证据：`src/renderer/js/editor.js:580-603`、`src/renderer/js/app.js:910-920`、`src/renderer/js/ai-agent.js:331-370`、`src/renderer/js/diff.js:23,191`、`src/renderer/js/app.js:741-746,778-783`、`src/renderer/js/preview.js:200-223`、README:280；e2e 避开了长→长（`scripts/smoke.mjs` 超长剧本返回短新文）。
  建议：大文本写回改 `setRangeText` + 应用级撤销栈（或分帧/延后写回 + 进度提示）；审阅列表虚拟化；为 1000–5000 行补耗时基线；评估 oversize 阈值与预览降级策略。

- **KI-AI-02｜预览区选区执行写回指令会落到旧 textarea 选区**（P2，未解决）
  现象：预览模式选中文字后执行写回指令，`runCommand` 先切回分栏（`onRequestEditView`），随后 `aiAgent.edit` 才读取 `getSelection`；切回 split 后 `getAiDocumentContext` 改读 textarea 旧选区/光标，可能按旧偏移错位替换，或提示「请先在编辑器中选中…」。可用性未禁用（`commandDocState` 只看选区文本）。规格（`AI-PANEL-SPEC.md:461-462`）设想预览选区会走 `ai-agent.js:98-102` 的「当前选区不支持替换」分支，但 `runCommand` 先切分栏使该分支在界面流程中通常不可达（规格 `:472` 又要求写回类指令在预览模式先切分栏，两处需统一）；e2e 仅验证预览选区可用于普通提问/卡片可用，未点击写回指令。
  证据：`src/renderer/js/ai-panel.js:660-668,510-515,146-154`、`src/renderer/js/app.js:859-884`、`src/renderer/js/ai-agent.js:93-102,113-126`、`docs/AI-PANEL-SPEC.md:461-462`、`src/main/e2e.js:2534-2538`。
  建议：切分栏前映射预览选区偏移，或在可用性/执行前明确拒绝并提示；同步规格；补 e2e。

- **KI-AI-03｜写回失败后错误卡「重试」退化为普通聊天，不再进审阅**（P2，未解决）
  现象：Agent 失败即 `discard`；`lastFailedRequest` 只保存文本/上下文，`retryLast` 重发时不带 `_settle`；而审阅请求依赖 `_settle` 在 `finishRequest` resolve。用户点「重试」只得到面板回答（仅「复制」），不会重新进入审阅态；review 激活时 `retryLast` 还会静默 return。
  证据：`src/renderer/js/ai-agent.js:166-172`、`src/renderer/js/ai-panel.js:1609-1619,1853-1874,1719-1741,1750-1780`。
  建议：`lastFailedRequest` 记录 edit intent，重试仍走 Agent；或写回失败卡不提供「重试」并提示重跑指令；补 e2e。

- **KI-AI-04｜审阅中并发普通聊天后点「重新生成」会卡在「正在生成修改…」**（P2，未解决）
  现象：审阅 ready 时 composer 仍可发送普通聊天（`sendMessage` 只查 `activeRequest`）；此时点「重新生成」→`redo`→loading→`requestEditText` 的 Promise 依赖 `finishRequest` 的 `_settle`，但 `sendMessage` 因 `activeRequest` 提前 return 不 settle，Promise 永久悬挂，loading 无按钮只能 Esc；`!hasKey`/`!aiApi` 提前 return 同样悬挂。
  证据：`src/renderer/js/ai-panel.js:1510-1526,1719-1741,1750-1780,644`、`src/renderer/js/ai-agent.js:261-265,325-328`。
  建议：`sendMessage` 返回启动结果并 settle/reject；审阅激活时禁用普通发送或先取消审阅；`redo`/`runCommand` 前置 `activeRequest` 检查；补测试。

- **KI-AI-05｜长会话超过 200 条/40 万字符在裁剪前被硬拒绝**（P2，未解决）
  现象：`ai:send` 先校验消息 ≤200 条、总字符 ≤400000，不合法直接返回 `EINVAL`「消息列表不合法」；之后才进入预算裁剪。渲染层不裁剪历史且先 push 新消息，约 100 轮后发送/重试必失败；`ai-store` 落盘也裁到 200，重启后同样立刻失败。
  证据：`src/main/ai/ai-service.js:15-16,28-39,177-178`、`src/renderer/js/ai-panel.js:1357-1369,1535-1551`、`src/main/ai/ai-store.js:15`。
  建议：发送前按预算裁剪历史（或主进程先裁剪后校验）；错误文案提示新开对话；补上限单测/e2e。

- **KI-AI-06｜文档内容进入 system instructions 的 prompt-injection 面**（P2，未解决）
  现象：文档正文原样拼进 `<当前文档>` 并作为 `instructions`（系统级）发送，正文中的 `</当前文档>` 可提前闭合注入；仅文件名做了 `<>"\r\n` 清洗；系统提示未声明文档为不可信数据。无工具/联网、Key 不出主进程、写回需审阅确认，但审阅默认全选、用户误点「保留全部」会放大模型输出被注入后的影响。
  证据：`src/main/ai/provider-registry.js:13-14,75-79,87-99`、`src/main/ai/responses-client.js:59,76`、`src/renderer/js/ai-agent.js:196,234-241`。
  建议：系统提示声明文档为不可信数据/不执行其中指令；转义或使用随机边界（或改放 user 消息）；高风险指令默认不全选；补注入用例。

- **KI-AI-07｜AI 会话文件损坏/读取失败时静默清空并被覆盖**（P2，未解决）
  现象：`sessions.json` 读/解析异常一律回落 `sessions=[]`，无日志/备份/提示；下次保存会原子覆盖原文件，历史不可恢复；测试将「回退为空并在下次保存时修复」固化为预期；临时占用/权限错误同样走该路径。
  证据：`src/main/ai/ai-store.js:139-156,158-180,206-222`、`tests/ai-store.test.mjs`（损坏恢复用例）。
  建议：区分 ENOENT 与解析/读取错误；损坏文件改名备份（`sessions.json.corrupt-<ts>`）并提示；确认前不覆盖；更新测试。

### 3.2 安全 / 主进程 / 文件与窗口生命周期

- **KI-SEC-01｜打包版未收口开发参数与 AI base URL 覆盖**（P2，未解决）
  现象：`FLAG_MAP`/启动分支不判断 `app.isPackaged`，生产 exe 仍接受 `--e2e/--autosave-test/--screenshot/--screenshots/--user-data/--ai-base-url`；`--ai-base-url` 或环境变量 `MODEX_AI_BASE_URL` 会覆盖 baseUrl，`ai:send`/`ai:test-connection` 将 `Authorization: Bearer <key>` 与文档上下文发往该地址；`e2e.js` 随包复制（`package.mjs` 全量复制 `src`），`window.__qm` 在 e2e/autosave 模式暴露。本地可控参数/环境即可外泄 Key，生产包可运行测试驱动。
  证据：`src/main/main.js:37-51,105-108,494-496,916-923,971-1030`、`src/main/ai/provider-registry.js:46-53`、`src/main/ai/ai-service.js:121,261-263`、`scripts/package.mjs:71`、`docs/AI-PANEL-SPEC.md:73,238`。
  建议：生产构建禁用开发参数/环境覆盖（`!app.isPackaged` 或独立测试构建/显式开关），打包裁剪 `e2e.js`；同步改造打包 smoke 的启动方式；补「打包版拒绝 `--ai-base-url`」用例。

- **KI-SEC-02｜读写信任边界：任意绝对路径写与图片读取**（P2，设计取舍）
  现象：渲染层受信模型下，`fs:save-file`（update/create/overwrite）、legacy `fs:write-file`、`fs:create-file/rename/remove`、`fs:read-file/list-dir` 均接受任意绝对路径，渲染层一旦被攻破即可任意读写/删除用户文件；`preload.js:59` 仍暴露 `writeFile`（渲染层已不使用，只用 `saveFile`）；`app://file/` 按绝对路径读取任意图片（扩展名白名单 + ≤30MB + `default-src 'none'`），预览可按绝对路径显示任意本地图片。CSP / IPC 来源 / 导航守卫只防外部来源，不限制路径。
  证据：`src/main/main.js:787-845`、`src/main/save-service.js:243-264`、`src/preload/preload.js:59`、`src/renderer/js/app.js:1379,1488,1535`、`src/main/app-protocol.js:73-95`、`src/renderer/js/preview.js:67-78,115-122`、`docs/CONTRACTS.md:394-410`、`docs/QA-REPORT.md:202,301,304`。
  建议：在 `CONTRACTS.md` §4 明示威胁模型；移除或生产隐藏 legacy `writeFile`/`fs:write-file`；中长期按「当前文档 / 已授权根」收敛写路径；图片读取边界写入文档。现有安全测试见 `tests/qa-main-security.test.mjs`。

- **KI-MP-01｜`inspect` 与 update 迟到校验无大小上限**（P2，未解决）
  现象：`checkActiveFile` 每次事件调用 `saveService.inspect` 整文件读入 + sha256；`update` 保存的迟到校验同样整读磁盘。外部把当前文件换成大文件（或 >5MB）会重复整读，内存/CPU 与文本 5MB 上限不一致，可能卡住主进程。
  证据：`src/main/main.js:274-308`、`src/main/save-service.js:100-120,204-221`、`src/main/fs-service.js:230-250`、`docs/SAVE-SPEC.md:96`。
  建议：先 `stat.size`，超 `MAX_TEXT_BYTES` 走流式哈希或返回专用错误并降级；迟到校验同样先 stat；补大文件 inspect 测试。

- **KI-MP-02｜`state.json` 无 fsync/重试/备份，写失败仍报成功，损坏回落默认**（P2，未解决）
  现象：`flush` 用 `writeFileSync + renameSync`，无 fsync/重试；写失败仅 `console.warn`，`updateSettings`/`settings:save` 仍返回成功（探针：目标目录不可写时返回新值但未落盘）；`load` 遇损坏仅 warn 后回落默认，无上一版备份/损坏隔离，设置、最近、窗口状态全部丢失。
  证据：`src/main/state-store.js:239-250,280-284,338-354`、`src/main/main.js:897-903`。
  建议：参照 save-service 做临时文件 + fsync + rename + 重试，失败返回错误供渲染层提示；保留 `.bak`/把损坏文件改名隔离；补写失败/恢复/备份测试。

### 3.3 渲染层 / 交互 / 设置页

- **KI-UI-01｜设置保存失败不回滚，控件仍乐观显示「已自动保存」**（P2，未解决）
  现象：`persistSettings` 先改 state/控件并立即 `setSaveFeedback('saved')`，防抖保存失败仅 toast；页面与主进程不一致，重启后回退。规格要求失败回滚控件并提示。
  证据：`src/renderer/js/app.js:603-620`、`src/renderer/js/settings.js:249-254,1148,1179`、`docs/SETTINGS-PROPOSAL.md:93,256,380`。
  建议：`persistSettings` 返回 Promise，失败时回滚 state 并 refresh 控件、toast 提示；补失败注入测试。

- **KI-UI-02｜设置页清除类操作与规格不符**（P2，未解决）
  现象：`clearSessions` 遍历删除 `listSessions()` 全部会话（含当前对话），且未重置面板 `currentSession`；当前对话仍在界面，后续 `saveCurrentSession` 可能写回已删会话。规格要求「保留当前对话、删除其余历史」；`#settings-clear-recent` 单次点击即清空，规格要求二次确认，e2e 也按单次点击断言。
  证据：`src/renderer/js/settings.js:882-905,1496-1504`、`src/renderer/js/ai-panel.js:944-970`、`docs/SETTINGS-PROPOSAL.md:96,276`、`src/main/e2e.js:4353-4375`。
  建议：会话跳过当前对话（或先重置面板）；最近记录加二次确认，或修订规格并同步 e2e。

- **KI-UI-03｜单行有选区时按 Tab 会用空格替换选区，而非缩进整行**（P2，未解决）
  现象：选区不含换行时 `insertTextAtSelection(' '.repeat(size))`，选中单词/句子按 Tab 会被 2/4 个空格覆盖；本轮已可 Ctrl+Z，但仍反直觉、易误操作；单测固化了该行为。
  证据：`src/renderer/js/editor.js:83-84,310-319`、`tests/qa-editor.test.mjs:34`、`docs/RENDERER-SPEC.md:238`。
  建议：改为整行缩进并保持选区偏移，或明确文档化；同步单测/e2e。

- **KI-UI-04｜文件树刷新遇瞬时读取失败会移除根并持久化**（P2，未解决）
  现象：`loadDir` 对任何 `listDir` 失败都删缓存并返回 false；`refresh` 据此把根判为 missing 并 `removeRoot`，经 `handleRootsChange` 持久化 `openFolders`；权限/占用/网络瞬时错误会永久丢工作区根。
  证据：`src/renderer/js/tree.js:110-132,964-989,351-370,520-535`、`src/renderer/js/app.js:1254-1270`。
  建议：仅在确认 ENOENT（或重试仍失败）后移除根；瞬时错误保留缓存并提示；补失败注入测试。

- **KI-UI-05｜粘贴/拖入图片异步落盘期间仍用发送时偏移，期间编辑可能插错位置**（P2，未解决）
  现象：editor 捕获发送时选区快照；app 异步读文件并串行 `saveImage`（最多 20 张），期间不校验文本是否变化，同文档继续编辑后旧 start/end 会把引用插到错误位置或切进文字。
  证据：`src/renderer/js/editor.js:531-535`、`src/renderer/js/app.js:975-1020`。
  建议：写入前后比对文档内容/版本；变化时改用当前光标或提示重试；补延迟 `saveImage` 测试。

- **KI-UI-06｜仅 Alt 的自定义快捷键可录制保存但永不触发**（P2，未解决）
  现象：纯函数与设置录制允许 Alt-only 组合（如 `Alt+T`）并落盘，但 `onGlobalKeydown` 只在 ctrl/meta 下解析动作，`!mod` 直接 return；用户看到录制成功却无法使用。
  证据：`src/renderer/js/shortcuts.js:72-92,98-114,189-212`、`src/renderer/js/settings.js:1278-1300`、`src/renderer/js/app.js:2112-2142`。
  建议：Alt 组合也解析 dispatch（输入态仍走白名单）；补单测/e2e。

- **KI-UI-07｜启动恢复与命令行/Explorer 传入的 root 优先级（待决策）**（P2，待决策）
  现象：`resolveStartupRoots` 在 `restoreFoldersOnStartup` 开启且 `openFolders` 非空时优先恢复旧根并返回 `initialRoot=null`；此时 `--root`、裸目录参数、双击 .md 的 `initial.root`（其目录）不生效（文件仍打开，但目录不入侧栏）；运行中 second-instance 走 `onOpenPath` 不受影响。当前优先级已写入规格与单测。
  证据：`src/renderer/js/util.js:227-243`、`src/renderer/js/app.js:2522-2535`、`src/main/main.js:89-94,584-589`、`docs/RENDERER-SPEC.md:205-207`、`docs/MULTI-FOLDER-SPEC.md` §4、`tests/qa-render-helpers.test.mjs`。
  建议：存在 CLI root/open 时合并/激活该目录或跳过恢复；或明确维持现状。需产品决策。

- **KI-UI-08｜split（默认）视图下选中预览区文字不触发 AI 选区/「添加到对话」**（P2，设计取舍/待决策）
  现象：`getAiDocumentContext` 在 `editorVisible=true`（split）时只读 textarea 选区；预览区 mouseup 虽刷新上下文，但预览选区被忽略，「添加到对话」不出现、普通提问也不带该选区；仅 preview 模式生效（e2e 用例先切 preview）。规格按模式区分（`AI-PANEL-SPEC.md:354` 写明 split 取 textarea、preview 才取预览选区），但默认 split 下用户选中预览文字时无任何提示，易被当成功能缺失。
  证据：`src/renderer/js/app.js:859-884,887-897`、`src/renderer/js/ai-panel.js:447`、`src/main/e2e.js:2485-2505`、`docs/AI-PANEL-SPEC.md:354`。
  建议：split 下按最近交互/焦点取预览选区，或在界面明确提示「预览选区引用请切到预览模式」；补 split e2e。

### 3.4 测试 / E2E / 工程 / 发布

- **KI-TEST-01｜无 DOM 级单测，main.js 仅静态门禁**（P2，未解决）
  现象：无 jsdom/happy-dom；`node --test` 纯 Node；`app.js`/`ai-panel.js`/`settings.js` 的 DOM 接线、焦点、撤销栈、审阅态主要靠 E2E；`main.js` 仅由源码文本测试覆盖（`main-hardening`、`qa-main-security`）。影响：非纯函数交互与主进程接线回归只能等 E2E 或静态断言，易假绿。
  证据：`package.json:10-30`、`tests/main-hardening.test.mjs:60-97,141-176`、`tests/qa-main-security.test.mjs`、`tests/qa-settings-page.test.mjs:12-21`、`tests/qa-render-fixes.test.mjs:1-6`。
  建议：引入轻量 DOM 环境覆盖设置页/编辑器/菜单/AI 状态机关键路径，或继续抽纯控制器；E2E 保留真窗口。

- **KI-TEST-02｜源码文本契约测试偏多、无覆盖率工具**（P2，未解决）
  现象：`qa-package`、`qa-settings-page`、`qa-render-fixes`、`main-hardening` 等大量读取源码/正则/functionBody（如 `qa-settings-page.test.mjs:41-67,119-128`、`qa-render-fixes.test.mjs:23-41,57-76`）；无 coverage 脚本/依赖。影响：重构需同步文本断言、易误报/漏报；覆盖率未知。
  证据：上述测试文件、`package.json:10-18`。
  建议：接入 c8/Node 内置 coverage 设基线；行为断言下沉纯函数/轻量 DOM/e2e；源码断言仅保留安全/契约不变量。

- **KI-TEST-03｜E2E 不在 CI，耗时与 flake 风险**（P2，未解决）
  现象：CI 仅 `npm run check`、`npm run check:live`、`npm test`；smoke 需真实桌面；本轮阶段一 157.6s、总超时 240s、单步 30s；`e2e.js` 约 227 处 `setTimeout(`、39 处 `await delay(`，已有窗口失焦/截图重试逻辑。高负载/锁屏/远程桌面下可能 flake。
  证据：`.github/workflows/ci.yml:1-29`、`scripts/smoke.mjs:493-497`、`src/main/e2e.js:56-62,115,162-164,184-186`、`artifacts/results-final.json`（07:33:19Z→07:35:56Z）。
  建议：保持本地/发布前门禁；固定 sleep 逐步改 `waitUntil`；记录阶段耗时预警；评估自托管桌面 runner 定时执行。

- **KI-TEST-04｜CDP 截图失败即整轮失败（即使回退成功）**（P2，未解决）
  现象：`capturePng` 在 CDP 失败时 `report.errors.push({name:'cdp-screenshot'})`，随后 `capturePage` 回退成功也不清除；`report.ok` 与 smoke 通过条件均要求 `errors` 为空。一次调试器 attach/CDP 超时即判失败，尽管截图已产出；README 只写「失败时回退」。
  证据：`src/main/e2e.js:86-109,4971`、`scripts/smoke.mjs:542-546`、`README.md:292`。
  建议：回退成功记 warning（新增 `report.warnings` 不参与 pass），两者都失败才记 error；或明确严格语义写入文档。

- **KI-TEST-05｜本轮部分修复仅单测/静态覆盖，E2E 有缺口**（P2，未解决）
  现象：启动 `restoreFoldersOnStartup=false` 状态一致、保存中外部变更 pending→重放/deleted 复核、BUSY 并发均无 E2E；E2E 未覆盖 to-table replace、insert 模式、预览选区写回、写回失败重试、审阅中并发聊天+redo、长会话上限、会话损坏、baseUrl 守卫、prompt injection；`ai-service` 缺 401/402、idle 超时、`response.failed→failed`、消息上限等单测。
  证据：`tests/qa-render-helpers.test.mjs:93-149,223-259`、`tests/qa-render-fixes.test.mjs:79-106,157-212`、`tests/ai-service.test.mjs`、`src/main/e2e.js`（相关用例缺失）。
  建议：按 KI 条目补最小用例，优先 KI-AI-02/03/04/05 与启动恢复/重放/E2E 接入。

- **KI-REL-03｜发布脚本健壮性**（P2，未解决）
  现象：`publish-release.mjs` 不校验本地 `.sha256` 与资产哈希；`--replace` 先 DELETE 旧资产再上传，失败无回滚/清理；整文件 `readFileSync` 上传（95–138MB）；多资产顺序上传中途失败会留部分资产；`--notes` 文件不存在静默回退；owner/repo 硬编码；无 tag 触发发布 workflow。「硬编码 owner/repo」已在 PROJECT-INFO 记录，其余未覆盖。
  证据：`scripts/publish-release.mjs:19-20,74,98-104,106-143`、`.github/workflows/ci.yml:1-29`、`PROJECT-INFO.local.md:300`。
  建议：上传前校验哈希/存在、流式上传、失败清理/幂等重试、后删旧资产、owner/repo 走参数/env；可选 tag workflow（人工审批）。

- **KI-CI-01｜CI 加固不足**（P2，未解决）
  现象：`actions/checkout@v4`、`setup-node@v4` 为浮动 tag；无 `permissions`/`concurrency`/`timeout-minutes`；无 `npm audit`；仅 `windows-latest` + Node 22，而本机 v24.22.3；`package.json` 无 `engines`。
  证据：`.github/workflows/ci.yml:10,13,16,18`、`package.json:1-30`、`PROJECT-INFO.local.md:57`。
  建议：actions 固定 SHA/精确版本；加最小权限、concurrency、timeout；声明 engines；定期 audit；明确 Node 支持矩阵。

### 3.5 实时渲染模式（live 视图，2026-12-16 新增）

- **KI-LIVE-01｜块级实时渲染的交互边界**（P2，未解决）
  现象：光标 / 选区所在的块整体显示 Markdown 源码（列表、表格、引用整块进入源码态）；渲染块内的链接 / 图片 / 任务复选框不提供直接交互，点击整块回到源码；已渲染文本不能直接拖选复制。当前为分阶段实现的 MVP 范围，块内行内语法级隐藏与复杂块交互尚未实现。
  证据：`src/renderer/live/entry.js`（LiveBlockWidget / buildDecorations）、`src/renderer/live/blocks.js`、README「已知限制」。
  建议：按计划补基于 `@codemirror/lang-markdown` / Lezer 的行内装饰（标题 / 强调 / 行内代码 / 链接标记隐藏）、任务复选框切换、表格与图片交互、复制语义；补对应 e2e。

- **KI-LIVE-02｜实时模式长文档性能未基准、无降级**（P2，未解决）
  现象：每次文档变更在 StateField 内同步执行全量 markdown-it 解析并重建全部块的 Widget 装饰；5 MB 上限内长文档的输入延迟未测，无阈值 / 防抖 / 视口降级策略，与现有 KI-UI-14（预览全量解析）类似。
  证据：`src/renderer/live/entry.js`（liveBlocksField.update → parseDocument / buildDecorations）、`src/renderer/live/blocks.js`、`src/renderer/js/markdown.js`。
  建议：为 1k / 5k / 20k 行补耗时基线；改用 Lezer 增量语法树或防抖 + 缓存；超阈值降级为纯源码并提示。

- **KI-LIVE-03｜已渲染块的复制 / 选择语义**（P3，未解决）
  现象：实时模式选区、查找、复制均基于源码文本；已渲染块不能直接复制渲染后的文本；在渲染块上拖选会触发点击回源码。当前以源码优先为产品口径。
  建议：明确文档口径，或增加「复制渲染文本」等操作；补测试。

- **KI-LIVE-04｜实时模式隐藏三态切换（设计取舍）**（P3，设计取舍）
  现象：按产品要求实时模式隐藏工具栏 `#view-switch`；返回其它视图需通过设置页「默认视图」/ 视图应用菜单 / `Ctrl+1~3`。不是缺陷。

## 4. 未解决问题 · P3（技术债、边角与设计取舍）

### 4.1 AI

- **KI-AI-08｜审阅 loading 时 Esc 只退出审阅、不取消底层请求**（P3，未解决）
  `ai-agent.js:413-420,423` 的 capture 监听吞掉任意 Esc→`discard()`，不调用 cancel；面板自身 Esc→`requestStop`（`ai-panel.js:1832,1936,2037`）被抢，需再按一次；请求继续跑完并写入面板/会话。建议：loading 态 Esc 同时 cancel 或交给面板 stop。
- **KI-AI-09｜document 写回缺内容/版本复核与空正文守卫，与规格不符**（P3，未解决）
  `app.js:910-921` document 分支只校验 `target.path` 即整篇替换，不校验当前内容/版本；`if (!content)` 检查在 `:922`（document 分支之后），空正文不会被拒；规格 `AI-PANEL-SPEC.md:365,369` 称 document 同样拒绝空正文。当前 UI 锁定 + 切文档撤销使其难触发；建议补空正文拒绝与版本/哈希复核，或修正规格。
- **KI-AI-10｜错误映射与错误信息展示不完整**（P3，未解决）
  `responses-client.js:21-29,146-151` 仅枚举 400/401/402/422/429/500/503，403/404/408/409/502/504 落 `SERVER`（retryable=true）；`humanError` 丢弃 `detail/status`（`ai-panel.js:105-114`）；错误卡恒显示「重试」（`:1248-1272`），retryable 未被消费（无自动重试为设计取舍）。建议：补状态码语义映射，按 retryable 决定重试按钮，展示可折叠状态/detail。
- **KI-AI-11｜incomplete（被截断）的助手回答仍进入后续对话历史**（P3，待决策）
  `buildMessagesForRequest` 仅排除 streaming/error（`ai-panel.js:1357-1369`），incomplete 且非空的助手消息会作为历史继续发送（含从 store 恢复后）；消耗 40 万字符预算并可能误导续写；规格只承诺不写回。建议：明确排除/加截断标记/提示继续。
- **KI-AI-12｜写回链路死代码/死字段清理**（P3，未解决）
  `app.js:910-953` 的 `append`/`insert` 分支无审阅调用方（Agent 只发 `replace`/`document`，`ai-agent.js:204-213`）；`editor.appendToEnd`（`editor.js:605-613`）仅被该死分支使用；`redoOf` 传递但 `requestEditText` 不接收；`ai-panel.js:1569-1576,1598-1603` 的 `applyMode/selectionTarget/commandId/requestMessages/requestContext/managedByReview` 无读取方；`AI-PANEL-SPEC.md` §3.11 仍把 insert/append 写成可用路径（`:361-372`）。建议：确认兼容策略后删除或标注保留，同步 JSDoc/规格；清理后回归 keep 路径。
- **KI-AI-13｜会话正文明文落盘（设计取舍）**（P3，设计取舍）
  `userData/ai/sessions.json` 以明文 JSON 保存提问/回答/截断原因（`ai-service.js:66-71`、`ai-store.js:158-164`）；仅 Key 走 safeStorage，会话未承诺加密。影响：本机其它进程/备份同步可读。建议：README/规格明示不加密与保留期，评估可选加密，保留「清除会话」入口。

### 4.2 主进程 / 文件与窗口生命周期

- **KI-MP-03｜`create` 模式 TOCTOU 与 `createFile` 无 5MB 上限**（P3，未解决）
  `save-service.js:170-180,204-224` 的 create 只在写临时文件前检查 EEXIST，外部在窗口内新建同名文件会被 rename 覆盖（探针复现）；`fs-service.js:318-333` 的 `createFile` 不校验字节上限，可创建随后 `readFile` 报 `TOO_LARGE` 的文件。建议：create 发布前二次 `lstat`/exclusive 发布；`createFile` 复用 `MAX_TEXT_BYTES`；补测试。
- **KI-MP-04｜watcher 容错与自写抑制边界**（P3，部分解决）
  父目录 error/不可监听后只停止并记日志，需下次 `setActiveFile` 重挂（`main.js:297-302,346-364`）；根目录递归 watcher 运行期 `error` 静默 stop（`:220-235`），`fs:set-roots` 返回的 `watched` 未被渲染层检查，根的自动刷新可能静默失效；慢盘下 150ms 防抖 + 3s 窗口可能先于 `lastWrite` 记录而多推一次 `changed`（渲染层已用 `selfWrittenHashes` 过滤）。建议：error 退避重挂、根 watcher 记录/通知、保存中延后检查；补错误注入测试。
- **KI-MP-05｜窗口位置/大小最后 400ms 变更丢失**（P3，未解决）
  `main.js:457-460,479-492,500-516,1033-1044`：resize/move 仅 400ms 防抖；正常关窗 `closed` 先把 `mainWindow=null`，`before-quit` 的 `saveWindowState` 因 guard 直接返回；最后 <400ms 的移动/缩放不落盘。建议：`close`/`closed` 用当前 `win` bounds 先 flush 并清 timer。
- **KI-MP-06｜second-instance 冷启动丢目标、只转发单目标**（P3，未解决）
  `main.js:89-101,942-954`：首实例窗口/渲染层未就绪时 `app:open-path` 可能丢失且无队列/重试；只转发 `open || root` 之一，多裸路径仅首个生效。建议：主进程保存 pendingOpen/ready 握手，队列与多目标；补测试。
- **KI-MP-07｜设置清洗边角（快捷键顺序 / clampNumber / clearRecent）**（P3，未解决）
  主进程按 `Object.entries` 顺序、渲染层按固定动作顺序解析冲突（`settings-shortcuts.js:106-121`、`shortcuts.js:117-134`），两端覆盖结果可不同；互换两个默认键无法表达；`clampNumber(null/''/false)` 因 `Number()` 得 0 落 min（`state-store.js:78-82`）；`clearRecent` 不清 `lastFile/lastFolder`（`:332-336`），清空后 `startupMode='last-file'` 仍打开旧文件、另存默认目录仍取旧路径。建议：两端统一固定顺序；定义互换语义；`clampNumber` 仅接受 number/数字字符串；清理 `last*`；补测试。
- **KI-MP-08｜Windows-only 假设与平台化**（P3，设计取舍）
  产品/打包/CI 实际仅 Windows（`package.mjs:121-122`、`ci.yml:10`、`CONTRACTS.md:65`），但运行时仍暴露 `platform` 与跨平台路径逻辑：`remapPath` 硬编码 `\\`（`state-store.js:162-172`）、`resolveSaveImageDir` 无条件小写比较（`fs-service.js:121-123`，Linux 会放行大小写变体）、递归 `fs.watch` 跨平台未验证。建议：明确 Windows-only，或按 `process.platform` 平台化并补 CI 矩阵；`matchesWatchedFileName` 已支持注入平台。
- **KI-MP-09｜Markdown 扩展名策略不一致**（P3，未解决）
  打开对话框过滤 `md/markdown/mdown/mkd`（`main.js:665-671`），`MARKDOWN_EXTS` 仅 `.md/.markdown`（`fs-service.js:16`）；`.mdown/.mkd` 在树里不标 MD、另存为会被追加 `.md`；`rename` 不校验扩展名（可改 `.txt`）。建议：统一集合（移除 mdown/mkd 或加入并更新契约/测试）；明确 rename 策略。
- **KI-MP-10｜关窗等待自动保存期间崩溃不自动补关**（P3，未解决）
  用户先点关闭（`close` 被 preventDefault、`closeDialogOpen=true`）后渲染进程在自动保存中崩溃：`render-process-gone`（`main.js:440-455`）复位状态但不触发 `win.close()`，窗口停在空白页，需再点一次关闭（旧代码会等 30s）。建议：崩溃时若已有 `closeDialogOpen`/`forceClose` 就直接 `win.close()`；补「关窗等待期间崩溃」e2e。
- **KI-MP-11｜`before-quit` 停 watcher 在退出被取消时不恢复（待验证）**（P3，待验证）
  `main.js:1041-1044` 在 `before-quit` 先 `stopAllWatchers()`；若 `app.quit` 因未保存关闭被 preventDefault 且自动保存失败/取消而中止（`:462-477,574-580`），根 watcher 不会恢复（`watchedRootsKey` 未变，`app.js:1288-1301`），直到增删根/重启。常规退出/Alt+F4 走 close 流程；主要影响 `role: quit`（`menu.js:79`）或系统关机，需 Electron 实测。建议：退出取消时重新同步 watchers。

### 4.3 渲染层 / 交互

- **KI-UI-09｜切换文档时不清 AI 引用 chip 与选区快照**（P3，未解决）
  `applyDocument`/`resetToWelcome` 只 `discardReview`（`app.js:819,841`），不清 `selectionChip`；`buildSendContext` 仍优先发送 chip 文本（`ai-panel.js:1379-1388`），旧文档选区会随下一条消息发出，标签显示旧文件名。建议：chip 记录文档身份，切文档/关闭时清空或提示失效；补 e2e。
- **KI-UI-10｜设置搜索不覆盖快捷键动作行与关于页**（P3，未解决）
  搜索只遍历 `#settings .settings-row`（`settings.js:350-373`）；快捷键动作行在 `#settings-shortcut-groups`（`index.html:955`）、关于页为 `.settings-kv-row`（`:968-1047`），搜快捷键名/备份/版本无结果，与 `SETTINGS-PROPOSAL.md:158,381` 不符。建议：纳入搜索索引；补 e2e。
- **KI-UI-11｜切换文档时预览保留上一文档滚动比例**（P3，未解决）
  `preview.js:200-223` 在渲染新内容前读旧滚动比例并应用；`applyDocument`/`resetToWelcome` 只重置编辑器滚动（`app.js:820-822,843-845`）；从长文滚到底切到短文会停在旧比例。建议：切文档显式重置预览滚动（或按文档记忆）；补 e2e。
- **KI-UI-12｜查找定位在自动换行下按逻辑行估算，跳转可能不准**（P3，未解决）
  `editor.js:349-355` 用「逻辑行 × lineHeight」估算；默认 `wordWrap` 开启（`app.js:74`）；长行折行后命中可能不在视口。建议：用选区 rect/镜像测量定位；补折行查找测试。
- **KI-UI-13｜锚点链接大小写/符号不命中**（P3，未解决）
  标题 id 经 slugify 小写并去符号（`markdown.js:15-23,82-97`），`scrollToAnchor` 按原始 id 大小写敏感精确匹配（`preview.js:133-150`）；手写 `[x](#My-Heading)` / `#C++` 不命中。建议：进入前 slugify/归一匹配；补测试。
- **KI-UI-14｜大文件（接近 5MB）预览全量解析，输入停顿可能卡 UI**（P3，未解决）
  输入停顿 120ms 后全量 `renderPreview`（`app.js:741-746,778-783`、`preview.js:200-223`），文件上限 5MB（`fs-service.js:14`），无大小阈值/降级/worker；README 只记录长文写回慢。建议：超阈值延迟/禁用预览或分块/worker；补性能基线与已知限制。
- **KI-UI-15｜应用菜单提示静态 + 键盘不可导航**（P3，部分解决）
  `APP_MENU_DEFS`（`app.js:135` 起）的 hint 固定默认组合，改绑后仍显示旧键；`openAppMenu` 不移动焦点，`createContextMenu` 仅处理 Esc（`util.js:492-497`），`keepFocusOnMousedown`（`util.js:66-71`）还阻止工具栏按钮聚焦，键盘用户无法在菜单项间移动/激活。建议：hint 按 `resolveShortcuts` 动态渲染；补 roving focus/方向键/Enter；或明确列为 a11y 限制。
- **KI-UI-16｜`saveDocumentAs` / `forceSaveDocument` 不经 saveChain，期间外部变更未纳入 pending 重放**（P3，未解决）
  本轮 pending 重放只覆盖 `saveDocument` 的 saveChain（`app.js:1337-1360`）；另存为/冲突外强制覆盖不建立 saveChain，期间 `onFileChanged` 走即时路径，且另存为会换路径/清 pending（`app.js:1519-1580`、`1693-1705`）；极端时序可能与写入/路径切换竞态。建议：所有写盘入口共享保存链/pending 作用域；补竞态测试。

### 4.4 测试 / 工程 / 维护

- **KI-TEST-06｜崩溃关窗 E2E 较脆弱**（P3，部分解决）
  依赖 `render-process-gone` + 临时 `before-quit` hold（`e2e.js:4905-4907,4986-4989`）+ `forcefullyCrashRenderer()`（`:4928`）+ 3s 竞速，且必须置于所有 `executeJavaScript` 之后；Electron 退出/事件顺序变化或 hold 未释放时可能超时或丢 `results.json`。建议：保留末位约束并加超时兜底/独立阶段；在测试说明标注依赖。
- **KI-ENG-01｜`e2e.js` 单文件 5030 行、mock 触发词两处硬编码**（P3，未解决）
  `e2e.js` 5030 行（`await run(` 约 172、`shot` 28、`delay` 39），`smoke.mjs` 555 行；`触发提前结束/触发截断/触发空回复/触发超长文档审阅/慢速/触发限流/触发错误` 在 mock 与用例两处硬编码；`触发错误`（500）无 e2e 用例。建议：按阶段拆分模块、共享触发词常量/协议并在测试说明列映射；补 500 用例。
- **KI-ENG-02｜工程门禁与工具链**（P3，未解决）
  `npm test` 产生大量 `MODULE_TYPELESS_PACKAGE_JSON` 告警（渲染层 .js 为 ESM 但根 `package.json` 无 `"type"`；`check-syntax.mjs:31-35` 已用临时 `.mjs` 规避）；无 lint/format 配置；`check-syntax.mjs:17-26` 只校验 JS/MJS，不覆盖 JSON/HTML/CSS/ISL/YAML。建议：加 `src/renderer/package.json` 声明 `{"type":"module"}`（或改 `.mjs`）；补 JSON/HTML/CSS 基础校验；引入 eslint/prettier/biome 纳入 CI。
- **KI-ENG-03｜工作区与文档数字维护靠手工**（P3，未解决）
  `2026-12-01.md`（0B）未跟踪、`未命名/` 空目录（`未命名.md` 已 ignore）；基线数字散落 README/PROJECT-INFO/INSTALLER/SETTINGS-PROPOSAL/QA-REPORT，无单一数据源或校验脚本；截图同步见 KI-DOC-01。建议：清理或忽略本地残留；脚本校验测试数/截图哈希；发版 checklist 固化同步步骤。
- **KI-DOC-02｜历史文档快照与当前数字并存（维护约定）**（P3，设计取舍）
  `docs/QA-REPORT.md`（v1.0.0 快照）、`docs/RELEASE-NOTES-v*`（历史发布说明）、`docs/INSTALLER.md`（v1.2.0 发布记录）、`SETTINGS-PROPOSAL.md` §14.3（2026-12-12 历史验收）内的旧数字均为有意保留；README/PROJECT-INFO 已区分「发布时」与当前工作树。建议：继续按「历史/当前」标注维护，每次发版只更新当前基线，历史快照加日期说明；本次已修正 `docs/CONTRACTS.md` 中 `setDirty` 的过时注释。

## 5. 需要产品决策 / 待验证

| 主题 | 关联条目 | 需要决定/验证的内容 |
| --- | --- | --- |
| 启动恢复 vs CLI/Explorer root | KI-UI-07 | 恢复旧根与打开指定目录冲突时，合并/激活新目录还是维持现状 |
| 长文写回性能策略 | KI-AI-01 | setRangeText + 应用级撤销栈 / 分帧写回 / 降低阈值 / 接受现状，需权衡 Ctrl+Z 与性能 |
| 平台范围 | KI-MP-08 | 明确 Windows-only，还是补 macOS/Linux 与 CI 矩阵 |
| 会话隐私 | KI-AI-13 | 会话明文是否可接受；是否需要加密/保留期/导出 |
| 打包版开发参数 | KI-SEC-01 | 保留打包 smoke 能力与关闭 `--ai-base-url`/`--e2e` 的取舍（独立测试构建/开关） |
| E2E 门禁 | KI-TEST-03 | 是否投入自托管桌面 runner 跑 E2E；或继续本地/发布前手工门禁 |
| 截图失败语义 | KI-TEST-04 | CDP 失败但回退成功算 pass（warning）还是严格 fail |
| incomplete 历史 | KI-AI-11 | 截断回答是否继续进入后续对话上下文 |
| 清除类操作 | KI-UI-02 | 会话保留当前对话、最近记录二次确认：改实现还是改规格 |
| 退出取消与 watcher | KI-MP-11 | 需在真实 Electron 中验证 `before-quit` 拦截后是否需恢复 watcher |

## 6. 已核实为设计取舍 / 已文档化（不重复立项）

- **产品边界（README「已知限制」）**：单文档编辑（无多标签页）、无协同/云同步、查找不提供替换、不支持拖 .md 到窗口打开、远程图片不自动加载（离线占位）、AI 仅 DeepSeek 两模型且无附件/联网搜索/会话导出、无多语言/自动更新、安装包未签名、便携版约 330MB（Electron 运行时占绝大部分）。
- **能力缺口（非缺陷）**：未实现草稿/崩溃恢复（`SAVE-SPEC.md` P2）；无 multi-tab；无 cloud sync。
- **有意设计**：打包不使用 asar（`PROJECT-INFO.local.md` 已明示，应用代码 <1MB）；发布脚本 owner/repo 硬编码（PROJECT-INFO §9 已记录，迁移仓库需改）；源码级契约测试为有意的安全/结构门禁（各测试头注释说明）；`window.__qm` 仅在 `?e2e=1` 暴露（主进程仅 e2e/autosave 模式加载该 URL）；回收站失败中止删除、空目录才可删（已有测试覆盖）。
- **已核实不成立/非缺陷**：`__qm` 暴露条件与文档一致；`remove` 的回收站/空目录边界无独立缺陷（仅极窄 TOCTOU）；`app.js` 的 `applyAiResult` insert/append 分支属保留兼容（清理项见 KI-AI-12）；历史快照数字与当前数字并存为有意保留（见 KI-DOC-02）。

---

*盘点来源：2026-12-16 全量代码审阅 + 四域只读复核（AI 写回、渲染层、主进程、测试/E2E/发布）+ 本轮修复批次。后续修复请按条目编号更新本文件。*
