/**
 * 编辑器增强模块测试：
 * - planTabEdit / planListEnterEdit 纯函数：多行缩进 / 反缩进、单行反缩进、空列表项回车的
 *   区块计算与选区偏移，必须与旧 replaceValue 实现完全等价（tabSize 2 / 4、边界选区）；
 * - 源码契约：这些路径改走 execCommand('insertText') 的可撤销写入（失败回退 setRangeText + input），
 *   不再直接整段替换 textarea.value（会清空原生撤销栈）。
 * 说明：真实的 Ctrl+Z 撤销行为需在 Electron 里由 e2e 验证，这里覆盖计划与写入路径契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { planListEnterEdit, planTabEdit } from '../src/renderer/js/editor.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const editorJs = fs.readFileSync(path.join(root, 'src/renderer/js/editor.js'), 'utf8')

/** 按 replace 计划把 [from, to) 替换为 text，返回新文本（与编辑器实际写入等价） */
function applyReplacePlan(value, plan) {
  assert.ok(plan && plan.kind === 'replace', '需要 replace 计划')
  return value.slice(0, plan.from) + plan.text + value.slice(plan.to)
}

test('planTabEdit：单行 Tab 插入 2 / 4 空格（非法宽度回退 2）', () => {
  assert.deepEqual(planTabEdit('abc', 1, 1, { size: 2 }), { kind: 'insert', text: '  ' })
  assert.deepEqual(planTabEdit('abc', 1, 1, { size: 4 }), { kind: 'insert', text: '    ' })
  // 默认 2；非法 size（3）回退 2；空文档同样插入空格
  assert.deepEqual(planTabEdit('abc', 3, 3, {}), { kind: 'insert', text: '  ' })
  assert.deepEqual(planTabEdit('abc', 0, 0, { size: 3 }), { kind: 'insert', text: '  ' })
  assert.deepEqual(planTabEdit('', 0, 0, { size: 4 }), { kind: 'insert', text: '    ' })
  // 单行选区：仍以空格替换选区（与旧 insertTextAtSelection 行为一致）
  assert.deepEqual(planTabEdit('abc', 0, 2, { size: 2 }), { kind: 'insert', text: '  ' })
})

test('planTabEdit：单行 Shift+Tab 删除缩进并左移选区（2 / 4 空格、非整倍数）', () => {
  // size=2、行首 3 空格 → 3 % 2 = 1 → 删 1 个
  const three = planTabEdit('   abc', 4, 5, { shiftKey: true, size: 2 })
  assert.equal(three.kind, 'replace')
  assert.equal(three.from, 0)
  assert.equal(three.to, 1)
  assert.equal(three.text, '')
  assert.equal(three.selectionStart, 3)
  assert.equal(three.selectionEnd, 4)
  assert.equal(applyReplacePlan('   abc', three), '  abc')

  // size=4、行首 6 空格 → 6 % 4 = 2 → 删 2 个，选区左移 2
  const six = planTabEdit('      abc', 8, 9, { shiftKey: true, size: 4 })
  assert.equal(six.from, 0)
  assert.equal(six.to, 2)
  assert.equal(six.selectionStart, 6)
  assert.equal(six.selectionEnd, 7)
  assert.equal(applyReplacePlan('      abc', six), '    abc')

  // 回到 Tab 宽度的倍数：4 空格删 4；8 空格也只删 4
  assert.equal(planTabEdit('    abc', 4, 4, { shiftKey: true, size: 4 }).to, 4)
  assert.equal(planTabEdit('        abc', 8, 9, { shiftKey: true, size: 4 }).to, 4)

  // 行首无缩进 → null（不改内容）
  assert.equal(planTabEdit('abc', 1, 1, { shiftKey: true, size: 2 }), null)
  assert.equal(planTabEdit('abc', 1, 1, { shiftKey: true, size: 4 }), null)

  // 缩进不在第一行：只改当前行行首，选区按行首计算
  const line2 = planTabEdit('aa\n   bb', 5, 6, { shiftKey: true, size: 2 })
  assert.equal(line2.from, 3)
  assert.equal(line2.to, 4)
  assert.equal(line2.selectionStart, 4)
  assert.equal(line2.selectionEnd, 5)
  assert.equal(applyReplacePlan('aa\n   bb', line2), 'aa\n  bb')
})

