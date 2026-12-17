/**
 * 构建实时渲染编辑器的离线 ESM bundle。
 *
 * - 入口：src/renderer/live/entry.js（CodeMirror 6 源码）
 * - 产物：src/renderer/vendor/live-editor.bundle.js（提交到仓库，随 src/ 进入发行包）
 * - 运行时不依赖 node_modules / 构建步骤；仅修改 live 源码或升级依赖时需要重新运行本脚本。
 * - `--check` 只构建到内存并与已提交产物比较，用于 CI 防止源码与 bundle 漂移。
 */
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'src/renderer/live/entry.js')
const outfile = path.join(root, 'src/renderer/vendor/live-editor.bundle.js')
const check = process.argv.includes('--check')

const result = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
})

const output = result.outputFiles?.[0]
if (!output) throw new Error('esbuild 没有生成输出文件')
const code = output.text
const existing = fs.existsSync(outfile) ? fs.readFileSync(outfile, 'utf8') : null

if (check) {
  if (existing !== code) {
    console.error('实时编辑器 bundle 已过期：请运行 npm run build:live 后提交 src/renderer/vendor/live-editor.bundle.js')
    process.exit(1)
  }
  console.log(`实时编辑器 bundle 校验通过（${(code.length / 1024).toFixed(1)} KB）`)
} else {
  fs.mkdirSync(path.dirname(outfile), { recursive: true })
  fs.writeFileSync(outfile, code, 'utf8')
  console.log(`已生成 ${path.relative(root, outfile)}（${(code.length / 1024).toFixed(1)} KB）`)
}
