/**
 * Markdown 渲染结果中的图片处理（预览与实时渲染块共用）：
 * - 相对路径按当前文档目录解析为 app://file；
 * - 远程图片保持离线占位，不发起网络加载；
 * - data: 图片直接保留；
 * - 缺地址 / 无法解析 / 加载失败显示占位。
 */

import { el, isAbsolutePath, truncate } from './util.js'

/** 安全解码 URI（失败时返回原值） */
function decodeSafe(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** 去掉链接里的 query / hash，仅保留路径 */
function stripSuffix(target) {
  const value = String(target ?? '')
  const hashIndex = value.indexOf('#')
  const queryIndex = value.indexOf('?')
  let end = value.length
  if (hashIndex >= 0) end = Math.min(end, hashIndex)
  if (queryIndex >= 0) end = Math.min(end, queryIndex)
  return value.slice(0, end)
}

function brokenImage(message) {
  return el('span', { className: 'image-broken', text: message })
}

function remoteImage(raw) {
  const wrap = el('span', { className: 'remote-image', title: raw })
  wrap.append(el('span', { className: 'remote-image-label', text: '远程图片（离线模式不加载）' }))
  const link = el('a', {
    className: 'remote-image-link',
    href: raw,
    text: truncate(raw, 56),
    title: raw,
  })
  wrap.append(link)
  return wrap
}

/** 把 Markdown 中的相对路径解析为绝对路径（无法解析时返回 null） */
export function resolveLocalPath(raw, { baseDir = null, api = window.api } = {}) {
  const cleaned = stripSuffix(decodeSafe(String(raw ?? '').trim()))
  if (!cleaned) return null
  if (isAbsolutePath(cleaned)) return cleaned
  if (!baseDir) return null
  try {
    return api.joinPath(baseDir, cleaned.replace(/^\.\//, ''))
  } catch (error) {
    console.warn('[MoDex] 解析图片路径失败', error)
    return null
  }
}

/**
 * @param {Element} container 渲染 HTML 的容器
 * @param {{ baseDir?: string|null, api?: object }} options
 */
export function processMarkdownImages(container, { baseDir = null, api = window.api } = {}) {
  if (!container) return

  for (const img of container.querySelectorAll('img')) {
    const raw = String(img.getAttribute('src') ?? '').trim()
    if (!raw) {
      img.replaceWith(brokenImage('图片缺少地址'))
      continue
    }
    if (/^data:/i.test(raw)) continue
    if (/^https?:/i.test(raw)) {
      img.replaceWith(remoteImage(raw))
      continue
    }
    if (/^(app|file):/i.test(raw)) {
      img.addEventListener('error', () => img.replaceWith(brokenImage('图片无法加载')), {
        once: true,
      })
      continue
    }
    const absolute = resolveLocalPath(raw, { baseDir, api })
    if (!absolute) {
      img.replaceWith(brokenImage('图片路径无法解析（请先保存文档）'))
      continue
    }
    try {
      img.src = api.toAssetUrl(absolute)
      img.loading = 'lazy'
      img.addEventListener('error', () => img.replaceWith(brokenImage('图片无法加载')), {
        once: true,
      })
    } catch (error) {
      console.warn('[MoDex] 转换图片地址失败', error)
      img.replaceWith(brokenImage('图片无法加载'))
    }
  }
}