test('planTabEdit：多行 Tab 整块缩进，选区按行数偏移（2 / 4 空格）', () => {
  const value = 'aa\nbb\ncc'
  // size=2：选区 [1, 6) 跨三行
  const plan = planTabEdit(value, 1, 6, { size: 2 })
  assert.equal(plan.kind, 'replace')
  assert.equal(plan.from, 0)
  assert.equal(plan.to, 8)
  assert.equal(plan.text, '  aa\n  bb\n  cc')
  assert.equal(plan.selectionStart, 3)
  assert.equal(plan.selectionEnd, 12)
  assert.equal(applyReplacePlan(value, plan), '  aa\n  bb\n  cc')

  // size=4：选区 [0, 4) 覆盖前两行（结束于第二行内），块尾在第二行行尾
  const plan4 = planTabEdit(value, 0, 4, { size: 4 })
  assert.equal(plan4.from, 0)
  assert.equal(plan4.to, 5)
  assert.equal(plan4.text, '    aa\n    bb')
  assert.equal(plan4.selectionStart, 4)
  assert.equal(plan4.selectionEnd, 12)
  assert.equal(applyReplacePlan(value, plan4), '    aa\n    bb\ncc')

  // 选区恰好在换行符上：换行符所在行仍属于缩进块
  const atNewline = planTabEdit('aa\nbb', 2, 3, { size: 2 })
  assert.equal(applyReplacePlan('aa\nbb', atNewline), '  aa\n  bb')
  assert.equal(atNewline.selectionStart, 4)
  assert.equal(atNewline.selectionEnd, 7)

  // 空行同样按行缩进（保留空行，不丢行）
  const blank = planTabEdit('a\n\nb', 0, 3, { size: 2 })
  assert.equal(applyReplacePlan('a\n\nb', blank), '  a\n  \n  b')
})

test('planTabEdit：多行 Shift+Tab 按行删除缩进，选区按首行 / 总删除量偏移', () => {
  const value = '  aa\n    bb\ncc'
  // 选区 [2, 10)：从第一行文字开始，到第二行文字结束
  const plan = planTabEdit(value, 2, 10, { shiftKey: true, size: 2 })
  assert.equal(plan.kind, 'replace')
  assert.equal(plan.from, 0)
  assert.equal(plan.to, 11)
  assert.equal(plan.text, 'aa\n  bb')
  assert.equal(plan.selectionStart, 0)
  assert.equal(plan.selectionEnd, 6)
  assert.equal(applyReplacePlan(value, plan), 'aa\n  bb\ncc')

  // size=4 且缩进不是 4 的倍数：行首 3 空格删 3，行首 6 空格删 2
  const mixed = '   aa\n      bb\ncc'
  const plan4 = planTabEdit(mixed, 3, 13, { shiftKey: true, size: 4 })
  assert.equal(plan4.from, 0)
  assert.equal(plan4.to, 14)
  assert.equal(plan4.text, 'aa\n    bb')
  assert.equal(plan4.selectionStart, 0)
  assert.equal(plan4.selectionEnd, 8)
  assert.equal(applyReplacePlan(mixed, plan4), 'aa\n    bb\ncc')

  // 多行里没有任何一行带缩进 → null（旧实现会整段重写并破坏撤销栈）
  assert.equal(planTabEdit('aa\nbb', 0, 5, { shiftKey: true, size: 2 }), null)

  // 文档首字符就是换行且选区从 0 开始：旧实现的选区收敛会把起点移到下一行行首，这里保持等价
  const leadingNewline = planTabEdit('\nbbb', 0, 4, { shiftKey: true, size: 2 })
  assert.equal(leadingNewline.kind, 'replace')
  assert.equal(applyReplacePlan('\nbbb', leadingNewline), '\nbbb')
  assert.equal(leadingNewline.selectionStart, 1)
  assert.equal(leadingNewline.selectionEnd, 4)

  // 纯空格行也参与缩进删除
  const blank = planTabEdit('  a\n  \n  b', 0, 8, { shiftKey: true, size: 2 })
  assert.equal(applyReplacePlan('  a\n  \n  b', blank), 'a\n\nb')
})

