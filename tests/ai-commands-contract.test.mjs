/**
 * AI 指令契约测试：主进程（CommonJS，settings 清洗）与渲染层（ESM，即时校验）
 * 的枚举 / 上限 / 正则 / 清洗行为必须一致，避免两端漂移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import main from '../src/main/ai/ai-commands.js'
import * as renderer from '../src/renderer/js/ai-commands.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8')
const settingsJs = fs.readFileSync(path.join(root, 'src', 'renderer', 'js', 'settings.js'), 'utf8')

/** 读取设置页静态 select 的 option value（保持 HTML 顺序） */
function selectValues(id) {
  const match = html.match(new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`))
  if (!match) return []
  return [...match[1].matchAll(/<option value="([^"]*)"/g)].map((item) => item[1])
}

test('契约：主进程与渲染层的指令枚举/上限/正则一致', () => {
  assert.equal(renderer.COMMAND_ID_PATTERN.source, main.COMMAND_ID_PATTERN.source)
  assert.equal(renderer.COMMAND_BUILTIN_PREFIX, main.COMMAND_BUILTIN_PREFIX)
  assert.deepEqual([...renderer.COMMAND_SCOPES], [...main.COMMAND_SCOPES])
  assert.deepEqual([...renderer.COMMAND_APPLIES], [...main.COMMAND_APPLIES])
  assert.equal(renderer.COMMAND_LABEL_MAX, main.COMMAND_LABEL_MAX)
  assert.equal(renderer.COMMAND_PROMPT_MAX, main.COMMAND_PROMPT_MAX)
  assert.equal(renderer.MAX_CUSTOM_COMMANDS, main.MAX_CUSTOM_COMMANDS)
})

test('契约：两端 sanitizeCustomCommands 对同一输入给出相同结果', () => {
  const input = [
    { id: ' a ', label: 'A', prompt: 'p', scope: 'selection', apply: 'replace' },
    { id: 'a', label: 'dup', prompt: 'dup' },
    { id: 'builtin:polish', label: 'fake', prompt: 'x' },
    { id: 'bad id', label: 'bad', prompt: 'x' },
    { id: 'b', label: 'B', prompt: 'p\tr', scope: 'weird', apply: 'weird' },
    null,
    'str',
  ]
  const fromMain = main.sanitizeCustomCommands(input)
  const fromRenderer = renderer.sanitizeCustomCommands(input)
  // 渲染层额外带 builtin:false 标记；主进程用于落盘不带该字段
  assert.deepEqual(
    fromRenderer.map(({ builtin, ...rest }) => rest),
    fromMain
  )
  assert.ok(fromRenderer.every((command) => command.builtin === false))
})

test('契约：内置指令的 scope / apply 落在共享枚举内，关键写回语义固定为 11 条', () => {
  assert.equal(renderer.BUILTIN_COMMANDS.length, 11, '内置指令固定 11 条')
  for (const command of renderer.BUILTIN_COMMANDS) {
    assert.ok(main.COMMAND_SCOPES.includes(command.scope), `${command.id} scope 不在共享枚举内`)
    assert.ok(main.COMMAND_APPLIES.includes(command.apply), `${command.id} apply 不在共享枚举内`)
  }
  const byId = Object.fromEntries(renderer.BUILTIN_COMMANDS.map((command) => [command.id, command]))
  // scope = 附带内容；apply = 回答去向。续写是片段追加、整理为表格是替换选区。
  assert.equal(byId['builtin:continue'].scope, 'document')
  assert.equal(byId['builtin:continue'].apply, 'append')
  assert.equal(byId['builtin:to-table'].scope, 'selection')
  assert.equal(byId['builtin:to-table'].apply, 'replace')
  assert.equal(byId['builtin:fix-typo'].scope, 'document')
  assert.equal(byId['builtin:fix-typo'].apply, 'document')
  assert.equal(byId['builtin:summary'].apply, 'none')
})

test('契约：设置页 scope / apply 选项与主进程枚举一致，标签覆盖全部取值', () => {
  assert.deepEqual(selectValues('settings-cmd-scope'), [...main.COMMAND_SCOPES])
  // apply 的 UI 顺序以「替换选区」优先（与表单默认值一致），这里校验集合与枚举完全一致
  const applyValues = selectValues('settings-cmd-apply')
  assert.equal(applyValues.length, main.COMMAND_APPLIES.length)
  for (const value of main.COMMAND_APPLIES) {
    assert.ok(applyValues.includes(value), `设置页缺少 apply 选项：${value}`)
  }
  // 设置页内置数量说明需与 BUILTIN_COMMANDS 条数一致
  assert.ok(html.includes(`${renderer.BUILTIN_COMMANDS.length} 条 · 只读`), '设置页内置指令数量说明应同步')
  // settings.js 的展示标签需覆盖全部枚举（新增取值不能没有中文说明）
  for (const key of main.COMMAND_SCOPES) {
    assert.ok(new RegExp(`\\b${key}:`).test(settingsJs), `settings.js 缺少 scope 标签：${key}`)
  }
  for (const key of main.COMMAND_APPLIES) {
    assert.ok(new RegExp(`\\b${key}:`).test(settingsJs), `settings.js 缺少 apply 标签：${key}`)
  }
  // 说明文案需体现「scope = 附带内容；apply = 回答去向」
  assert.match(html, /附带的内容/)
  assert.match(html, /回答去向/)
})
