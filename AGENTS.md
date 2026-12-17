# MoDex 项目协作约定

> 面向在本仓库工作的开发者与自动化 Agent；每轮开发都应遵守以下约定。

## 每轮修改的提交与推送

- 每轮修改功能或修复 bug：完成实现并通过相关验证（受影响的单元测试、语法检查、E2E 与文档）后，**自动在本地当前分支提交**，无需再次询问确认。
- **只有用户明确说明推送时才执行 `git push`**（包括 tag、release 分支与远端 release）。未明确说明时只做本地提交，不推送、不创建远端发布。
- 提交前核对 `git status` 与 `git diff --cached`：只纳入本轮相关源码、测试与文档；不要提交 `2026-12-01.md`、`未命名.md`、`release/`、`artifacts/`、`.acl-recovery/` 等本地或产物文件。`PROJECT-INFO.local.md` 永久本地，不提交。
- 提交信息沿用 `feat:` / `fix:` / `docs:` / `refactor:` / `perf:` / `test:` / `chore:` / `release:` 前缀；修复 `docs/KNOWN-ISSUES.md` 中的条目时在提交信息中引用编号（如 `KI-AI-02`）。

更详细的背景见 README「提交与推送约定」与 `docs/KNOWN-ISSUES.md` §0。
