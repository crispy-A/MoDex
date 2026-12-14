/**
 * 设置页契约测试（源码级）：
 * 设置页取代了旧的 AI 设置 / 指令弹窗，页面骨架、入口、分区 id 与关键控件
 * 是 e2e 与后续维护的稳定接口，改动时应有意识地同步本测试。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

const html = read('src/renderer/index.html')
const appJs = read('src/renderer/js/app.js')
const settingsJs = read('src/renderer/js/settings.js')
const shortcutsJs = read('src/renderer/js/shortcuts.js')
const aiPanelJs = read('src/renderer/js/ai-panel.js')
const styles = read('src/renderer/styles.css')
const iconsJs = read('src/renderer/js/icons.js')

const SECTION_IDS = ['general', 'editor', 'preview', 'ai', 'ai-commands', 'shortcuts', 'about']
const NAV_IDS = ['general', 'editor', 'preview', 'ai', 'shortcuts', 'about']

function sectionIds() {
  return [...html.matchAll(/data-settings-page="([^"]+)"/g)].map((match) => match[1])
}

test('设置页骨架：分区与导航 id 稳定且唯一', () => {
  const sections = sectionIds()
  assert.deepEqual(sections, SECTION_IDS)
  assert.equal(new Set(sections).size, sections.length, '分区 id 不应重复')

  const navIds = [...html.matchAll(/data-settings-nav="([^"]+)"/g)].map((match) => match[1])
  assert.deepEqual(navIds, NAV_IDS)
  // 子页（AI 指令）不出现在侧栏，但必须在 PAGE_META 中登记
  assert.ok(settingsJs.includes("'ai-commands'"), 'settings.js 应登记 AI 指令子页')
})

test('设置页入口：工具栏齿轮 / Ctrl+, / 帮助菜单 / AI 面板深链', () => {
  assert.ok(
    /id="settings-toggle"[\s\S]*?data-action="open-settings"/.test(html),
    '工具栏应有设置齿轮入口'
  )
  assert.ok(
    appJs.includes('open-settings') && appJs.includes("'app:settings'"),
    'DOM data-action 应映射到 app:settings'
  )
  assert.ok(
    /resolveShortcutAction/.test(appJs) && /resolveShortcuts/.test(appJs),
    '应用级快捷键应走 shortcuts.js 的映射（含 Ctrl+,）'
  )
  assert.ok(
    /id: 'app:settings'[\s\S]{0,120}?combo: 'Ctrl\+,'/.test(shortcutsJs),
    '默认快捷键应包含 Ctrl+, 打开设置'
  )
  assert.ok(
    /label: '设置…'[\s\S]*?action: 'app:settings'/.test(appJs),
    '帮助菜单应包含「设置…」'
  )
  assert.ok(
    /label: '键盘快捷键', action: 'app:settings-shortcuts'/.test(appJs) &&
      /label: '关于 MoDex', action: 'app:settings-about'/.test(appJs),
    '快捷键 / 关于菜单项应指向设置页分区'
  )
  assert.ok(aiPanelJs.includes("deps.openSettings?.('ai')"), 'AI 面板设置入口应深链到 AI 分区')
})

test('旧 AI 设置 / 指令弹窗已退役，避免同一设置多处维护', () => {
  for (const id of ['ai-settings', 'ai-key-input', 'ai-key-save', 'ai-commands', 'ai-cmd-label', 'ai-cmd-save']) {
    assert.equal(html.includes(`id="${id}"`), false, `index.html 不应再包含 #${id}`)
  }
  assert.equal(/\$\(['"]#ai-settings['"]\)/.test(aiPanelJs), false, 'ai-panel.js 不应引用旧设置弹窗')
  assert.equal(/\$\(['"]#ai-commands['"]\)/.test(aiPanelJs), false, 'ai-panel.js 不应引用旧指令弹窗')
})

test('AI 指令子页：管理入口与导入导出控件存在', () => {
  assert.ok(html.includes('data-settings-open-page="ai-commands"'), 'AI 分区应有指令管理入口')
  for (const id of [
    'settings-builtin-list',
    'settings-custom-list',
    'settings-cmd-label',
    'settings-cmd-prompt',
    'settings-cmd-scope',
    'settings-cmd-apply',
    'settings-cmd-save',
    'settings-cmd-import',
    'settings-cmd-export',
    'settings-cmd-import-file',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `AI 指令子页缺少 #${id}`)
  }
  assert.ok(settingsJs.includes('COMMAND_SCOPES') && settingsJs.includes('COMMAND_APPLIES'))
  assert.ok(settingsJs.includes('serializeCommands') && settingsJs.includes('parseCommandsImport'))
})

test('设置页控件与图标：控件容器与新增图标齐全', () => {
  for (const selector of [
    '.settings-panel',
    '.settings-nav-item',
    '.settings-row',
    '.settings-seg',
    '.settings-switch',
    '.settings-stepper',
    '.settings-select',
    '.settings-style-card',
    '.settings-model-card',
    '.settings-search-result',
  ]) {
    assert.ok(styles.includes(selector), `styles.css 缺少 ${selector}`)
  }
  for (const icon of ['pencil', 'eye', 'keyboard', 'external', 'chevronLeft']) {
    assert.ok(new RegExp(`\\n  ${icon}: svg\\(`).test(iconsJs), `icons.js 缺少 ${icon} 图标`)
  }
  assert.ok(styles.includes('@media (max-width: 980px)'), '设置页应有窄窗口适配')
})

test('设置页行为约定：即改即存 / 键盘与聚焦 / 安全说明', () => {
  assert.ok(settingsJs.includes('persistSettings') || settingsJs.includes('persist('), '设置页应走统一持久化')
  assert.ok(settingsJs.includes('function focusables'), '设置页应有焦点陷阱')
  assert.ok(settingsJs.includes('is-searching'), '搜索应支持结果态')
  assert.ok(
    /prefers-reduced-motion[\s\S]*?\.settings/.test(styles),
    '设置页动效应尊重 reduced-motion'
  )
  assert.ok(html.includes('恢复本页默认值'), '设置页应提供分区默认值恢复')
})

test('设置页 P1 / P2：新偏好、快捷键编辑与设置备份控件存在', () => {
  for (const id of [
    'settings-restore-folders',
    'settings-startup-mode',
    'settings-editor-font',
    'settings-tab-size',
    'settings-word-wrap',
    'settings-preview-sync',
    'settings-preview-width',
    'settings-shortcut-groups',
    'settings-shortcuts-reset-all',
    'settings-userdata-path',
    'settings-open-userdata',
    'settings-clear-recent',
    'settings-export-backup',
    'settings-import-backup',
    'settings-import-paste',
    'settings-import-file',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`)
  }
  assert.ok(styles.includes('.settings-shortcut-row'), 'styles.css 缺少快捷键编辑行样式')
  assert.ok(styles.includes('--preview-max-width'), 'styles.css 应支持预览宽度变量')
  assert.ok(styles.includes('data-editor-font="system"'), 'styles.css 应支持系统字体')
  assert.ok(styles.includes('data-word-wrap="off"'), 'styles.css 应支持关闭自动换行')
  assert.ok(settingsJs.includes('renderShortcuts') && settingsJs.includes('withShortcutOverride'))
  assert.ok(settingsJs.includes('serializeSettingsBackup') && settingsJs.includes('parseSettingsBackup'))
  assert.ok(settingsJs.includes('applyImportedSettings'), '设置页导入应复用 app.js 的 applyImportedSettings')
  assert.ok(appJs.includes('resolveShortcuts') && appJs.includes('resolveShortcutAction'), '应用级快捷键应走 shortcuts.js')
  assert.ok(appJs.includes('applyWordWrap') && appJs.includes('applyPreviewWidth'), 'P1 偏好应有应用函数')
})

test('设置页不与 e2e 钩子冲突：__qm 仍只在 e2e 模式暴露', () => {
  assert.ok(appJs.includes("new URLSearchParams(window.location.search).get('e2e') === '1'"))
  assert.ok(appJs.includes('window.__qm = e2eHooks'))
})
