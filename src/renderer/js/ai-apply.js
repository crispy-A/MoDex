/**
 * MoDex · AI 写回辅助（纯函数）
 *
 * 审阅态（ai-agent.js）与历史弹窗共用的纯计算：
 * - applyHunks：把选中的 hunk 应用到原文（从后往前，避免行号漂移）
 * - looksTruncated：检测模型偷懒省略内容的迹象
 *
 * 不接触 DOM、IPC 与 API Key；行级 diff 本身在 diff.js。
 */

/** 把 hunk 应用到原文副本：按 oldStart/oldEnd 替换为 hunk 的新文本（用户编辑后的） */
export function applyHunks(original, hunks) {
  const lines = original.split('\n')
  // 从后往前应用，避免前面的替换改变后面的行号
  const sorted = [...hunks].sort((a, b) => b.oldStart - a.oldStart)
  for (const hunk of sorted) {
    const replacement = hunk.newText.length ? hunk.newText.split('\n') : []
    lines.splice(hunk.oldStart, hunk.oldEnd - hunk.oldStart, ...replacement)
  }
  return lines.join('\n')
}

/** 模型偷懒的迹象：新文远短于原文且出现省略模式 */
export function looksTruncated(original, modified) {
  if (modified.length >= original.length * 0.5) return false
  return /(\.\.\.|…{2,}|（其余|其余不变|以下省略)/.test(modified)
}
