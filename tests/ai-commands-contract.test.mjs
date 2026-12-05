/**
 * AI 指令契约测试：主进程（CommonJS，settings 清洗）与渲染层（ESM，即时校验）
 * 的枚举 / 上限 / 正则 / 清洗行为必须一致，避免两端漂移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import main from '../src/main/ai/ai-commands.js'
import * as renderer from '../src/renderer/js/ai-commands.js'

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
