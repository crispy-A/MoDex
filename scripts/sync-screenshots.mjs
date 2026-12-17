#!/usr/bin/env node
/**
 * 截图同步 / 校验：
 *   把 npm run smoke 产出的 artifacts/e2e/screenshots/*.png 同步到 docs/screenshots/，
 *   保留 v1.1 历史截图 24-ai-settings.png，并生成 SHA256SUMS.txt（当前 E2E 截图清单）。
 *
 * 用法：
 *   node scripts/sync-screenshots.mjs           # 同步并写入 SHA256SUMS.txt
 *   node scripts/sync-screenshots.mjs --check   # 只读校验（发版 / CI 可运行）
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDir, '..')
const sourceDir = path.join(projectRoot, 'artifacts', 'e2e', 'screenshots')
const docsDir = path.join(projectRoot, 'docs', 'screenshots')
const manifestPath = path.join(docsDir, 'SHA256SUMS.txt')
// v1.1 及更早版本的旧「AI 设置」弹窗截图：只保留在 docs，不参与当前 E2E 产物同步。
const PRESERVED_EXTRA = new Set(['24-ai-settings.png'])

function pngNames(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort((a, b) => a.localeCompare(b, 'en'))
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function manifestFor(names, hashes) {
  return `${names.map((name) => `${hashes.get(name)}  ${name}`).join('\n')}\n`
}

function fail(message) {
  console.error(`[screenshots] ${message}`)
  process.exit(1)
}

async function main() {
  const checkOnly = process.argv.includes('--check')
  if (!fs.existsSync(sourceDir)) {
    fail(`缺少 E2E 截图目录：${sourceDir}；请先运行 npm run smoke`)
  }
  const sources = pngNames(sourceDir)
  if (!sources.length) fail(`E2E 截图目录为空：${sourceDir}`)
  const sourceHashes = new Map(sources.map((name) => [name, sha256File(path.join(sourceDir, name))]))
  const expectedManifest = manifestFor(sources, sourceHashes)

  if (checkOnly) {
    const errors = []
    if (!fs.existsSync(docsDir)) {
      fail(`缺少文档截图目录：${docsDir}`)
    }
    const docsNames = pngNames(docsDir)
    const docsSet = new Set(docsNames)
    for (const name of sources) {
      const file = path.join(docsDir, name)
      if (!fs.existsSync(file)) {
        errors.push(`缺少文档截图：${name}`)
      } else if (sha256File(file) !== sourceHashes.get(name)) {
        errors.push(`截图哈希不一致：${name}`)
      }
    }
    for (const name of docsNames) {
      if (!sourceHashes.has(name) && !PRESERVED_EXTRA.has(name)) {
        errors.push(`docs/screenshots 有未登记的旧截图（请确认是否应保留）：${name}`)
      }
    }
    if (!fs.existsSync(manifestPath)) {
      errors.push('缺少 docs/screenshots/SHA256SUMS.txt')
    } else if (fs.readFileSync(manifestPath, 'utf8') !== expectedManifest) {
      errors.push('docs/screenshots/SHA256SUMS.txt 与当前截图不一致')
    }
    if (errors.length) {
      for (const error of errors) console.error(`[screenshots] ❌ ${error}`)
      process.exit(1)
    }
    console.log(
      `[screenshots] ✅ 校验通过：${sources.length} 张当前截图与 artifacts 一致，保留 ${PRESERVED_EXTRA.size} 张历史截图`
    )
    return
  }

  await fsp.mkdir(docsDir, { recursive: true })
  let copied = 0
  let unchanged = 0
  for (const name of sources) {
    const from = path.join(sourceDir, name)
    const to = path.join(docsDir, name)
    const same = fs.existsSync(to) && sha256File(to) === sourceHashes.get(name)
    if (same) {
      unchanged += 1
      continue
    }
    await fsp.copyFile(from, to)
    copied += 1
    if (sha256File(to) !== sourceHashes.get(name)) fail(`复制后哈希不一致：${name}`)
  }
  let removed = 0
  for (const name of pngNames(docsDir)) {
    if (sourceHashes.has(name) || PRESERVED_EXTRA.has(name)) continue
    await fsp.rm(path.join(docsDir, name), { force: true })
    removed += 1
  }
  const previousManifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null
  if (previousManifest !== expectedManifest) {
    await fsp.writeFile(manifestPath, expectedManifest, 'utf8')
  }
  console.log(
    `[screenshots] ✅ 同步完成：${sources.length} 张当前截图（复制 ${copied}，未变 ${unchanged}，清理 ${removed}），` +
      `保留历史 ${PRESERVED_EXTRA.size} 张；校验清单：${path.relative(projectRoot, manifestPath)}`
  )
}

main().catch((error) => {
  console.error('[screenshots] 失败：', error)
  process.exit(1)
})
