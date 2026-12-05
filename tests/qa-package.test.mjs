/**
 * 发行包边界（静态门禁）。
 *
 * docs/ 是仓库资产：内部设计规范、SAVE-SPEC 的竞态分析、QA 报告的缺陷清单与威胁模型。
 * 运行时不读取它，随用户分发只会暴露实现细节，因此打包脚本不得把它拷进 resources/app。
 * 这里直接对 scripts/package.mjs 做文本断言——脚本本身是 CLI 入口，
 * import 会触发打包，所以只能静态检查。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scriptPath = path.join(projectRoot, 'scripts', 'package.mjs')
const source = fs.readFileSync(scriptPath, 'utf8')

/** 提取 `fsp.cp(path.join(projectRoot, '<name>')` 里的源目录名 */
function copiedAppRoots() {
  const pattern = /fsp\.cp\(\s*path\.join\(projectRoot,\s*'([^']+)'\)/g
  return [...source.matchAll(pattern)].map((match) => match[1])
}

test('package.mjs：把 docs/ 拷进发行包会失败', () => {
  assert.ok(
    !/path\.join\(projectRoot,\s*'docs'\)/.test(source),
    '打包脚本不应再引用 docs 目录（docs/ 是仓库资产，不进发行包）'
  )
  assert.ok(!copiedAppRoots().includes('docs'))
})

test('package.mjs：resources/app 只包含运行时需要的 src 与 assets', () => {
  assert.deepEqual(copiedAppRoots().sort(), ['assets', 'src'])
})

test('package.mjs：许可文件随发行包分发，且 Electron 的 LICENSE 不被 MoDex 的覆盖', () => {
  // MIT 要求副本保留版权与许可声明：MoDex 的 LICENSE 与第三方声明必须进发行包根目录。
  const copiedFiles = [...source.matchAll(/for \(const name of \[([^\]]+)\]\)/g)]
    .flatMap((match) => [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]))
  for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES']) {
    assert.ok(copiedFiles.includes(name), `打包脚本应把 ${name} 拷进发行包根目录`)
  }
  // Electron 自带的 LICENSE 与 MoDex 的同名，必须先另存，否则 Electron/Node.js 的 MIT 声明会丢失。
  assert.ok(
    /fsp\.rename\(\s*electronLicense,\s*path\.join\(outDir,\s*'LICENSE\.electron\.txt'\)/.test(source),
    '应先把 Electron 的 LICENSE 另存为 LICENSE.electron.txt，再拷入 MoDex 的 LICENSE'
  )
})