test('planListEnterEdit：空列表项回车退出并保留缩进（可撤销替换）', () => {
  const dash = planListEnterEdit('- ', 2, 2)
  assert.equal(dash.kind, 'replace')
  assert.equal(dash.from, 0)
  assert.equal(dash.to, 2)
  assert.equal(dash.text, '')
  assert.equal(dash.selectionStart, 0)
  assert.equal(dash.selectionEnd, 0)
  assert.equal(applyReplacePlan('- ', dash), '')

  // 带缩进：保留缩进
  const nested = planListEnterEdit('  - ', 4, 4)
  assert.equal(nested.kind, 'replace')
  assert.equal(nested.from, 0)
  assert.equal(nested.to, 4)
  assert.equal(nested.text, '  ')
  assert.equal(nested.selectionStart, 2)
  assert.equal(nested.selectionEnd, 2)
  assert.equal(applyReplacePlan('  - ', nested), '  ')

  // 有序列表 / 任务列表 / 引用块
  assert.deepEqual(planListEnterEdit('1. ', 3, 3), {
    kind: 'replace',
    from: 0,
    to: 3,
    text: '',
    selectionStart: 0,
    selectionEnd: 0,
  })
  assert.deepEqual(planListEnterEdit('- [ ] ', 6, 6), {
    kind: 'replace',
    from: 0,
    to: 6,
    text: '',
    selectionStart: 0,
    selectionEnd: 0,
  })
  assert.deepEqual(planListEnterEdit('> ', 2, 2), {
    kind: 'replace',
    from: 0,
    to: 2,
    text: '',
    selectionStart: 0,
    selectionEnd: 0,
  })

  // 非首行：只替换当前行前缀，保留前面的行与换行
  const second = planListEnterEdit('a\n- ', 4, 4)
  assert.equal(second.from, 2)
  assert.equal(second.to, 4)
  assert.equal(second.text, '')
  assert.equal(applyReplacePlan('a\n- ', second), 'a\n')
})

test('planListEnterEdit：非空列表项续写前缀（保持现有行为与禁用条件）', () => {
  assert.deepEqual(planListEnterEdit('- item', 6, 6), { kind: 'insert', text: '\n- ' })
  assert.deepEqual(planListEnterEdit('1. item', 7, 7), { kind: 'insert', text: '\n2. ' })
  assert.deepEqual(planListEnterEdit('- [x] done', 10, 10), { kind: 'insert', text: '\n- [ ] ' })
  assert.deepEqual(planListEnterEdit('> quote', 7, 7), { kind: 'insert', text: '\n> ' })
  assert.deepEqual(planListEnterEdit('  * item', 8, 8), { kind: 'insert', text: '\n  * ' })
  // 光标在列表项中间（前缀 + 已有内容）也续写
  assert.deepEqual(planListEnterEdit('- hello', 3, 3), { kind: 'insert', text: '\n- ' })

  // 非列表 / 空文档 → null
  assert.equal(planListEnterEdit('hello', 5, 5), null)
  assert.equal(planListEnterEdit('', 0, 0), null)
  // 有选区：交给默认行为（不拦截）
  assert.equal(planListEnterEdit('- item', 0, 3), null)
  // 未闭合代码围栏内：不续写
  assert.equal(planListEnterEdit('```\n- ', 6, 6), null)
  // 围栏闭合后恢复续写
  assert.deepEqual(planListEnterEdit('```\ncode\n```\n- item', 19, 19), {
    kind: 'insert',
    text: '\n- ',
  })
})

test('editor.js 源码契约：Tab / 空列表项走可撤销写入，不再整段改 textarea.value', () => {
  // 旧的 replaceValue（直接 textarea.value = nextValue）必须移除
  assert.equal(/function replaceValue\s*\(/.test(editorJs), false, '不应保留直接改 value 的 replaceValue')
  // 可撤销写入：优先 execCommand insertText，失败 / 结果不符时回退 setRangeText + input
  assert.ok(editorJs.includes('function replaceRangeUndoable'), '应存在 replaceRangeUndoable')
  assert.ok(editorJs.includes("execCommand('insertText', false, next)"), '应优先走 execCommand insertText')
  assert.ok(editorJs.includes("setRangeText(next, start, end, 'end')"), '失败应回退 setRangeText')
  assert.ok(editorJs.includes('emitInput()'), '兜底路径应派发 input 事件')
  // handleTab / handleEnter 使用纯函数计划，区块计算与选区偏移只有一份实现
  assert.ok(editorJs.includes('planTabEdit(textarea.value'), 'handleTab 应使用 planTabEdit')
  assert.ok(editorJs.includes('planListEnterEdit(textarea.value'), 'handleEnter 应使用 planListEnterEdit')
  // textarea.value 直接赋值只允许留在 setContent 与兜底还原两处
  const assignments = editorJs.match(/textarea\.value\s*=/g) || []
  assert.equal(assignments.length, 2, `textarea.value 直接赋值应仅剩 setContent / 兜底还原（实际 ${assignments.length} 处）`)
})
