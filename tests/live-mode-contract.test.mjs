/**
 * 实时渲染模式配置与源码契约：
 * - 主进程 / 渲染层视图模式白名单包含 live，旧值仍保留；
 * - 快捷键两侧同源新增 view:live = Ctrl+4；
 * - 设置页有「实时渲染」选项、实时模式下隐藏三态切换、DOM 提供 #live-editor。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import mainStore from '../src/main/state-store.js'
import mainShortcuts from '../src/main/settings-shortcuts.js'
import * as rendererShortcuts from '../src/renderer/js/shortcuts.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')

test('视图模式白名单：主进程包含 live；非法值回落 split；edit/split/preview 保持可用', () => {
  assert.ok(mainStore.VIEW_MODES.includes('live'))
  assert.deepEqual(mainStore.VIEW_MODES.slice(0, 3), ['edit', 'split', 'preview'])
  assert.equal(mainStore.sanitizeSettings({ viewMode: 'live' }).viewMode, 'live')
  assert.equal(mainStore.sanitizeSettings({ viewMode: 'split' }).viewMode, 'split')
  assert.equal(mainStore.sanitizeSettings({ viewMode: 'hologram' }).viewMode, 'split')
  assert.equal(mainStore.sanitizeSettings({}).viewMode, 'split')
})

test('快捷键：view:live 默认 Ctrl+4，渲染层与主进程同源', () => {
  assert.equal(rendererShortcuts.DEFAULT_SHORTCUTS['view:live'], 'Ctrl+4')
  assert.equal(mainShortcuts.DEFAULT_SHORTCUTS['view:live'], 'Ctrl+4')
  assert.ok(mainShortcuts.SHORTCUT_ACTION_IDS.includes('view:live'))
  assert.ok(rendererShortcuts.SHORTCUT_ACTION_IDS.includes('view:live'))
  const resolved = rendererShortcuts.resolveShortcuts({})
  assert.equal(resolved['view:live'], 'Ctrl+4')
  assert.equal(
    rendererShortcuts.resolveShortcutAction(resolved, {
      key: '4',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    }),
    'view:live'
  )
})

test('设置页提供实时渲染选项，实时模式下隐藏编辑/分栏/预览三态切换', () => {
  const html = read('src/renderer/index.html')
  const css = read('src/renderer/styles.css')
  const app = read('src/renderer/js/app.js')
  const settings = read('src/renderer/js/settings.js')
  const menu = read('src/main/menu.js')

  assert.ok(html.includes('data-view-mode="live"'))
  assert.ok(html.includes('id="live-editor"'))
  assert.ok(settings.includes("VIEW_MODES = ['edit', 'split', 'preview', 'live']"))
  assert.match(css, /#app\[data-view="live"\]\s+#view-switch\s*\{[^}]*display:\s*none/)
  assert.match(css, /#app\[data-view="live"\]\s+#live-editor\s*\{[^}]*display:\s*flex/)
  assert.match(css, /#app\[data-view="live"\]\s+#panes\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.ok(app.includes("import { createLiveEditor } from '../vendor/live-editor.bundle.js'"))
  assert.ok(app.includes("'view:live': () => setViewMode('live')"))
  assert.ok(app.includes('function initLiveEditorController'))
  assert.ok(menu.includes("actionItem('实时渲染', 'view:live', 'CmdOrCtrl+4')"))
})
