/**
 * 活动编辑器代理。
 * app 层只依赖这一组方法；根据当前视图模式把调用转发给 textarea 编辑器或实时渲染编辑器。
 * 查找栏方法由 overrides 注入（两种编辑器共用同一查找栏）。
 */

const DELEGATED_METHODS = [
  'setContent',
  'getContent',
  'focus',
  'getSelection',
  'selectRange',
  'selectAll',
  'replaceRange',
  'appendToEnd',
  'undo',
  'redo',
  'setScrollRatio',
  'getScrollRatio',
  'applyWordWrap',
  'getCursor',
  'getSelectionRect',
  'refresh',
  'requestMeasure',
  'destroy',
  // 查找栏（默认由 overrides 提供；引擎自身不实现）
  'openFind',
  'closeFind',
  'isFindOpen',
  'getFindInfo',
]

/**
 * @param {{ getActive: () => object|null, overrides?: Record<string, Function> }} options
 */
export function createEditorProxy({ getActive, overrides = {} } = {}) {
  const proxy = {}
  for (const name of new Set([...DELEGATED_METHODS, ...Object.keys(overrides)])) {
    proxy[name] = (...args) => {
      const override = overrides[name]
      if (typeof override === 'function') return override(...args)
      const active = typeof getActive === 'function' ? getActive() : null
      const target = active && active[name]
      if (typeof target !== 'function') return undefined
      return target.apply(active, args)
    }
  }
  return proxy
}
