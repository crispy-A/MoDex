'use strict'

/**
 * 端到端验收脚本（仅 --e2e 模式加载，不参与正常启动）。
 * 在真实窗口中依次验证：初始化、文件树、打开文档、Markdown 预览、视图/主题切换、
 * 全局快捷键、查找栏、编辑保存、文件夹/文件新建、重命名、删除到回收站。
 * 结果写入 --e2e 指定的 JSON，截图写入 --screenshots 目录。
 */
const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const http = require('node:http')
const { Menu } = require('electron')
const pkg = require('../../package.json')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function runE2E({ win, cli, paths }) {
  const screenshotsDir = cli.screenshots ? path.resolve(cli.screenshots) : path.join(paths.artifacts, 'e2e')
  const reportPath = cli.e2e
  await fsp.mkdir(screenshotsDir, { recursive: true })

  const report = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    ok: false,
    rootDir: cli.root || null,
    openFile: cli.open || null,
    screenshots: [],
    assertions: [],
    steps: [],
    errors: [],
    disk: {},
  }

  const assert = (name, pass, detail) => {
    report.assertions.push({ name, pass: Boolean(pass), detail: detail === undefined ? null : detail })
    return Boolean(pass)
  }
  const step = (name, detail) => report.steps.push({ name, detail: detail === undefined ? null : detail })
  const fail = (name, error) => report.errors.push({ name, error: String((error && error.message) || error) })

  /** 给可能永久挂起的 Electron/CDP 调用加超时，避免整个验收被一个步骤拖死 */
  const withTimeout = (promise, ms, message) => {
    let timer = null
    return Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer)
    })
  }

  const run = async (label, script) => {
    try {
      const value = await withTimeout(
        win.webContents.executeJavaScript(`(async () => { ${script} })()`, true),
        30000,
        `步骤 ${label} 超时（30s）`
      )
      return value
    } catch (err) {
      fail(label, err)
      return undefined
    }
  }

  /** 轮询页面条件，直到返回真值或超时 */
  const waitUntil = async (label, script, timeoutMs = 8000, interval = 150) => {
    const startedAt = Date.now()
    let last = null
    while (Date.now() - startedAt < timeoutMs) {
      last = await run(label, script)
      if (last) return last
      await delay(interval)
    }
    return last
  }

  /**
   * 截图：优先走 CDP Page.captureScreenshot（与合成器同源，能包含固定定位浮层，
   * 如右键菜单），失败时回退 electron capturePage。
   */
  const capturePng = async () => {
    try {
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
      const { data } = await withTimeout(
        win.webContents.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
        }),
        8000,
        'CDP 截图超时（8s）'
      )
      if (data) return Buffer.from(data, 'base64')
    } catch (err) {
      report.errors.push({ name: 'cdp-screenshot', error: String((err && err.message) || err) })
    }
    try {
      return (
        await withTimeout(win.webContents.capturePage(), 8000, 'capturePage 超时（8s）')
      ).toPNG()
    } catch (err) {
      fail('capture-page', err)
      return null
    }
  }

  const shot = async (name, settle = 260) => {
    if (settle > 0) await delay(settle)
    try {
      let buffer = await capturePng()
      // 首帧可能在窗口尚未完成绘制时返回空图，延时重试一次
      if (!buffer || buffer.length < 1000) {
        await delay(700)
        buffer = await capturePng()
      }
      const file = path.join(screenshotsDir, `${name}.png`)
      await fsp.writeFile(file, buffer)
      report.screenshots.push(file)
      return file
    } catch (err) {
      fail(`screenshot:${name}`, err)
      return null
    }
  }

  const count = (script) => run(`count:${script.slice(0, 24)}`, `return ${script}`)

  /** 打开应用菜单（带重试：窗口失焦/截图时序可能让菜单自动关闭） */
  const openAppMenu = async (name) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await run(
        `open-app-menu-${name}-${attempt}`,
        `document.querySelector('[data-app-menu="${name}"]').click();
         await new Promise((resolve) => setTimeout(resolve, 280));
         const menu = document.getElementById('app-menu');
         return { visible: !!menu && !menu.hasAttribute('hidden') }`
      )
      if (state && state.visible) return true
      await run(
        'close-menus-retry',
        `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 160));
         return true`
      )
      await delay(180)
    }
    return false
  }

  /** 在已打开的「视图」菜单中展开「预览样式」二级面板（带重试） */
  const openPreviewStyleSubmenu = async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await run(
        `open-preview-style-submenu-${attempt}`,
        `const trigger = document.querySelector('#app-menu li[data-menu-key="preview-style"]');
         if (!trigger) return { visible: false, reason: 'no-trigger' };
         trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
         (trigger.querySelector('button') || trigger).click();
         await new Promise((resolve) => setTimeout(resolve, 260));
         const submenu = document.getElementById('app-submenu');
         return { visible: !!submenu && !submenu.hasAttribute('hidden') }`
      )
      if (state && state.visible) return true
      await delay(150)
    }
    return false
  }

  try {
    // 0. 等待渲染层初始化
    const ready = await run(
      'wait-ready',
      `await Promise.race([window.__qm && window.__qm.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('渲染层 15s 内未就绪')), 15000))]); return true`
    )
    assert('渲染层初始化完成（window.__qm.ready）', ready === true)
    step('等待渲染层就绪', { ready })

    // 默认窗口尺寸：Codex 式 16:10（1280×800）；窗口尺寸持久化恢复在别处验证
    const defaultBounds = win.getBounds()
    assert(
      '默认窗口尺寸 1280×800（16:10）',
      defaultBounds.width === 1280 && defaultBounds.height === 800,
      defaultBounds
    )

    // 注入全局错误收集器
    await run(
      'inject-error-collector',
      `window.__e2eErrors = [];
       window.addEventListener('error', (event) => { window.__e2eErrors.push('error: ' + (event.message || event.type)) });
       window.addEventListener('unhandledrejection', (event) => { window.__e2eErrors.push('rejection: ' + String((event.reason && event.reason.message) || event.reason)) });
       return true`
    )

    // 1. 基础外壳
    const shell = await run(
      'shell-check',
      `const ids = ['app','toolbar','sidebar','tree','editor','preview','statusbar','welcome','findbar','toasts'];
       return ids.filter((id) => !document.getElementById(id))`
    )
    assert('页面基础结构完整（10 个核心节点）', Array.isArray(shell) && shell.length === 0, shell)

    const versionText = await run(
      'status-version',
      `const el = document.getElementById('status-version');
       return el && !el.hasAttribute('hidden') ? el.textContent.trim() : null`
    )
    assert(
      '状态栏显示应用版本号',
      versionText === `v${pkg.version}`,
      { expected: `v${pkg.version}`, actual: versionText }
    )

    // 1.1 工具栏精简：只保留 5 个入口，5 个操作按钮已删除
    const toolbarCheck = await run(
      'toolbar-check',
      `const toolbar = document.getElementById('toolbar');
       const actions = [...toolbar.querySelectorAll('[data-action]')].map((node) => node.dataset.action).sort();
       const removed = ['new-doc', 'open-file', 'open-folder', 'save', 'save-as'].filter(
         (action) => toolbar.querySelector('[data-action="' + action + '"]')
       );
       return { actions, removed, height: Math.round(toolbar.getBoundingClientRect().height) }`
    )
    const expectedToolbarActions = ['open-settings', 'theme-toggle', 'toggle-sidebar', 'view-edit', 'view-preview', 'view-split']
    assert(
      '工具栏包含 6 个必要入口（含设置）',
      toolbarCheck && JSON.stringify(toolbarCheck.actions) === JSON.stringify(expectedToolbarActions),
      toolbarCheck && toolbarCheck.actions
    )
    assert('工具栏 5 个操作按钮已删除', toolbarCheck && toolbarCheck.removed.length === 0, toolbarCheck && toolbarCheck.removed)
    assert('工具栏高度 40px', toolbarCheck && toolbarCheck.height === 40, toolbarCheck && toolbarCheck.height)

    // 1.2 单条导航栏：原生菜单栏隐藏，应用菜单仍注册（保留原生快捷键/role）
    assert('原生菜单栏已隐藏（单条导航栏）', win.isMenuBarVisible() === false, win.isMenuBarVisible())
    assert('应用菜单仍注册（保留原生快捷键）', Menu.getApplicationMenu() != null, Boolean(Menu.getApplicationMenu()))
    const appMenuButtons = await run(
      'app-menu-buttons',
      `return [...document.querySelectorAll('#toolbar [data-app-menu]')].map((node) => node.dataset.appMenu)`
    )
    assert(
      '工具栏包含 4 个应用菜单入口',
      JSON.stringify(appMenuButtons) === JSON.stringify(['file', 'edit', 'view', 'help']),
      appMenuButtons
    )

    // 关闭启动时自动打开的文档，回到欢迎页（同时验证 Ctrl+W）
    const closed = await run(
      'close-initial-doc',
      `const editor = document.getElementById('editor');
       editor.focus();
       editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }));
       await new Promise((resolve) => setTimeout(resolve, 350));
       const welcome = document.getElementById('welcome');
       return { visible: getComputedStyle(welcome).display !== 'none', state: window.__qm.getState() }`
    )
    assert('Ctrl+W 关闭文档并回到欢迎页', closed && closed.visible === true && closed.state.filePath === null, closed)
    await shot('01-welcome', 500)

    // 2. 打开文件夹（多根工作区的第一个根）
    const rootDir = cli.root
    if (rootDir) {
      await run('open-root', `await window.__qm.openRoot(${JSON.stringify(rootDir)}); return true`)
      await delay(400)
      const state = await run('state-after-root', 'return window.__qm.getState()')
      assert(
        '打开文件夹后根目录正确',
        state && Array.isArray(state.rootFolders) && state.rootFolders.includes(rootDir),
        state && state.rootFolders
      )
      const rootRows = await run(
        'root-rows',
        `return [...document.querySelectorAll('#tree li.tree-item[data-root="true"] .tree-label')].map((node) => node.textContent)`
      )
      assert('侧栏渲染文件夹根行', Array.isArray(rootRows) && rootRows.length === 1, rootRows)
      const treeRows = await count(`document.querySelectorAll('#tree li.tree-item').length`)
      assert('文件树渲染出节点', typeof treeRows === 'number' && treeRows > 0, treeRows)
      assert('文件树文件数量计入状态', state && state.treeFileCount > 0, state && state.treeFileCount)
      const welcomeRecent = await run('welcome-recent', `return document.querySelectorAll('#welcome [data-recent-path]').length`)
      assert('欢迎页展示最近打开记录', typeof welcomeRecent === 'number' && welcomeRecent >= 1, welcomeRecent)
      await shot('02-tree')

      // 2.1 文件树展开目录并通过点击打开嵌套文件
      const expandTest = await run(
        'tree-expand',
        `const items = [...document.querySelectorAll('#tree li.tree-item[data-type="dir"]')];
         const dirItem = items.find((li) => (li.querySelector('.tree-label') || {}).textContent === '子目录');
         if (!dirItem) return { found: false };
         (dirItem.querySelector('.tree-row') || dirItem).click();
         const findNested = () =>
           [...document.querySelectorAll('#tree li.tree-item[data-type="file"]')].find(
             (li) => (li.querySelector('.tree-label') || {}).textContent === '笔记.md'
           );
         let nested = null;
         const expandStarted = Date.now();
         while (Date.now() - expandStarted < 6000) {
           await new Promise((resolve) => setTimeout(resolve, 150));
           nested = findNested();
           if (nested) break;
         }
         if (nested) (nested.querySelector('.tree-row') || nested).click();
         let openedPath = window.__qm.getState().filePath;
         const openStarted = Date.now();
         while (Date.now() - openStarted < 8000 && !/笔记\.md$/.test(String(openedPath || ''))) {
           await new Promise((resolve) => setTimeout(resolve, 150));
           openedPath = window.__qm.getState().filePath;
         }
         const expanded = [...document.querySelectorAll('#tree li.tree-item[data-type="dir"]')].find(
           (li) => (li.querySelector('.tree-label') || {}).textContent === '子目录'
         );
         return {
           found: true,
           expanded: expanded ? expanded.dataset.expanded === 'true' : false,
           nestedVisible: Boolean(nested),
           openedPath,
         }`
      )
      assert('文件树展开子目录', expandTest && expandTest.expanded === true, expandTest)
      assert('展开后显示嵌套文件', expandTest && expandTest.nestedVisible === true, expandTest)
      assert('点击文件树打开嵌套 Markdown', expandTest && /笔记\.md$/.test(expandTest.openedPath || ''), expandTest && expandTest.openedPath)
    } else {
      fail('open-root', new Error('缺少 --root 参数，无法验证文件树'))
    }

    // 3. 打开示例 Markdown 文档
    const sampleFile = cli.open
    if (sampleFile) {
      await run('open-file', `await window.__qm.openPath(${JSON.stringify(sampleFile)}); return true`)
      await delay(700)
      const state = await run('state-after-open', 'return window.__qm.getState()')
      assert('打开文档后文件名正确', state && state.fileName === path.basename(sampleFile), state && state.fileName)
      assert('文档内容已载入', state && typeof state.content === 'string' && state.content.includes('MoDex'), state && state.content.length)
      assert('默认分栏视图', state && state.viewMode === 'split', state && state.viewMode)
      assert('字数统计大于 0', state && state.wordCount > 0, state && state.wordCount)
      const docHead = await run(
        'doc-head',
        `return {
          title: (document.getElementById('doc-title') || {}).textContent || '',
          dir: (document.getElementById('doc-dir') || {}).textContent || '',
        }`
      )
      assert('标题栏显示文件名', docHead && docHead.title.includes('示例.md'), docHead)
      assert('标题栏显示所在目录', docHead && docHead.dir.includes('workspace'), docHead)

      const preview = await run(
        'preview-render',
        `return {
          h1: document.querySelectorAll('#preview h1').length,
          h2WithId: document.querySelectorAll('#preview h2[id]').length,
          table: document.querySelectorAll('#preview table').length,
          code: document.querySelectorAll('#preview pre code').length,
          checkbox: document.querySelectorAll('#preview input[type="checkbox"]').length,
          blockquote: document.querySelectorAll('#preview blockquote').length,
          externalLink: document.querySelectorAll('#preview a[href="https://example.com"]').length,
          image: document.querySelectorAll('#preview img').length,
          statusWords: (document.getElementById('status-words') || {}).textContent || '',
        }`
      )
      assert('预览渲染标题', preview && preview.h1 >= 1, preview && preview.h1)
      assert('预览标题生成锚点 id', preview && preview.h2WithId >= 1, preview && preview.h2WithId)
      assert('预览渲染表格', preview && preview.table >= 1, preview && preview.table)
      assert('预览渲染代码块', preview && preview.code >= 1, preview && preview.code)
      assert('预览渲染任务列表', preview && preview.checkbox >= 2, preview && preview.checkbox)
      assert('预览渲染引用块', preview && preview.blockquote >= 1, preview && preview.blockquote)
      assert('预览渲染外部链接', preview && preview.externalLink >= 1, preview && preview.externalLink)
      assert('状态栏显示字数', preview && /\d/.test(preview.statusWords), preview && preview.statusWords)

      // 本地图片通过 app://file 协议加载
      const imageLoaded = await run(
        'image-load',
        `const img = document.querySelector('#preview img');
         if (!img) return { found: false };
         const wait = new Promise((resolve) => {
           if (img.complete) return resolve(img.naturalWidth);
           img.addEventListener('load', () => resolve(img.naturalWidth), { once: true });
           img.addEventListener('error', () => resolve(0), { once: true });
           setTimeout(() => resolve(img.naturalWidth || 0), 3000);
         });
         const width = await wait;
         return { found: true, width, src: img.getAttribute('src') }`
      )
      assert('预览本地图片通过 app:// 协议加载成功', imageLoaded && imageLoaded.found && imageLoaded.width > 0, imageLoaded)

      await shot('03-split-light')

      // 3.1 单条导航栏：自绘应用菜单（文件/编辑/视图/帮助）
      const fileMenuOpened = await openAppMenu('file')
      const fileMenu = await run(
        'app-menu-file-read',
        `const menu = document.getElementById('app-menu');
         const text = menu ? menu.textContent : '';
         return {
           visible: !!menu && !menu.hasAttribute('hidden'),
           rows: menu ? menu.querySelectorAll('li').length : 0,
           hasNew: text.includes('新建文档'),
           hasSave: text.includes('保存'),
           hasSaveAs: text.includes('另存为'),
           hasQuit: text.includes('退出'),
           hasHints: text.includes('Ctrl+N') && text.includes('Ctrl+S'),
         }`
      )
      assert('文件菜单可打开', fileMenuOpened === true && fileMenu && fileMenu.visible === true, fileMenu)
      assert(
        '文件菜单包含完整操作项',
        fileMenu && fileMenu.hasNew && fileMenu.hasSave && fileMenu.hasSaveAs && fileMenu.hasQuit,
        fileMenu
      )
      assert('菜单项显示快捷键提示', fileMenu && fileMenu.hasHints === true, fileMenu)
      await shot('17-app-menu', 0)
      await run(
        'app-menu-esc',
        `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 200));
         return true`
      )
      const menuClosed = await run('app-menu-closed', `return document.getElementById('app-menu').hasAttribute('hidden')`)
      assert('Esc 关闭应用菜单', menuClosed === true, menuClosed)

      // 视图菜单 → 编辑模式（验证下拉动作分发）
      const viewMenuOpened = await openAppMenu('view')
      const viewMenu = await run(
        'app-menu-view',
        `const menu = document.getElementById('app-menu');
         if (!menu || menu.hasAttribute('hidden')) return { opened: false };
         const rows = [...menu.querySelectorAll('li')];
         const target = rows.find((li) => (li.textContent || '').includes('编辑模式'));
         if (!target) return { opened: true, found: false };
         (target.querySelector('button') || target).click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         return { opened: true, found: true, view: document.getElementById('app').dataset.view }`
      )
      assert(
        '视图菜单可切换到编辑模式',
        viewMenuOpened === true && viewMenu && viewMenu.opened && viewMenu.found && viewMenu.view === 'edit',
        viewMenu
      )
      await run('restore-split-view', `await window.__qm.setViewMode('split'); return true`)
      await delay(280)
      await shot('18-single-navbar')

      // 帮助菜单项存在（不点击，避免原生对话框阻塞）
      const helpMenuOpened = await openAppMenu('help')
      const helpMenu = await run(
        'app-menu-help-read',
        `const menu = document.getElementById('app-menu');
         const text = menu ? menu.textContent : '';
         const result = {
           visible: !!menu && !menu.hasAttribute('hidden'),
           shortcuts: text.includes('键盘快捷键'),
           about: text.includes('关于 MoDex'),
           hasSettings: text.includes('设置…'),
         };
         document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 180));
         return result`
      )
      assert(
        '帮助菜单包含设置、快捷键与关于',
        helpMenuOpened === true &&
          helpMenu &&
          helpMenu.visible &&
          helpMenu.hasSettings &&
          helpMenu.shortcuts &&
          helpMenu.about,
        helpMenu
      )

      // 3.2 预览样式：7 套可选 + 持久化 + 深浅色生效
      const styleDefault = await run(
        'preview-style-default',
        `return {
          attr: document.getElementById('app').dataset.previewStyle || null,
          state: window.__qm.getState().previewStyle,
        }`
      )
      assert(
        '默认预览样式为 Codex 极简',
        styleDefault && styleDefault.attr === 'codex' && styleDefault.state === 'codex',
        styleDefault
      )

      const styleMenuOpened = await openAppMenu('view')
      const styleSubmenuOpened = await openPreviewStyleSubmenu()
      const styleMenu = await run(
        'preview-style-menu-read',
        `const submenu = document.getElementById('app-submenu');
         const options = submenu ? [...submenu.querySelectorAll('li[data-style-id]')] : [];
         return {
           found: options.length > 0,
           visible: !!submenu && !submenu.hasAttribute('hidden'),
           ids: options.map((li) => li.dataset.styleId),
           checked: options.filter((li) => li.dataset.checked === 'true').map((li) => li.dataset.styleId),
         }`
      )
      assert(
        '视图菜单包含「预览样式」二级菜单',
        styleMenuOpened === true && styleSubmenuOpened === true && styleMenu && styleMenu.found && styleMenu.visible,
        styleMenu
      )
      const expectedStyleIds = ['codex', 'github', 'vue', 'notion', 'feishu', 'tailwind', 'serif']
      assert(
        '预览样式包含 7 个选项',
        styleMenu && JSON.stringify(styleMenu.ids) === JSON.stringify(expectedStyleIds),
        styleMenu && styleMenu.ids
      )
      assert(
        '当前样式有选中标记',
        styleMenu && styleMenu.checked.length === 1 && styleMenu.checked[0] === 'codex',
        styleMenu && styleMenu.checked
      )
      // 菜单 + 二级面板视觉截图（先清空可能残留的 toast）
      await run('clean-toasts-for-menu-shot', `document.getElementById('toasts').replaceChildren(); return true`)
      await delay(150)
      await shot('21-preview-style-menu', 0)
      await run(
        'close-preview-style-menu',
        `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 200));
         return true`
      )
      // 点击外部：一级菜单与二级面板必须同时关闭
      const reopenedForOutside = await openAppMenu('view')
      const submenuForOutside = await openPreviewStyleSubmenu()
      const outsideClose = await run(
        'preview-style-outside-close',
        `const editor = document.getElementById('editor');
         editor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
         editor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
         editor.click();
         await new Promise((resolve) => setTimeout(resolve, 260));
         return {
           menuHidden: document.getElementById('app-menu').hidden,
           submenuHidden: document.getElementById('app-submenu').hidden,
         }`
      )
      assert(
        '点击外部同时关闭预览样式二级面板与菜单',
        reopenedForOutside === true && submenuForOutside === true && outsideClose && outsideClose.menuHidden === true && outsideClose.submenuHidden === true,
        outsideClose
      )

      const styleOrder = ['github', 'vue', 'notion', 'feishu', 'tailwind', 'serif', 'codex']
      const styleResults = []
      for (const styleId of styleOrder) {
        const menuOpened = await openAppMenu('view')
        const submenuOpened = await openPreviewStyleSubmenu()
        const styleResult = await run(
          `preview-style-${styleId}`,
          `const option = document.querySelector('#app-submenu li[data-style-id="${styleId}"]');
           if (!option) return { applied: false, reason: 'no-option' };
           (option.querySelector('button') || option).click();
           await new Promise((resolve) => setTimeout(resolve, 420));
           const app = document.getElementById('app');
           const settings = await window.api.saveSettings({});
           return {
             applied: app.dataset.previewStyle === '${styleId}',
             attr: app.dataset.previewStyle,
             state: window.__qm.getState().previewStyle,
             saved: settings && settings.previewStyle,
             menusClosed:
               document.getElementById('app-menu').hasAttribute('hidden') &&
               document.getElementById('app-submenu').hasAttribute('hidden'),
           }`
        )
        styleResults.push({ styleId, result: styleResult })
        assert(
          `切换到「${styleId}」预览样式`,
          menuOpened === true && submenuOpened === true && styleResult && styleResult.applied === true,
          styleResult
        )
        assert(
          `「${styleId}」状态与持久化一致`,
          styleResult && styleResult.state === styleId && styleResult.saved === styleId,
          styleResult
        )
      }
      assert(
        '切换样式后两级菜单自动关闭',
        styleResults.every((item) => item.result && item.result.menusClosed === true),
        styleResults.map((item) => item.result && item.result.menusClosed)
      )

      // 样式签名检查：确认各套 CSS 真实生效（不是只改了属性）
      const styleSignature = async (styleId) => {
        await run(`signature-set-${styleId}`, `await window.__qm.setPreviewStyle('${styleId}'); return true`)
        await delay(150)
        return run(
          `signature-read-${styleId}`,
          `const h1 = document.querySelector('#preview h1');
           const pre = document.querySelector('#preview pre');
           const link = document.querySelector('#preview a');
           const h1Style = h1 ? getComputedStyle(h1) : null;
           const preStyle = pre ? getComputedStyle(pre) : null;
           const linkStyle = link ? getComputedStyle(link) : null;
           return {
             h1Border: h1Style ? h1Style.borderBottomWidth : null,
             h1Weight: h1Style ? h1Style.fontWeight : null,
             h1Font: h1Style ? h1Style.fontFamily : null,
             preBg: preStyle ? preStyle.backgroundColor : null,
             linkColor: linkStyle ? linkStyle.color : null,
           }`
        )
      }
      const githubSig = await styleSignature('github')
      assert(
        'GitHub 风：标题下划线 + 蓝色链接',
        githubSig && githubSig.h1Border !== '0px' && githubSig.linkColor === 'rgb(9, 105, 218)',
        githubSig
      )
      const vueSig = await styleSignature('vue')
      assert('Vue 风：深色代码块', vueSig && vueSig.preBg === 'rgb(40, 44, 52)', vueSig)
      const tailwindSig = await styleSignature('tailwind')
      assert('Tailwind 风：更重的标题字重', tailwindSig && Number(tailwindSig.h1Weight) >= 700, tailwindSig)
      const serifSig = await styleSignature('serif')
      assert('衬线风：衬线标题字体', serifSig && /Georgia|Songti|Noto Serif/i.test(serifSig.h1Font || ''), serifSig)
      await run('signature-reset-codex', `await window.__qm.setPreviewStyle('codex'); return true`)
      await delay(200)
      const codexSig = await run(
        'signature-codex',
        `const h1 = document.querySelector('#preview h1');
         return { h1Border: h1 ? getComputedStyle(h1).borderBottomWidth : null }`
      )
      assert('切回 Codex 后恢复默认标题样式', codexSig && codexSig.h1Border === '0px', codexSig)

      // 样式截图：浅色 GitHub 风、深色 Vue 风（截图前清空 toast，避免遮挡/串味）
      await run(
        'style-shot-github',
        `await window.__qm.setPreviewStyle('github');
         await window.__qm.setViewMode('preview');
         await new Promise((resolve) => setTimeout(resolve, 500));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(350)
      await shot('19-preview-style-github')
      await run(
        'style-shot-dark',
        `await window.__qm.setTheme('dark');
         await window.__qm.setPreviewStyle('vue');
         await new Promise((resolve) => setTimeout(resolve, 500));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(350)
      const darkAttr = await run(
        'style-shot-dark-check',
        `return {
          theme: document.getElementById('app').dataset.theme,
          style: document.getElementById('app').dataset.previewStyle,
        }`
      )
      assert('深色主题下可应用 Vue 预览样式', darkAttr && darkAttr.theme === 'dark' && darkAttr.style === 'vue', darkAttr)
      await shot('20-preview-style-dark')
      await run(
        'style-shot-reset',
        `await window.__qm.setTheme('light');
         await window.__qm.setPreviewStyle('codex');
         await window.__qm.setViewMode('split');
         return true`
      )
      await delay(350)

      // 4. 视图切换
      await run('view-preview', `await window.__qm.setViewMode('preview'); return true`)
      await delay(200)
      const previewMode = await run(
        'view-preview-check',
        `return {
          mode: document.getElementById('app').dataset.view,
          editorDisplay: getComputedStyle(document.getElementById('editor-pane')).display,
          previewDisplay: getComputedStyle(document.getElementById('preview-pane')).display,
        }`
      )
      assert('切换到预览模式', previewMode && previewMode.mode === 'preview', previewMode)
      assert('预览模式隐藏编辑器', previewMode && previewMode.editorDisplay === 'none', previewMode && previewMode.editorDisplay)
      assert('预览模式显示预览区', previewMode && previewMode.previewDisplay !== 'none', previewMode && previewMode.previewDisplay)
      await shot('04-preview-light')

      await run('view-edit', `await window.__qm.setViewMode('edit'); return true`)
      await delay(200)
      const editMode = await run(
        'view-edit-check',
        `return {
          mode: document.getElementById('app').dataset.view,
          editorDisplay: getComputedStyle(document.getElementById('editor-pane')).display,
          previewDisplay: getComputedStyle(document.getElementById('preview-pane')).display,
        }`
      )
      assert('切换到编辑模式', editMode && editMode.mode === 'edit', editMode)
      assert('编辑模式隐藏预览区', editMode && editMode.previewDisplay === 'none', editMode && editMode.previewDisplay)
      assert('编辑模式显示编辑器', editMode && editMode.editorDisplay !== 'none', editMode && editMode.editorDisplay)
      await shot('05-edit-light')

      // 5. 深色主题 + 全局快捷键
      await run('theme-dark', `await window.__qm.setTheme('dark'); await window.__qm.setViewMode('split'); return true`)
      await delay(300)
      const darkMode = await run(
        'theme-dark-check',
        `const app = document.getElementById('app');
         return { theme: app.dataset.theme, bg: getComputedStyle(document.getElementById('sidebar')).backgroundColor }`
      )
      assert('切换到深色主题', darkMode && darkMode.theme === 'dark', darkMode)
      await shot('06-split-dark')

      const keyTest = await run(
        'keyboard-shortcuts',
        `const editor = document.getElementById('editor');
         const fire = (init) => { editor.focus(); (document.activeElement || editor).dispatchEvent(new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, init))) };
         const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
         const view = () => document.getElementById('app').dataset.view;
         const theme = () => document.getElementById('app').dataset.theme;
         const results = {};
         fire({ key: '3', code: 'Digit3', ctrlKey: true }); await wait(180); results.afterCtrl3 = view();
         fire({ key: '1', code: 'Digit1', ctrlKey: true }); await wait(180); results.afterCtrl1 = view();
         fire({ key: '2', code: 'Digit2', ctrlKey: true }); await wait(180); results.afterCtrl2 = view();
         // 侧栏显示 / 隐藏
         fire({ key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true }); await wait(220);
         results.sidebarHidden = getComputedStyle(document.getElementById('sidebar')).display === 'none' || document.getElementById('app').dataset.sidebar === 'hidden';
         fire({ key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true }); await wait(220);
         results.sidebarRestored = getComputedStyle(document.getElementById('sidebar')).display !== 'none';
         // 主题切换
         const themeBefore = theme();
         fire({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }); await wait(300);
         results.themeToggled = theme() !== themeBefore;
         results.themeAfterToggle = theme();
         // 字号缩放与重置
         const sizeBefore = parseFloat(getComputedStyle(editor).fontSize);
         fire({ key: '=', code: 'Equal', ctrlKey: true }); await wait(260);
         results.zoomIn = parseFloat(getComputedStyle(editor).fontSize) > sizeBefore;
         fire({ key: '0', code: 'Digit0', ctrlKey: true }); await wait(260);
         results.zoomReset = Math.abs(parseFloat(getComputedStyle(editor).fontSize) - sizeBefore) < 0.6;
         return results`
      )
      assert('Ctrl+3 切换到预览模式', keyTest && keyTest.afterCtrl3 === 'preview', keyTest && keyTest.afterCtrl3)
      assert('Ctrl+1 切换到编辑模式', keyTest && keyTest.afterCtrl1 === 'edit', keyTest && keyTest.afterCtrl1)
      assert('Ctrl+2 切换到分栏模式', keyTest && keyTest.afterCtrl2 === 'split', keyTest && keyTest.afterCtrl2)
      assert('Ctrl+Shift+E 隐藏侧栏', keyTest && keyTest.sidebarHidden === true, keyTest && keyTest.sidebarHidden)
      assert('Ctrl+Shift+E 恢复侧栏', keyTest && keyTest.sidebarRestored === true, keyTest && keyTest.sidebarRestored)
      assert('Ctrl+Shift+T 切换主题', keyTest && keyTest.themeToggled === true, keyTest && keyTest.themeAfterToggle)
      assert('Ctrl+= 放大字号', keyTest && keyTest.zoomIn === true, keyTest && keyTest.zoomIn)
      assert('Ctrl+0 重置字号', keyTest && keyTest.zoomReset === true, keyTest && keyTest.zoomReset)

      await run('theme-light', `await window.__qm.setTheme('light'); return true`)

      // 6. 查找栏
      const findTest = await run(
        'find-bar',
        `const editor = document.getElementById('editor');
         const fire = (init) => { editor.focus(); (document.activeElement || editor).dispatchEvent(new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, init))) };
         fire({ key: 'f', code: 'KeyF', ctrlKey: true });
         await new Promise((resolve) => setTimeout(resolve, 250));
         const bar = document.getElementById('findbar');
         const visible = !bar.hasAttribute('hidden');
         const input = document.getElementById('find-input');
         input.value = 'Markdown';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         const countText = (document.getElementById('find-count') || {}).textContent || '';
         input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 200));
         const hiddenAfterEsc = bar.hasAttribute('hidden');
         return { visible, countText, hiddenAfterEsc }`
      )
      assert('Ctrl+F 打开查找栏', findTest && findTest.visible === true, findTest)
      assert('查找栏显示匹配计数', findTest && /\d/.test(findTest.countText) && findTest.countText.includes('/'), findTest && findTest.countText)
      assert('Esc 关闭查找栏', findTest && findTest.hiddenAfterEsc === true, findTest && findTest.hiddenAfterEsc)

      // 6.1 查找栏浮层视觉截图
      const findShot = await run(
        'find-open-for-shot',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 240));
         const input = document.getElementById('find-input');
         input.value = 'Markdown';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 340));
         return !document.getElementById('findbar').hasAttribute('hidden')`
      )
      assert('查找栏可再次打开（截图）', findShot === true, findShot)
      await shot('12-findbar')
      await run(
        'close-find-for-shot',
        `const input = document.getElementById('find-input');
         input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 200));
         return true`
      )

      // 7. 编辑并保存到磁盘
      const marker = `E2E_MARKER_${Date.now()}`
      const dirty = await run(
        'edit-content',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.value = editor.value + ${JSON.stringify('\n\n## e2e 追加段落\n\n' + marker + '\n')};
         editor.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((r) => setTimeout(r, 350));
         return window.__qm.getState().dirty`
      )
      assert('编辑后标记为未保存', dirty === true, dirty)
      await shot('13-dirty')

      // 保存改用快捷键 Ctrl+S（工具栏保存按钮已删除，验证快捷键通路）
      const savedByKey = await run(
        'save-via-ctrl-s',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 1000));
         return { dirty: window.__qm.getState().dirty }`
      )
      assert('Ctrl+S 快捷键保存成功', savedByKey && savedByKey.dirty === false, savedByKey)
      await delay(200)
      const saveState = await run('save-check', 'return window.__qm.getState()')
      assert('保存后未保存标记清除', saveState && saveState.dirty === false, saveState && saveState.dirty)
      try {
        const diskContent = await fsp.readFile(sampleFile, 'utf8')
        const saved = diskContent.includes(marker)
        report.disk.savedMarker = saved
        assert('保存内容已写入磁盘', saved, { length: diskContent.length })
      } catch (err) {
        fail('read-saved-file', err)
        assert('保存内容已写入磁盘', false, String(err.message))
      }
      await shot('07-after-save')

      // 7a. 空闲自动保存：最后一次修改 10 秒后静默写盘；中途再输入则重新计时；期间不弹任何对话框
      const idleMarker = `IDLE_AUTOSAVE_${Date.now().toString(36)}`
      const idleAutosave = await run(
        'idle-autosave',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.setSelectionRange(editor.value.length, editor.value.length);
         document.execCommand('insertText', false, ${JSON.stringify(`\n\n${idleMarker}\n`)});
         const t0 = Date.now();
         const state = () => window.__qm.getState();
         const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
         const early = state();
         await sleep(6000);
         // 第 6 秒再输入一次：计时应从这一刻重新开始
         document.execCommand('insertText', false, ${JSON.stringify(`${idleMarker}_b\n`)});
         await sleep(5000);
         const beforeDue = state(); // 距最后一次输入约 5 秒：不应已保存
         await sleep(6500);
         const afterDue = state(); // 距最后一次输入约 11.5 秒：应已自动保存
         return {
           earlyDirty: early.dirty,
           beforeDueDirty: beforeDue.dirty,
           afterDueDirty: afterDue.dirty,
           statusText: document.getElementById('status-save').textContent,
           elapsed: Date.now() - t0,
         }`
      )
      let idleDisk = null
      try {
        const text = await fsp.readFile(sampleFile, 'utf8')
        idleDisk = { hasMarker: text.includes(idleMarker) && text.includes(`${idleMarker}_b`) }
      } catch (err) {
        fail('read-idle-autosave', err)
      }
      assert(
        '空闲自动保存：修改后 5 秒内不保存，10 秒后自动写盘且未保存标记清除',
        idleAutosave &&
          idleAutosave.earlyDirty === true &&
          idleAutosave.beforeDueDirty === true &&
          idleAutosave.afterDueDirty === false &&
          idleAutosave.statusText === '已保存' &&
          idleDisk && idleDisk.hasMarker === true,
        { flow: idleAutosave, disk: idleDisk }
      )

      // 7.0 外部变更：干净文档自动重载；脏文档显示提示条并可重新加载
      const externalReloadMarker = `EXTERNAL_RELOAD_${Date.now()}`
      await fsp.appendFile(sampleFile, `\n\n${externalReloadMarker}\n`, 'utf8')
      const autoReloaded = await waitUntil(
        'external-change-auto-reload',
        `const content = document.getElementById('editor').value;
         return content.includes(${JSON.stringify(externalReloadMarker)})
           ? { dirty: window.__qm.getState().dirty }
           : null`
      )
      assert(
        '外部修改后干净文档自动重载',
        autoReloaded && autoReloaded.dirty === false,
        autoReloaded
      )

      const localDirtyMarker = `LOCAL_DIRTY_${Date.now()}`
      const externalDirtyMarker = `EXTERNAL_DIRTY_${Date.now()}`
      await run(
        'dirty-local-edit',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.value = editor.value + ${JSON.stringify(`\n\n${localDirtyMarker}\n`)};
         editor.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 320));
         return window.__qm.getState().dirty`
      )
      await fsp.appendFile(sampleFile, `\n\n${externalDirtyMarker}\n`, 'utf8')
      const changeBar = await waitUntil(
        'external-change-bar',
        `const bar = document.getElementById('file-change-bar');
         if (bar.hasAttribute('hidden')) return null;
         return { text: document.getElementById('file-change-text').textContent }`
      )
      assert('脏文档外部修改显示提示条', changeBar && /修改/.test(changeBar.text), changeBar)

      await run(
        'external-change-reload-click',
        `const button = document.querySelector('#file-change-bar [data-file-change="reload"]');
         button.click();
         await new Promise((resolve) => setTimeout(resolve, 500));
         return true`
      )
      const reloadedFromBar = await waitUntil(
        'external-change-reload-done',
        `const bar = document.getElementById('file-change-bar');
         const content = document.getElementById('editor').value;
         return bar.hasAttribute('hidden') && content.includes(${JSON.stringify(externalDirtyMarker)})
           ? { dirty: window.__qm.getState().dirty }
           : null`
      )
      assert(
        '提示条重新加载后丢弃本地修改并载入磁盘版本',
        reloadedFromBar && reloadedFromBar.dirty === false,
        reloadedFromBar
      )

      // 7.1 自动保存：切换文件时落盘
      const switchMarker = `AUTO_SAVE_SWITCH_${Date.now()}`
      const otherFile = path.join(path.dirname(sampleFile), '欢迎.md')
      const switchResult = await run(
        'autosave-on-switch',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.value = editor.value + ${JSON.stringify(`\n\n${switchMarker}\n`)};
         editor.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 420));
         const dirtyBefore = window.__qm.getState().dirty;
         await window.__qm.openPath(${JSON.stringify(otherFile)});
         await new Promise((resolve) => setTimeout(resolve, 900));
         const state = window.__qm.getState();
         return { dirtyBefore, filePath: state.filePath, dirty: state.dirty }`
      )
      assert('切换文件前文档为未保存', switchResult && switchResult.dirtyBefore === true, switchResult)
      assert(
        '切换文件后打开目标文件',
        switchResult && /欢迎\.md$/.test(switchResult.filePath || '') && switchResult.dirty === false,
        switchResult
      )
      try {
        const sampleDisk = await fsp.readFile(sampleFile, 'utf8')
        const savedOnSwitch = sampleDisk.includes(switchMarker)
        report.disk.autosaveOnSwitch = savedOnSwitch
        assert('切换文件时自动保存原文档', savedOnSwitch, { length: sampleDisk.length })
      } catch (err) {
        fail('read-autosave-switch', err)
        assert('切换文件时自动保存原文档', false, String(err.message))
      }

      // 7.2 自动保存：关闭文档（Ctrl+W）时落盘
      const closeMarker = `AUTO_SAVE_CLOSE_${Date.now()}`
      const closeResult = await run(
        'autosave-on-close-doc',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.value = editor.value + ${JSON.stringify(`\n\n${closeMarker}\n`)};
         editor.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 420));
         editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 1000));
         const state = window.__qm.getState();
         return {
           filePath: state.filePath,
           dirty: state.dirty,
           welcomeVisible: getComputedStyle(document.getElementById('welcome')).display !== 'none',
         }`
      )
      assert(
        'Ctrl+W 关闭文档后回到欢迎页',
        closeResult && closeResult.filePath === null && closeResult.welcomeVisible === true,
        closeResult
      )
      try {
        const otherDisk = await fsp.readFile(otherFile, 'utf8')
        const savedOnCloseDoc = otherDisk.includes(closeMarker)
        report.disk.autosaveOnCloseDoc = savedOnCloseDoc
        assert('关闭文档时自动保存', savedOnCloseDoc, { length: otherDisk.length })
      } catch (err) {
        fail('read-autosave-close-doc', err)
        assert('关闭文档时自动保存', false, String(err.message))
      }

      // 重新打开示例文档，继续后续步骤
      await run('reopen-sample-after-autosave', `await window.__qm.openPath(${JSON.stringify(sampleFile)}); return true`)
      await delay(600)

      // 7b. 粘贴图片：拦截 paste → 落盘到 assets/ → 在光标处插入相对引用；纯文本粘贴不受影响
      const pasteImageFlow = await run(
        'paste-image',
        `const editor = document.getElementById('editor');
         editor.focus();
         const before = editor.value;
         const pos = before.indexOf('## 列表');
         editor.setSelectionRange(pos, pos);
         // 合成一张 1x1 PNG 的 File 与 ClipboardEvent（Chromium 支持 clipboardData 入参）
         const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
         const file = new File([bytes], 'clip.png', { type: 'image/png' });
         const dt = new DataTransfer();
         dt.items.add(file);
         const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
         const dispatched = editor.dispatchEvent(event);
         await new Promise((resolve) => setTimeout(resolve, 900));
         const after = editor.value;
         // 纯文本粘贴：不应被拦截（合成事件不触发原生插入，只验证没被 preventDefault）
         const textDt = new DataTransfer();
         textDt.setData('text/plain', 'PLAIN');
         const textEvent = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: textDt });
         const textDispatched = editor.dispatchEvent(textEvent);
         return {
           defaultPrevented: event.defaultPrevented,
           dispatched, // preventDefault 后 dispatchEvent 返回 false
           inserted: /!\\[clip\\]\\(assets\\/paste-\\d{8}-\\d{6}-[0-9a-f]{6}\\.png\\)/.test(after),
           // 前一行以换行结尾 => 不补前导换行，引用正好落在 pos；后文以 ## 开头 => 补一个尾随换行
           atCursor: after.indexOf('![clip](assets/paste-') === pos && after.slice(pos).match(/^!\\[clip\\]\\(assets\\/paste-[^)]+\\)\\n## 列表/) !== null,
           prefixKept: after.startsWith(before.slice(0, pos)),
           suffixKept: after.endsWith(before.slice(pos)),
           textNotPrevented: textDispatched === true && !textEvent.defaultPrevented,
           dirty: document.getElementById('app').dataset.dirty,
         }`
      )
      let pasteDisk = null
      try {
        const assetsDir = path.join(path.dirname(sampleFile), 'assets')
        const assets = await fsp.readdir(assetsDir)
        const pasted = assets.find((name) => /^paste-\d{8}-\d{6}-[0-9a-f]{6}\.png$/.test(name))
        pasteDisk = {
          pasted: Boolean(pasted),
          size: pasted ? (await fsp.stat(path.join(assetsDir, pasted))).size : 0,
          diagramKept: assets.includes('diagram.svg'),
        }
      } catch (err) {
        fail('read-pasted-image', err)
      }
      assert(
        '粘贴图片被拦截并在光标处插入 assets/ 相对引用（前后文不变，文档标记未保存）',
        pasteImageFlow &&
          pasteImageFlow.defaultPrevented === true &&
          pasteImageFlow.dispatched === false &&
          pasteImageFlow.inserted === true &&
          pasteImageFlow.atCursor === true &&
          pasteImageFlow.prefixKept === true &&
          pasteImageFlow.suffixKept === true &&
          pasteImageFlow.dirty === 'true',
        pasteImageFlow
      )
      assert(
        '粘贴的图片已落盘到 assets/（不覆盖已有 diagram.svg），纯文本粘贴不被拦截',
        pasteDisk && pasteDisk.pasted === true && pasteDisk.size === 70 && pasteDisk.diagramKept === true &&
          pasteImageFlow.textNotPrevented === true,
        { disk: pasteDisk, text: pasteImageFlow && { notPrevented: pasteImageFlow.textNotPrevented } }
      )
      // 预览能解析相对路径并通过 app://file 加载
      const pastePreview = await run(
        'paste-image-preview',
        `await window.__qm.setViewMode('split');
         await new Promise((resolve) => setTimeout(resolve, 400));
         const img = [...document.querySelectorAll('#preview-pane img')].find((node) => /paste-\\d{8}-\\d{6}/.test(node.getAttribute('src') || ''));
         if (!img) return { found: false };
         const loaded = img.complete && img.naturalWidth > 0 ? true : await new Promise((resolve) => { img.onload = () => resolve(true); img.onerror = () => resolve(false); setTimeout(() => resolve(false), 3000); });
         return { found: true, src: img.getAttribute('src'), loaded, width: img.naturalWidth };`
      )
      assert('预览通过 app://file 加载粘贴的图片', pastePreview && pastePreview.found === true && pastePreview.loaded === true && pastePreview.width === 1, pastePreview)
      // 撤销插入的引用（图片文件保留在磁盘，不影响后续步骤），文档回到干净状态
      const pasteCleanup = await run(
        'paste-image-cleanup',
        `const editor = document.getElementById('editor');
         editor.focus();
         document.execCommand('undo');
         await new Promise((resolve) => setTimeout(resolve, 250));
         return {
           restored: !editor.value.includes('![clip](assets/paste-'),
           clean: document.getElementById('app').dataset.dirty === 'false',
         }`
      )
      assert('Ctrl+Z 撤销图片引用后文档回到干净状态', pasteCleanup && pasteCleanup.restored === true && pasteCleanup.clean === true, pasteCleanup)

      // 8. 右键菜单
      const contextTest = await run(
        'context-menu',
        `const item = document.querySelector('#tree li.tree-item[data-type="file"]');
         const row = item && item.querySelector('.tree-row');
         if (!row) return { opened: false, reason: 'no-file-row' };
         const rect = row.getBoundingClientRect();
         row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 10 }));
         await new Promise((r) => setTimeout(r, 250));
         const menu = document.getElementById('context-menu');
         return { opened: !!menu && !menu.hasAttribute('hidden'), items: menu ? menu.querySelectorAll('li[data-menu-action]').length : 0 }`
      )
      assert('文件树右键菜单可打开', contextTest && contextTest.opened === true, contextTest)
      assert('右键菜单包含操作项', contextTest && contextTest.items >= 3, contextTest && contextTest.items)
      await shot('08-context-menu', 0)
      const menuDiag = await run(
        'menu-diag',
        `const menu = document.getElementById('context-menu');
         const rect = menu.getBoundingClientRect();
         const style = getComputedStyle(menu);
         const cx = Math.min(Math.max(rect.left + rect.width / 2, 1), window.innerWidth - 1);
         const cy = Math.min(Math.max(rect.top + rect.height / 2, 1), window.innerHeight - 1);
         const top = document.elementFromPoint(cx, cy);
         return {
           rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
           display: style.display,
           visibility: style.visibility,
           opacity: style.opacity,
           zIndex: style.zIndex,
           position: style.position,
           hiddenAttr: menu.hasAttribute('hidden'),
           children: menu.children.length,
           topElement: top ? (top.id || top.className || top.tagName) : null,
         }`
      )
      step('右键菜单 DOM 诊断', menuDiag)
      let menuStillOpen = await run(
        'context-menu-after-shot',
        `const menu = document.getElementById('context-menu');
         return { open: !!menu && !menu.hasAttribute('hidden') }`
      )
      if (!menuStillOpen || menuStillOpen.open !== true) {
        // 偶发：窗口失焦/截图时序导致菜单被关闭；重新打开并重试一次截图
        await run(
          'reopen-context-menu',
          `const item = document.querySelector('#tree li.tree-item[data-type="file"]');
           const row = item && item.querySelector('.tree-row');
           if (!row) return false;
           const rect = row.getBoundingClientRect();
           row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 10 }));
           await new Promise((resolve) => setTimeout(resolve, 280));
           return true`
        )
        await shot('08-context-menu', 0)
        menuStillOpen = await run(
          'context-menu-after-retry',
          `const menu = document.getElementById('context-menu');
           return { open: !!menu && !menu.hasAttribute('hidden') }`
        )
      }
      assert('右键菜单截图时仍打开', menuStillOpen && menuStillOpen.open === true, menuStillOpen)
      await run('close-context', `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 150)); return true`)

      // 8.1 根行右键菜单 →「新建文件」行内创建（替代已删除的侧栏新建按钮）
      // 先让此前自动保存产生的 fs.watch 刷新落地，避免与行内输入状态竞争
      await delay(900)
      const uiCreate = await run(
        'ui-create-file',
        `const rootItem = document.querySelector('#tree li.tree-item[data-root="true"]');
         const rootRow = rootItem && rootItem.querySelector('.tree-row');
         if (!rootRow) return { found: false, reason: 'no-root-row' };
         const rect = rootRow.getBoundingClientRect();
         rootRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 60, clientY: rect.top + 12 }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         const menu = document.getElementById('context-menu');
         const menuActions = menu ? [...menu.querySelectorAll('li[data-menu-action]')].map((li) => li.dataset.menuAction) : [];
         const newFileButton = menu ? menu.querySelector('li[data-menu-action="tree:new-file"] button') : null;
         if (!newFileButton) return { found: false, menuActions, reason: 'no-menu-item' };
         newFileButton.click();
         // 轮询等待行内输入框（后台刷新可能稍晚），最多 3s
         let input = null;
         for (let i = 0; i < 20 && !input; i += 1) {
           await new Promise((resolve) => setTimeout(resolve, 150));
           input = document.querySelector('#tree .tree-input');
         }
         if (!input) return { found: false, menuActions, reason: 'no-inline-input' };
         input.value = 'e2e-ui-新建.md';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 1100));
         const state = window.__qm.getState();
         const labels = [...document.querySelectorAll('#tree li.tree-item[data-type="file"] .tree-label')].map(
           (node) => node.textContent
         );
         return { found: true, created: labels.includes('e2e-ui-新建.md'), openedPath: state.filePath, labels, menuActions }`
      )
      assert(
        '根行右键菜单包含新建文件 / 移除文件夹',
        uiCreate && Array.isArray(uiCreate.menuActions) && uiCreate.menuActions.includes('tree:new-file') && uiCreate.menuActions.includes('tree:remove-root'),
        uiCreate && uiCreate.menuActions
      )
      assert('根行菜单 UI 新建 Markdown 文件（行内输入）', uiCreate && uiCreate.created === true, uiCreate)
      assert('UI 新建后自动打开新文件', uiCreate && /e2e-ui-新建\.md$/.test(uiCreate.openedPath || ''), uiCreate && uiCreate.openedPath)
      const uiCreatedPath = path.join(rootDir, 'e2e-ui-新建.md')
      assert('UI 新建文件落地磁盘', fs.existsSync(uiCreatedPath), uiCreatedPath)
      await run('cleanup-ui-file', `return await window.api.remove(${JSON.stringify(uiCreatedPath)})`)
    } else {
      fail('open-file', new Error('缺少 --open 参数，无法验证文档打开'))
    }

    // 9. 文件/文件夹创建、重命名、删除
    if (rootDir) {
      const folderCreated = await run('create-folder', `return await window.api.createFolder(${JSON.stringify(rootDir)}, 'e2e-目录')`)
      assert('新建文件夹成功', folderCreated && folderCreated.ok === true, folderCreated)
      const fileCreated = await run('create-file', `return await window.api.createFile(${JSON.stringify(rootDir)}, 'e2e-新建.md', '# e2e 新建文件\\n')`)
      assert('新建 Markdown 文件成功', fileCreated && fileCreated.ok === true, fileCreated)
      assert('新建文件落地磁盘', fileCreated && fileCreated.ok && fs.existsSync(fileCreated.path), fileCreated && fileCreated.path)

      // 通过侧栏「刷新」按钮刷新文件树（保留展开状态）
      const refreshed = await run(
        'refresh-tree-button',
        `document.querySelector('[data-action="refresh-tree"]').click();
         await new Promise((resolve) => setTimeout(resolve, 700));
         const labels = [...document.querySelectorAll('#tree li.tree-item .tree-label')].map(
           (node) => node.textContent
         );
         return { labels }`
      )
      const labels = (refreshed && refreshed.labels) || []
      assert('刷新按钮后文件树出现新建文件夹', labels.includes('e2e-目录'), labels)
      assert('刷新按钮后文件树出现新建文件', labels.includes('e2e-新建.md'), labels)

      const renamed = await run('rename-file', `return await window.api.rename(${JSON.stringify(fileCreated && fileCreated.path)}, 'e2e-重命名.md')`)
      assert('重命名文件成功', renamed && renamed.ok === true, renamed)
      const renamedInfo = await run('renamed-info', `return await window.api.pathInfo(${JSON.stringify(renamed && renamed.path)})`)
      assert('重命名后新路径存在', renamedInfo && renamedInfo.ok && renamedInfo.exists === true, renamedInfo)

      const deletedFile = await run('delete-file', `return await window.api.remove(${JSON.stringify(renamed && renamed.path)})`)
      assert('删除 Markdown 文件成功（回收站）', deletedFile && deletedFile.ok === true, deletedFile)
      const deletedInfo = await run('deleted-info', `return await window.api.pathInfo(${JSON.stringify(renamed && renamed.path)})`)
      assert('删除后文件已不存在', deletedInfo && deletedInfo.ok && deletedInfo.exists === false, deletedInfo)

      const deleteFolder = await run('delete-folder', `return await window.api.remove(${JSON.stringify(folderCreated && folderCreated.path)})`)
      assert('删除空文件夹成功', deleteFolder && deleteFolder.ok === true, deleteFolder)
      report.disk.trashed = Boolean(deletedFile && deletedFile.trashed)

      const refreshedAfterDelete = await run(
        'refresh-tree-after-delete',
        `document.querySelector('[data-action="refresh-tree"]').click();
         await new Promise((resolve) => setTimeout(resolve, 700));
         const labels = [...document.querySelectorAll('#tree li.tree-item .tree-label')].map(
           (node) => node.textContent
         );
         return { labels }`
      )
      const labelsAfter = (refreshedAfterDelete && refreshedAfterDelete.labels) || []
      assert('删除后文件树不再显示已删节点', !labelsAfter.includes('e2e-重命名.md') && !labelsAfter.includes('e2e-目录'), labelsAfter)
      await shot('09-tree-after-ops')

      // 重新打开示例文档，供最终截图
      if (sampleFile) {
        await run('reopen-sample', `await window.__qm.openPath(${JSON.stringify(sampleFile)}); return true`)
        await delay(500)
      }
    }

    // 9.5 多文件夹工作区（多根：Codex 项目列表式）
    if (rootDir) {
      const secondRoot = path.join(path.dirname(rootDir), '第二工作区')
      const secondRootName = path.basename(secondRoot)
      if (!fs.existsSync(secondRoot)) {
        fail('second-root', new Error(`缺少第二工作区：${secondRoot}`))
      } else {
        await run('add-second-root', `await window.__qm.openRoot(${JSON.stringify(secondRoot)}); return true`)
        await delay(900)
        const multi = await run(
          'multi-root-state',
          `return {
            state: window.__qm.getState(),
            rootCount: document.querySelectorAll('#tree li.tree-item[data-root="true"]').length,
            rootLabels: [...document.querySelectorAll('#tree li.tree-item[data-root="true"] .tree-label')].map((node) => node.textContent),
          }`
        )
        assert(
          '支持同时打开多个文件夹',
          multi && multi.state.rootFolders.length === 2 && multi.rootCount === 2,
          multi && { roots: multi.state.rootFolders, rootCount: multi.rootCount }
        )
        assert('侧栏显示两个文件夹根', multi && multi.rootLabels.includes(secondRootName), multi && multi.rootLabels)
        await shot('14-multi-root')

        // 根行右键菜单（Codex 风格更多操作）
        const rootMenu = await run(
          'root-context-menu',
          `const items = [...document.querySelectorAll('#tree li.tree-item[data-root="true"]')];
           const target = items.find((li) => (li.querySelector('.tree-label') || {}).textContent === ${JSON.stringify(secondRootName)});
           if (!target) return { opened: false, actions: [] };
           const row = target.querySelector('.tree-row');
           const rect = row.getBoundingClientRect();
           row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 10 }));
           await new Promise((resolve) => setTimeout(resolve, 260));
           const menu = document.getElementById('context-menu');
           return {
             opened: !!menu && !menu.hasAttribute('hidden'),
             actions: menu ? [...menu.querySelectorAll('li[data-menu-action]')].map((li) => li.dataset.menuAction) : [],
           }`
        )
        assert('根行右键菜单可打开', rootMenu && rootMenu.opened === true, rootMenu)
        assert(
          '根菜单包含新建与从列表移除',
          rootMenu && rootMenu.actions.includes('tree:new-file') && rootMenu.actions.includes('tree:remove-root'),
          rootMenu && rootMenu.actions
        )
        await shot('15-root-menu', 0)
        await run(
          'close-root-menu',
          `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
           await new Promise((resolve) => setTimeout(resolve, 150));
           return true`
        )

        // 点击第二个根中的文件打开
        const secondOpen = await run(
          'open-second-root-file',
          `const rows = [...document.querySelectorAll('#tree li.tree-item[data-type="file"]')];
           const target = rows.find((li) => (li.querySelector('.tree-label') || {}).textContent === '第二笔记.md');
           if (!target) return { found: false };
           target.querySelector('.tree-row').click();
           await new Promise((resolve) => setTimeout(resolve, 800));
           return {
             found: true,
             filePath: window.__qm.getState().filePath,
             activeFolder: window.__qm.getState().activeFolder,
           }`
        )
        assert('可打开第二个文件夹中的文件', secondOpen && /第二笔记\.md$/.test(secondOpen.filePath || ''), secondOpen)
        assert(
          '打开后激活对应文件夹根',
          secondOpen && secondOpen.activeFolder === secondRoot,
          secondOpen && secondOpen.activeFolder
        )

        // 第二个根的外部变更由 fs.watch 自动刷新（不点刷新按钮）
        const secondCreate = await run(
          'create-in-second-root',
          `return await window.api.createFile(${JSON.stringify(secondRoot)}, 'e2e-第二根-新建.md', '# 第二根\\n')`
        )
        assert('第二根新建文件成功', secondCreate && secondCreate.ok === true, secondCreate)
        await delay(1800)
        const watcherCheck = await run(
          'watcher-second-root',
          `return [...document.querySelectorAll('#tree li.tree-item .tree-label')]
             .map((node) => node.textContent)
             .includes('e2e-第二根-新建.md')`
        )
        assert('第二文件夹变更自动刷新文件树', watcherCheck === true, watcherCheck)

        // 移除根（不删除磁盘目录）
        const removeSecondRoot = await run(
          'remove-second-root',
          `await window.__qm.removeRoot(${JSON.stringify(secondRoot)});
           await new Promise((resolve) => setTimeout(resolve, 700));
           return {
             roots: window.__qm.getState().rootFolders,
             activeFolder: window.__qm.getState().activeFolder,
             rootCount: document.querySelectorAll('#tree li.tree-item[data-root="true"]').length,
           }`
        )
        assert(
          '可移除文件夹根且侧栏同步',
          removeSecondRoot && removeSecondRoot.roots.length === 1 && removeSecondRoot.rootCount === 1,
          removeSecondRoot
        )
        assert('移除根不删除磁盘目录', fs.existsSync(secondRoot), secondRoot)
        await shot('16-single-root-again')
        await run('cleanup-second-file', `return await window.api.remove(${JSON.stringify(secondCreate && secondCreate.path)})`)
        if (sampleFile) {
          await run('reopen-sample-2', `await window.__qm.openPath(${JSON.stringify(sampleFile)}); return true`)
          await delay(500)
        }
      }
    }

    // 9.6 AI 对话面板（mock Responses 服务，不依赖真实 Key）
    if (cli.aiBaseUrl) {
      const waitFor = async (label, script, timeoutMs = 15000, interval = 200) => {
        const startedAt = Date.now()
        let last = null
        while (Date.now() - startedAt < timeoutMs) {
          last = await run(`wait:${label}`, script)
          if (last) return last
          await delay(interval)
        }
        return last
      }
      const readMockLastRequest = () =>
        new Promise((resolve) => {
          try {
            const request = http.get(`${cli.aiBaseUrl}/__last-request`, (response) => {
              let data = ''
              response.on('data', (chunk) => {
                data += chunk
              })
              response.on('end', () => {
                try {
                  resolve(JSON.parse(data))
                } catch {
                  resolve(null)
                }
              })
            })
            request.on('error', () => resolve(null))
            request.setTimeout(3000, () => {
              request.destroy()
              resolve(null)
            })
          } catch {
            resolve(null)
          }
        })

      const aiBootstrap = await run(
        'ai-bootstrap',
        `return await window.api.ai.bootstrap()`
      )
      assert(
        'AI bootstrap：DeepSeek + 2 个模型 + 未配置 Key',
        aiBootstrap &&
          aiBootstrap.ok === true &&
          aiBootstrap.provider.id === 'deepseek' &&
          aiBootstrap.models.length === 2 &&
          aiBootstrap.hasKey === false,
        aiBootstrap
      )

      const aiOpen = await run(
        'ai-open',
        `document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const panel = document.getElementById('ai-panel');
         return {
           visible: !!panel && !panel.hidden,
           mode: panel && panel.dataset.mode,
           appMode: document.getElementById('app').dataset.aiPanel,
         }`
      )
      assert(
        'AI 面板可打开（默认 right dock）',
        aiOpen && aiOpen.visible === true && aiOpen.mode === 'open',
        aiOpen
      )

      const aiClose = await run(
        'ai-close',
        `document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const panel = document.getElementById('ai-panel');
         return { hidden: !!panel && panel.hidden }`
      )
      assert('再次点击 AI 按钮关闭面板', aiClose && aiClose.hidden === true, aiClose)

      const aiSettingsOpen = await run(
        'ai-settings-open',
        `document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('ai-settings-open').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const root = document.getElementById('settings');
         const page = document.querySelector('#settings .settings-page[data-settings-page="ai"]');
         return {
           open: !!root && !root.hidden,
           pageActive: !!page && !page.hidden,
           title: (document.getElementById('settings-title') || {}).textContent,
           legacyModal: !!document.getElementById('ai-settings'),
         }`
      )
      assert(
        'AI 面板齿轮打开设置页 AI 分区（旧设置弹窗已退役）',
        aiSettingsOpen &&
          aiSettingsOpen.open === true &&
          aiSettingsOpen.pageActive === true &&
          aiSettingsOpen.title === 'AI 助手' &&
          aiSettingsOpen.legacyModal === false,
        aiSettingsOpen
      )

      const aiKeySaved = await run(
        'ai-key-save',
        `document.getElementById('settings-key-edit').click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         const input = document.getElementById('settings-key-input');
         input.value = 'sk-test-1234567890';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('settings-key-save').click();
         const startedAt = Date.now();
         let state = null;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 250));
           const bootstrap = await window.api.ai.bootstrap();
           const chip = document.getElementById('settings-key-status');
           const status = document.getElementById('settings-key-status-text');
           state = {
             hasKey: bootstrap && bootstrap.hasKey,
             maskedKey: bootstrap && bootstrap.maskedKey,
             chip: chip ? chip.textContent : '',
             statusText: status ? status.textContent : '',
           };
           if (state.hasKey && (/成功|ms|毫秒/.test(state.statusText) || state.chip === '已配置')) break;
         }
         return state`
      )
      assert(
        '设置页保存 API Key 并验证连接成功（masked）',
        aiKeySaved && aiKeySaved.hasKey === true && /7890$/.test(aiKeySaved.maskedKey || ''),
        aiKeySaved
      )
      await run(
        'ai-settings-close',
        `const close = document.getElementById('settings-close');
         if (!document.getElementById('settings').hidden && close) close.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         return true`
      )

      const sendAndWait = async (label, text, timeoutMs = 15000) => {
        await run(
          `ai-send-${label}`,
          `const composer = document.getElementById('ai-composer');
           composer.value = ${JSON.stringify(text)};
           composer.dispatchEvent(new Event('input', { bubbles: true }));
           document.getElementById('ai-send').click();
           return true`
        )
        return waitFor(
          `ai-done-${label}`,
          `const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
           const last = articles[articles.length - 1];
           if (!last) return null;
           const status = last.dataset.status;
           if (status === 'streaming') return null;
           return {
             status,
             text: (last.querySelector('.ai-msg-body') || {}).textContent || '',
             usage: (last.querySelector('.ai-msg-usage') || {}).textContent || '',
             errorText: last.textContent || '',
           }`,
          timeoutMs
        )
      }

      const basicReply = await sendAndWait('basic', '你好')
      assert(
        '发送消息并收到 mock 流式回答',
        basicReply && basicReply.status === 'done' && basicReply.text.includes('写作建议'),
        basicReply && { status: basicReply.status, text: basicReply.text.slice(0, 120) }
      )
      assert('回答展示 token 用量', basicReply && /\d+/.test(basicReply.usage), basicReply && basicReply.usage)

      const modelSwitch = await run(
        'ai-model-switch',
        `document.getElementById('ai-model-button').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         const option = document.querySelector('#ai-model-menu li[data-model-id="deepseek-v4-pro"]');
         if (option) (option.querySelector('button') || option).click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         return {
           label: document.getElementById('ai-model-button').textContent,
           selected: document.getElementById('app').dataset.aiModel || null,
         }`
      )
      assert(
        '模型菜单可切换到 deepseek-v4-pro',
        modelSwitch && /V4 Pro/i.test(modelSwitch.label || ''),
        modelSwitch
      )

      const v4Reply = await sendAndWait('v4', '测试模型')
      const lastRequestAfterV4 = await readMockLastRequest()
      assert(
        'v4-pro 请求生效并回显模型',
        v4Reply && v4Reply.status === 'done' && /deepseek-v4-pro/i.test(v4Reply.text),
        v4Reply && { status: v4Reply.status, text: v4Reply.text.slice(0, 160) }
      )
      assert(
        'mock 服务收到 deepseek-v4-pro 请求',
        lastRequestAfterV4 && lastRequestAfterV4.model === 'deepseek-v4-pro',
        lastRequestAfterV4 && { model: lastRequestAfterV4.model }
      )

      await run(
        'ai-quick-summary',
        `const quick = document.querySelector('[data-quick-prompt="summary"]');
         if (quick) quick.click();
         return true`
      )
      const summaryDone = await waitFor(
        'ai-done-summary',
        `const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
         const last = articles[articles.length - 1];
         if (!last || last.dataset.status === 'streaming') return null;
         return { status: last.dataset.status, text: last.textContent || '' }`
      )
      const lastRequestAfterSummary = await readMockLastRequest()
      assert(
        '快捷提问「总结当前文档」自动附带文档上下文',
        summaryDone &&
          summaryDone.status === 'done' &&
          summaryDone.text.includes('已参考当前文档') &&
          lastRequestAfterSummary &&
          lastRequestAfterSummary.hasContext === true,
        {
          status: summaryDone && summaryDone.status,
          includesMarker: Boolean(summaryDone && summaryDone.text.includes('已参考当前文档')),
          hasContext: Boolean(lastRequestAfterSummary && lastRequestAfterSummary.hasContext),
        }
      )

      const stopFlow = await run(
        'ai-stop-flow',
        `const composer = document.getElementById('ai-composer');
         composer.value = '慢速测试';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         const startedAt = Date.now();
         let stopVisible = false;
         while (Date.now() - startedAt < 5000) {
           await new Promise((resolve) => setTimeout(resolve, 150));
           const stop = document.getElementById('ai-stop');
           if (stop && !stop.hidden) {
             stopVisible = true;
             stop.click();
             break;
           }
         }
         await new Promise((resolve) => setTimeout(resolve, 500));
         const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
         const last = articles[articles.length - 1];
         return {
           stopVisible,
           status: last && last.dataset.status,
           sendEnabled: !document.getElementById('ai-send').disabled,
         }`
      )
      assert(
        '生成中可以停止，消息标记 cancelled 且输入恢复',
        stopFlow && stopFlow.stopVisible === true && /cancelled|stopped/i.test(stopFlow.status || ''),
        stopFlow
      )

      const errorFlow = await run(
        'ai-error-flow',
        `const composer = document.getElementById('ai-composer');
         composer.value = '触发限流';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         const startedAt = Date.now();
         let last = null;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 250));
           const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
           last = articles[articles.length - 1];
           if (last && last.dataset.status !== 'streaming') break;
         }
         return {
           status: last && last.dataset.status,
           text: last ? last.textContent : '',
           retry: Boolean(
             last &&
               [...last.querySelectorAll('button')].some((button) => (button.textContent || '').includes('重试'))
           ),
         }`
      )
      assert(
        '429 错误展示可重试的错误卡片',
        errorFlow &&
          errorFlow.status === 'error' &&
          errorFlow.text.includes('请求过于频繁') &&
          errorFlow.retry === true,
        errorFlow && { status: errorFlow.status, text: errorFlow.text.slice(0, 160), retry: errorFlow.retry }
      )

      const historyFlow = await run(
        'ai-history',
        `document.getElementById('ai-new-chat').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         document.getElementById('ai-history').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const popover = document.getElementById('ai-history-popover');
         const items = popover ? [...popover.querySelectorAll('li[data-session-id]')] : [];
         const item = items[0];
         const label = item ? item.textContent : '';
         if (item) (item.querySelector('button:not([data-session-delete])') || item).click();
         await new Promise((resolve) => setTimeout(resolve, 500));
         return {
           visible: !!popover && !popover.hidden,
           count: items.length,
           label,
           messages: document.querySelectorAll('#ai-messages article.ai-msg').length,
         }`
      )
      assert(
        '历史会话列表可用并能恢复会话',
        historyFlow && historyFlow.count >= 1 && historyFlow.messages >= 2,
        historyFlow && { count: historyFlow.count, messages: historyFlow.messages }
      )

      // 侧条（rail）不提供独立展开按钮：顶部 AI 标识 / 工具栏 AI 图标 / 侧条内动作都可展开
      const railToggleFlow = await run(
        'ai-rail-toggle',
        `const panel = document.getElementById('ai-panel');
         const collapse = document.getElementById('ai-collapse');
         if (collapse) collapse.click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const modeAfterCollapse = panel ? panel.dataset.mode : null;
         const expandButton = document.getElementById('ai-expand');
         const railMark = document.getElementById('ai-rail-mark');
         const railMarkIsButton = !!railMark && railMark.tagName === 'BUTTON';
         if (railMark) railMark.click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const modeAfterRailMark = panel ? panel.dataset.mode : null;
         if (collapse) collapse.click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         return {
           modeAfterCollapse,
           expandButtonExists: !!expandButton,
           railMarkIsButton,
           railMarkLabel: railMark ? railMark.getAttribute('aria-label') : null,
           modeAfterRailMark,
           modeAfterToggle: panel ? panel.dataset.mode : null,
         }`
      )
      assert(
        '侧条无独立展开按钮；顶部 AI 标识与工具栏 AI 图标均可展开侧边对话',
        railToggleFlow &&
          railToggleFlow.modeAfterCollapse === 'rail' &&
          railToggleFlow.expandButtonExists === false &&
          railToggleFlow.railMarkIsButton === true &&
          railToggleFlow.railMarkLabel === '展开 AI 对话' &&
          railToggleFlow.modeAfterRailMark === 'open' &&
          railToggleFlow.modeAfterToggle === 'open',
        railToggleFlow
      )

      // 侧条（rail）的历史按钮：展开面板后弹层必须保持打开
      // 回归点：document 的「点击外部关闭」曾只认 #ai-history，导致 rail 按钮点开即被关掉
      const railHistoryFlow = await run(
        'ai-rail-history',
        `document.getElementById('ai-collapse').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const panel = document.getElementById('ai-panel');
         const railBtn = document.getElementById('ai-rail-history');
         const modeBefore = panel ? panel.dataset.mode : null;
         if (railBtn) railBtn.click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const popover = document.getElementById('ai-history-popover');
         return {
           modeBefore,
           mode: panel ? panel.dataset.mode : null,
           historyVisible: !!popover && !popover.hidden,
         }`
      )
      assert(
        '侧条历史按钮展开面板后弹层仍打开',
        railHistoryFlow &&
          railHistoryFlow.modeBefore === 'rail' &&
          railHistoryFlow.mode === 'open' &&
          railHistoryFlow.historyVisible === true,
        railHistoryFlow
      )

      // 复制按钮只应触发一次
      // 回归点：按钮上直接绑了 click，同时 #ai-messages 又做了事件委托 => 复制两次、toast 两条
      const copyOnceFlow = await run(
        'ai-copy-once',
        `const toasts = document.getElementById('toasts');
         if (toasts) toasts.replaceChildren();
         const articles = [...document.querySelectorAll('#ai-messages article.ai-msg')];
         const target = articles.reverse().find((node) => node.dataset.role === 'assistant' && node.querySelector('[data-copy]'));
         const button = target ? target.querySelector('[data-copy]') : null;
         if (button) button.click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const texts = [...document.querySelectorAll('#toasts .toast')].map((node) => node.textContent || '');
         return {
           clicked: !!button,
           copyToasts: texts.filter((text) => text.indexOf('已复制') >= 0).length,
           texts,
         }`
      )
      assert(
        '复制按钮只触发一次（无双路监听）',
        copyOnceFlow && copyOnceFlow.clicked === true && copyOnceFlow.copyToasts === 1,
        copyOnceFlow && { clicked: copyOnceFlow.clicked, copyToasts: copyOnceFlow.copyToasts }
      )

      // 清除密钥的二次确认不能跨弹窗残留
      // 回归点：确认态只在 3s 定时器里复位，关掉设置再打开会残留「再次点击确认」，单击即清密钥
      const clearConfirmFlow = await run(
        'ai-clear-confirm-reset',
        `document.getElementById('ai-settings-open').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const clearBtn = document.getElementById('settings-key-clear');
         const visible = !!clearBtn && !clearBtn.hidden;
         if (clearBtn) clearBtn.click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         const armedText = clearBtn ? clearBtn.textContent.trim() : '';
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('ai-settings-open').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const reopenedText = clearBtn ? clearBtn.textContent.trim() : '';
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         return { visible, armedText, reopenedText }`
      )
      assert(
        '清除密钥的二次确认跨弹窗被复位',
        clearConfirmFlow &&
          clearConfirmFlow.visible === true &&
          clearConfirmFlow.armedText.includes('再次点击确认') &&
          clearConfirmFlow.reopenedText === '清除密钥',
        clearConfirmFlow
      )

      const aiSettingsPersisted = await run(
        'ai-settings-persisted',
        `const settings = await window.api.saveSettings({});
         return {
           model: settings.aiModel,
           panelMode: settings.aiPanelMode,
           panelWidth: settings.aiPanelWidth,
           includeContext: settings.aiIncludeContext,
         }`
      )
      assert(
        'AI 设置持久化（model/panelMode/panelWidth/includeContext）',
        aiSettingsPersisted &&
          aiSettingsPersisted.model === 'deepseek-v4-pro' &&
          aiSettingsPersisted.panelMode === 'open' &&
          Number(aiSettingsPersisted.panelWidth) >= 320,
        aiSettingsPersisted
      )

      // 9.6b AI 指令：快捷卡片由指令列表渲染（含内置 10 条），自定义指令可持久化并出现在卡片 / 右键菜单
      const commandCards = await run(
        'ai-command-cards',
        `const cards = [...document.querySelectorAll('#ai-command-list [data-ai-command]')];
         return {
           total: cards.length,
           ids: cards.map((card) => card.dataset.aiCommand),
           legacyAliases: cards.filter((card) => card.dataset.quickPrompt).map((card) => card.dataset.quickPrompt),
           disabledCount: cards.filter((card) => card.disabled).length,
         }`
      )
      assert(
        '欢迎区快捷卡片按指令列表渲染（内置 10 条，旧 data-quick-prompt 别名保留）',
        commandCards &&
          commandCards.total >= 10 &&
          commandCards.ids.includes('builtin:polish') &&
          commandCards.ids.includes('builtin:translate-en') &&
          ['summary', 'outline', 'polish'].every((alias) => commandCards.legacyAliases.includes(alias)),
        commandCards && { total: commandCards.total, aliases: commandCards.legacyAliases }
      )

      // 自定义指令：通过设置持久化（主进程清洗）→ 卡片与「/」菜单同步出现
      const customCommandSaved = await run(
        'ai-custom-command-save',
        `const persisted = await window.__qm.setAiCustomCommands([
             { id: 'e2e-formal', label: '改成正式语气', prompt: '把下面的文字改成正式、简洁的商务语气，保留原意。', scope: 'selection', apply: 'replace' },
             { id: 'builtin:polish', label: '伪装内置', prompt: 'x' },
             { id: 'bad id', label: 'bad', prompt: 'x' },
           ]);
         await new Promise((resolve) => setTimeout(resolve, 400));
         const cards = [...document.querySelectorAll('#ai-command-list [data-ai-command]')];
         return {
           persisted: persisted.map((command) => command.id),
           cardIds: cards.map((card) => card.dataset.aiCommand),
           firstCardLabel: cards[0] ? cards[0].querySelector('.ai-quick-title').textContent : '',
         }`
      )
      assert(
        '自定义指令持久化并清洗（剔除非法/伪装内置），卡片里自定义排在最前',
        customCommandSaved &&
          customCommandSaved.persisted.length === 1 &&
          customCommandSaved.persisted[0] === 'e2e-formal' &&
          customCommandSaved.cardIds[0] === 'e2e-formal' &&
          customCommandSaved.firstCardLabel === '改成正式语气',
        customCommandSaved
      )

      const slashMenu = await run(
        'ai-slash-menu',
        `const composer = document.getElementById('ai-composer');
         composer.focus();
         composer.value = '/正式';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const menu = document.getElementById('ai-command-menu');
         const rows = menu ? [...menu.querySelectorAll('li.ai-cmd-row[data-ai-command]')] : [];
         const state = {
           visible: !!menu && !menu.hidden,
           ids: rows.map((row) => row.dataset.aiCommand),
         };
         // Esc 关闭菜单并清空输入，不影响后续用例
         composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
         composer.value = '';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         return state`
      )
      assert(
        '输入框「/」按关键字过滤指令菜单（自定义命中）',
        slashMenu && slashMenu.visible === true && slashMenu.ids.length === 1 && slashMenu.ids[0] === 'e2e-formal',
        slashMenu
      )

      // 选区 + 润色指令 → 编辑区原位进入审阅态（textarea 隐藏）→ 悬浮条「保留 / 撤销 / 重新生成」
      //      → 保留：diff 的新文本替换选区（已剥围栏与客套）→ Ctrl+Z 一次回退
      const reviewSelectionFlow = await run(
        'ai-review-selection',
        `const editor = document.getElementById('editor');
         const before = editor.value;
         const needle = '苟且';
         const start = before.indexOf(needle);
         editor.focus();
         editor.setSelectionRange(start, start + needle.length);
         editor.dispatchEvent(new Event('select', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 350));
         const card = document.querySelector('#ai-command-list [data-ai-command="e2e-formal"]');
         const cardDisabled = card ? card.disabled : null;
         if (card && !card.disabled) card.click();
         // 请求发出后应立刻进入审阅态（loading）
         await new Promise((resolve) => setTimeout(resolve, 250));
         const layer = document.getElementById('ai-review-layer');
         const loadingVisible = !!layer && !layer.hidden;
         const editorHiddenWhileLoading = getComputedStyle(editor).visibility === 'hidden';
         // 等待 diff 就绪
         const startedAt = Date.now();
         let ready = false;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           if (layer && layer.querySelector('[data-review-action="keep"]')) { ready = true; break; }
           if (layer && layer.querySelector('[data-review-action="discard"]') && !layer.querySelector('[data-review-action="keep"]')) break;
         }
         const hunks = layer ? [...layer.querySelectorAll('[data-review-hunk]')] : [];
         const actions = layer ? [...layer.querySelectorAll('[data-review-action]')].map((node) => node.dataset.reviewAction) : [];
         const keepLabel = layer ? ((layer.querySelector('[data-review-action="keep"]') || {}).textContent || '') : '';
         const scopeLabel = layer ? ((layer.querySelector('.ai-review-scope') || {}).textContent || '') : '';
         const editorLocked = editor.getAttribute('data-locked') === 'true' && getComputedStyle(editor).visibility === 'hidden';
         const addLine = layer ? ((layer.querySelector('.ai-review-line.is-add .ai-review-text') || {}).textContent || '') : '';
         const removeLine = layer ? ((layer.querySelector('.ai-review-line.is-remove .ai-review-text') || {}).textContent || '') : '';
         // 面板里的回答不再有写回按钮
         const lastArticle = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')].pop();
         const panelActionButtons = lastArticle ? [...lastArticle.querySelectorAll('.ai-msg-action')].map((b) => b.textContent.trim()) : [];
         const keepBtn = layer ? layer.querySelector('[data-review-action="keep"]') : null;
         if (keepBtn && !keepBtn.disabled) keepBtn.click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const afterKeep = editor.value;
         const layerGone = !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden;
         const editorBack = getComputedStyle(editor).visibility !== 'hidden' && editor.getAttribute('data-locked') !== 'true';
         const toastUndo = Boolean(document.querySelector('#toasts .toast-action'));
         editor.focus();
         document.execCommand('undo');
         await new Promise((resolve) => setTimeout(resolve, 250));
         const afterUndo = editor.value;
         return {
           cardDisabled,
           loadingVisible,
           editorHiddenWhileLoading,
           ready,
           hunkCount: hunks.length,
           actions,
           keepLabel,
           scopeLabel,
           editorLocked,
           addLine,
           removeLine,
           panelActionButtons,
           afterKeep,
           replaced: afterKeep.slice(start, start + 20).startsWith('路面的光被拉成细线') && afterKeep.includes(before.slice(start + needle.length)),
           noWrapper: !afterKeep.includes('好的，以下是') && !afterKeep.includes('希望对你有帮助') && !afterKeep.includes('\`\`\`markdown'),
           layerGone,
           editorBack,
           toastUndo,
           undoWorked: afterUndo === before,
           dirtyAfterUndo: document.getElementById('app').dataset.dirty,
         }`
      )
      const lastCommandRequest = await readMockLastRequest()
      assert(
        '选区润色指令：发送时只附带选中内容，编辑区原位进入审阅态（textarea 隐藏并锁定），面板回答不再有写回按钮',
        reviewSelectionFlow &&
          reviewSelectionFlow.cardDisabled === false &&
          reviewSelectionFlow.loadingVisible === true &&
          reviewSelectionFlow.editorHiddenWhileLoading === true &&
          reviewSelectionFlow.ready === true &&
          reviewSelectionFlow.editorLocked === true &&
          reviewSelectionFlow.scopeLabel === '选中内容' &&
          reviewSelectionFlow.panelActionButtons.length === 1 && reviewSelectionFlow.panelActionButtons[0] === '复制' &&
          lastCommandRequest && lastCommandRequest.isCommand === true && lastCommandRequest.hasContext === true &&
          /^选中内容/.test(lastCommandRequest.contextName || '') && lastCommandRequest.contextChars === 2,
        {
          flow: reviewSelectionFlow && {
            loadingVisible: reviewSelectionFlow.loadingVisible,
            ready: reviewSelectionFlow.ready,
            editorLocked: reviewSelectionFlow.editorLocked,
            scopeLabel: reviewSelectionFlow.scopeLabel,
            panelActionButtons: reviewSelectionFlow.panelActionButtons,
          },
          request: lastCommandRequest && { isCommand: lastCommandRequest.isCommand, contextName: lastCommandRequest.contextName, contextChars: lastCommandRequest.contextChars },
        }
      )
      assert(
        '审阅层显示 diff（删除行 / 新增行）与悬浮操作条「保留 / 撤销 / 重新生成」',
        reviewSelectionFlow &&
          reviewSelectionFlow.hunkCount === 1 &&
          /苟且/.test(reviewSelectionFlow.removeLine || '') &&
          /路面的光被拉成细线/.test(reviewSelectionFlow.addLine || '') &&
          reviewSelectionFlow.actions.includes('keep') && reviewSelectionFlow.actions.includes('discard') && reviewSelectionFlow.actions.includes('redo') &&
          /保留/.test(reviewSelectionFlow.keepLabel || ''),
        reviewSelectionFlow && {
          hunkCount: reviewSelectionFlow.hunkCount,
          actions: reviewSelectionFlow.actions,
          keepLabel: reviewSelectionFlow.keepLabel,
          addLine: reviewSelectionFlow.addLine,
          removeLine: reviewSelectionFlow.removeLine,
        }
      )
      assert(
        '「保留」把修改写回选区（剥围栏与客套），退出审阅态，toast 带撤销；Ctrl+Z 一次回退',
        reviewSelectionFlow &&
          reviewSelectionFlow.replaced === true &&
          reviewSelectionFlow.noWrapper === true &&
          reviewSelectionFlow.layerGone === true &&
          reviewSelectionFlow.editorBack === true &&
          reviewSelectionFlow.toastUndo === true &&
          reviewSelectionFlow.undoWorked === true &&
          reviewSelectionFlow.dirtyAfterUndo === 'false',
        reviewSelectionFlow && {
          replaced: reviewSelectionFlow.replaced,
          noWrapper: reviewSelectionFlow.noWrapper,
          layerGone: reviewSelectionFlow.layerGone,
          editorBack: reviewSelectionFlow.editorBack,
          toastUndo: reviewSelectionFlow.toastUndo,
          undoWorked: reviewSelectionFlow.undoWorked,
          sample: String(reviewSelectionFlow.afterKeep || '').slice(0, 120),
        }
      )

      // 「撤销」：恢复原文并退出审阅态，文档不脏
      const reviewDiscardFlow = await run(
        'ai-review-discard',
        `const editor = document.getElementById('editor');
         const before = editor.value;
         const needle = '苟且';
         const start = before.indexOf(needle);
         editor.focus();
         editor.setSelectionRange(start, start + needle.length);
         editor.dispatchEvent(new Event('select', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 350));
         const card = document.querySelector('#ai-command-list [data-ai-command="e2e-formal"]');
         if (card && !card.disabled) card.click();
         const startedAt = Date.now();
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const layer = document.getElementById('ai-review-layer');
           if (layer && layer.querySelector('[data-review-action="keep"]')) break;
         }
         const layer = document.getElementById('ai-review-layer');
         const discardBtn = layer ? layer.querySelector('[data-review-action="discard"]') : null;
         if (discardBtn) discardBtn.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         return {
           discardFound: !!discardBtn,
           unchanged: editor.value === before,
           layerGone: !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden,
           clean: document.getElementById('app').dataset.dirty === 'false',
         }`
      )
      assert('「撤销」恢复原文并退出审阅态，文档保持干净', reviewDiscardFlow && reviewDiscardFlow.discardFound === true && reviewDiscardFlow.unchanged === true && reviewDiscardFlow.layerGone === true && reviewDiscardFlow.clean === true, reviewDiscardFlow)

      // Esc = 撤销
      const reviewEscFlow = await run(
        'ai-review-esc',
        `const editor = document.getElementById('editor');
         const before = editor.value;
         const needle = '苟且';
         const start = before.indexOf(needle);
         editor.focus();
         editor.setSelectionRange(start, start + needle.length);
         editor.dispatchEvent(new Event('select', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 350));
         const card = document.querySelector('#ai-command-list [data-ai-command="e2e-formal"]');
         if (card && !card.disabled) card.click();
         const startedAt = Date.now();
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const layer = document.getElementById('ai-review-layer');
           if (layer && layer.querySelector('[data-review-action="keep"]')) break;
         }
         document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         return {
           unchanged: editor.value === before,
           layerGone: !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden,
         }`
      )
      assert('Esc 撤销审阅态，文档不变', reviewEscFlow && reviewEscFlow.unchanged === true && reviewEscFlow.layerGone === true, reviewEscFlow)

      // 选中文字 → 浮动「添加到对话」→ 引用 chip → 发送（「当前文档」开关关闭）：
      // 选区必须经 chip 显式附带；chip 随消息消耗；用户消息显示「已附选中内容」角标；回答带「替换选区」
      const manualSelectionFlow = await run(
        'ai-manual-selection',
        `await window.api.saveSettings({ aiIncludeContext: false });
         await new Promise((resolve) => setTimeout(resolve, 300));
         const editor = document.getElementById('editor');
         editor.focus();
         const needle = '苟且';
         const start = editor.value.indexOf(needle);
         editor.setSelectionRange(start, start + needle.length);
         editor.dispatchEvent(new Event('select', { bubbles: true }));
         editor.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 450));
         const action = document.getElementById('ai-selection-action');
         const actionVisible = !!action && !action.hidden;
         const actionText = action ? action.textContent.trim() : '';
         const actionRect = action ? action.getBoundingClientRect() : null;
         // 点击前先把焦点移到输入框（模拟用户去面板打字）：按钮的 mousedown 不抢焦点，chip 仍能读到选区
         const composer = document.getElementById('ai-composer');
         composer.focus();
         editor.setSelectionRange(start, start + needle.length);
         await new Promise((resolve) => setTimeout(resolve, 100));
         if (action && !action.hidden) action.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const chips = document.getElementById('ai-composer-chips');
         const chip = chips ? chips.querySelector('[data-quote-chip]') : null;
         const chipShown = !!chip;
         const chipText = chip ? chip.textContent : '';
         const chipMeta = document.getElementById('ai-context-meta') ? document.getElementById('ai-context-meta').textContent : '';
         const placeholder = document.getElementById('ai-composer').placeholder;
         composer.value = '这句话什么意思';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         const startedAt = Date.now();
         let reply = null;
         let chipAfterSend = null;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
           const last = articles[articles.length - 1];
           if (last && last.dataset.status !== 'streaming') {
             reply = {
               status: last.dataset.status,
               actions: [...last.querySelectorAll('.ai-msg-action')].map((button) => button.textContent.trim()),
             };
             const chipsNow = document.getElementById('ai-composer-chips');
             chipAfterSend = chipsNow ? chipsNow.hidden && !chipsNow.querySelector('[data-quote-chip]') : null;
             break;
           }
         }
         const userArticles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="user"]')];
         const lastUser = userArticles[userArticles.length - 1];
         const tag = lastUser ? lastUser.querySelector('.ai-msg-context') : null;
         return {
           start,
           actionVisible,
           actionText,
           actionRect: actionRect ? { left: Math.round(actionRect.left), top: Math.round(actionRect.top), width: Math.round(actionRect.width) } : null,
           chipShown,
           chipText,
           chipMeta,
           placeholder,
           reply,
           chipAfterSend,
           userTag: tag ? tag.textContent : '',
           userTagKind: tag ? tag.dataset.contextKind : '',
         }`
      )
      const manualSelectionRequest = await readMockLastRequest()
      assert(
        '选中文本后出现「添加到对话」浮动按钮，点击后变为输入框上方的引用 chip',
        manualSelectionFlow &&
          manualSelectionFlow.start >= 0 &&
          manualSelectionFlow.actionVisible === true &&
          /添加到对话/.test(manualSelectionFlow.actionText || '') &&
          manualSelectionFlow.actionRect && manualSelectionFlow.actionRect.width > 60 &&
          manualSelectionFlow.chipShown === true &&
          /苟且/.test(manualSelectionFlow.chipText || '') &&
          /已引用 2 字/.test(manualSelectionFlow.chipMeta || '') &&
          /引用/.test(manualSelectionFlow.placeholder || ''),
        manualSelectionFlow && {
          actionVisible: manualSelectionFlow.actionVisible,
          actionText: manualSelectionFlow.actionText,
          actionRect: manualSelectionFlow.actionRect,
          chipShown: manualSelectionFlow.chipShown,
          chipMeta: manualSelectionFlow.chipMeta,
          placeholder: manualSelectionFlow.placeholder,
        }
      )
      assert(
        '引用 chip 随消息发送（开关关闭）：请求只带选中内容、chip 消耗、角标「已附选中内容」；普通提问不进审阅态、回答无写回按钮',
        manualSelectionFlow &&
          manualSelectionFlow.reply &&
          manualSelectionFlow.reply.status === 'done' &&
          manualSelectionFlow.reply.actions.length === 1 && manualSelectionFlow.reply.actions[0] === '复制' &&
          manualSelectionFlow.chipAfterSend === true &&
          manualSelectionFlow.userTag === '已附选中内容' &&
          manualSelectionFlow.userTagKind === 'selection' &&
          manualSelectionRequest &&
          manualSelectionRequest.hasContext === true &&
          /^选中内容/.test(manualSelectionRequest.contextName || '') &&
          manualSelectionRequest.contextChars === 2,
        {
          reply: manualSelectionFlow && manualSelectionFlow.reply,
          chipAfterSend: manualSelectionFlow && manualSelectionFlow.chipAfterSend,
          userTag: manualSelectionFlow && manualSelectionFlow.userTag,
          request: manualSelectionRequest && { hasContext: manualSelectionRequest.hasContext, contextName: manualSelectionRequest.contextName, contextChars: manualSelectionRequest.contextChars },
        }
      )

      // 没有 chip 且开关关闭时：直接提问不带任何上下文（选区不再隐式附带）
      const noChipFlow = await run(
        'ai-no-chip-plain',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.setSelectionRange(0, 0);
         const composer = document.getElementById('ai-composer');
         composer.focus();
         composer.value = '随便聊聊';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         const startedAt = Date.now();
         let done = false;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
           const last = articles[articles.length - 1];
           if (last && last.dataset.status !== 'streaming') { done = true; break; }
         }
         const userArticles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="user"]')];
         const lastUser = userArticles[userArticles.length - 1];
         return { done, userTag: lastUser ? (lastUser.querySelector('.ai-msg-context') || {}).textContent || '' : '' }`
      )
      const noChipRequest = await readMockLastRequest()
      assert(
        '无引用 chip 且开关关闭：提问不带上下文，用户消息无角标',
        noChipFlow && noChipFlow.done === true && noChipFlow.userTag === '' && noChipRequest && noChipRequest.hasContext === false,
        { flow: noChipFlow, request: noChipRequest && { hasContext: noChipRequest.hasContext } }
      )

      // 预览模式：textarea 隐藏，选区来自预览区的鼠标选择；浮动按钮可用，chip 带预览选中文本
      const previewSelectionFlow = await run(
        'ai-preview-selection',
        `await window.__qm.setViewMode('preview');
         await new Promise((resolve) => setTimeout(resolve, 400));
         const pane = document.getElementById('preview-pane');
         const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
         let target = null;
         while (walker.nextNode()) {
           if (walker.currentNode.nodeValue && walker.currentNode.nodeValue.includes('生活不止眼前的苟且')) { target = walker.currentNode; break; }
         }
         if (!target) return { found: false };
         const text = target.nodeValue;
         const at = text.indexOf('苟且');
         const range = document.createRange();
         range.setStart(target, at);
         range.setEnd(target, at + 2);
         const selection = window.getSelection();
         selection.removeAllRanges();
         selection.addRange(range);
         pane.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 500));
         const action = document.getElementById('ai-selection-action');
         const actionVisible = !!action && !action.hidden;
         const card = document.querySelector('#ai-command-list [data-ai-command="builtin:polish"]');
         const cardDisabled = card ? card.disabled : null;
         if (action && !action.hidden) action.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const chips = document.getElementById('ai-composer-chips');
         const chip = chips ? chips.querySelector('[data-quote-chip]') : null;
         const chipShown = !!chip;
         const chipText = chip ? chip.textContent : '';
         const composer = document.getElementById('ai-composer');
         composer.value = '这段怎么理解';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         const startedAt = Date.now();
         let reply = null;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
           const last = articles[articles.length - 1];
           if (last && last.dataset.status !== 'streaming') {
             reply = { status: last.dataset.status, actions: [...last.querySelectorAll('.ai-msg-action')].map((button) => button.textContent.trim()) };
             break;
           }
         }
         return { found: true, actionVisible, cardDisabled, chipShown, chipText, reply };`
      )
      const previewSelectionRequest = await readMockLastRequest()
      assert(
        '预览模式下选中文字：浮动按钮可用，引用 chip 带预览选中文本并发送（普通提问不进审阅态）',
        previewSelectionFlow &&
          previewSelectionFlow.found === true &&
          previewSelectionFlow.actionVisible === true &&
          previewSelectionFlow.cardDisabled === false &&
          previewSelectionFlow.chipShown === true &&
          /苟且/.test(previewSelectionFlow.chipText || '') &&
          previewSelectionFlow.reply && previewSelectionFlow.reply.status === 'done' &&
          previewSelectionFlow.reply.actions.length === 1 && previewSelectionFlow.reply.actions[0] === '复制' &&
          previewSelectionRequest && previewSelectionRequest.hasContext === true && previewSelectionRequest.contextChars === 2,
        {
          flow: previewSelectionFlow && { found: previewSelectionFlow.found, actionVisible: previewSelectionFlow.actionVisible, chipShown: previewSelectionFlow.chipShown, reply: previewSelectionFlow.reply },
          request: previewSelectionRequest && { hasContext: previewSelectionRequest.hasContext, contextChars: previewSelectionRequest.contextChars },
        }
      )
      // 恢复分栏视图；预览区选区在预览重渲染后自然失效
      await run(
        'ai-preview-selection-cleanup',
        `await window.__qm.setViewMode('split');
         const editor = document.getElementById('editor');
         editor.focus();
         editor.setSelectionRange(0, 0);
         window.getSelection().removeAllRanges();
         await new Promise((resolve) => setTimeout(resolve, 300));
         return true`
      )

      // 编辑器右键菜单含 AI 指令项，可直接触发指令
      const editorContextMenu = await run(
        'ai-editor-context-menu',
        `const editor = document.getElementById('editor');
         editor.focus();
         editor.setSelectionRange(0, 0);
         const items = [];
         const fake = { preventDefault() {}, clientX: 60, clientY: 120 };
         // 通过真实 contextmenu 事件触发（app.js 在 #editor 上监听）
         editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const menu = document.getElementById('context-menu');
         const rows = menu ? [...menu.querySelectorAll('.ctx-item')] : [];
         const labels = rows.map((row) => (row.querySelector('.ctx-label') || {}).textContent || '');
         const formal = rows.find((row) => (row.querySelector('.ctx-label') || {}).textContent === 'AI · 改成正式语气');
         const formalDisabled = formal ? formal.disabled : null;
         // 点「全选」后编辑器必须仍是焦点元素：菜单项不能抢焦点，否则剪切/粘贴等原生命令会落到按钮上
         // （用「全选」而非「粘贴」：不改文档内容，验证同样的焦点行为）
         const copyRow = rows.find((row) => (row.querySelector('.ctx-label') || {}).textContent === '全选');
         const editorFocusedBefore = document.activeElement && document.activeElement.id === 'editor';
         if (copyRow) {
           copyRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
           copyRow.click();
         }
         await new Promise((resolve) => setTimeout(resolve, 150));
         const editorFocusedAfter = document.activeElement && document.activeElement.id === 'editor';
         const menuClosedBySelect = !menu || menu.hidden;
         // Esc 关闭（若菜单仍开着）
         document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 150));
         return {
           visible: !!menu && !menu.hidden,
           labels,
           formalDisabled,
           editorFocusedBefore,
           editorFocusedAfter,
           menuClosedBySelect,
           closed: !menu || menu.hidden,
         }`
      )
      assert(
        '编辑器右键菜单列出 AI 指令（无选区时选区类指令禁用）',
        editorContextMenu &&
          editorContextMenu.labels.includes('AI · 改成正式语气') &&
          editorContextMenu.labels.some((label) => label === 'AI · 总结当前文档') &&
          editorContextMenu.labels.includes('AI · 打开面板') &&
          editorContextMenu.formalDisabled === true &&
          editorContextMenu.closed === true,
        editorContextMenu && { labels: editorContextMenu.labels, formalDisabled: editorContextMenu.formalDisabled }
      )
      assert(
        '右键菜单项不抢焦点：点「全选」后编辑器仍持有焦点，菜单关闭',
        editorContextMenu &&
          editorContextMenu.editorFocusedBefore === true &&
          editorContextMenu.editorFocusedAfter === true &&
          editorContextMenu.menuClosedBySelect === true,
        editorContextMenu && {
          before: editorContextMenu.editorFocusedBefore,
          after: editorContextMenu.editorFocusedAfter,
          menuClosedBySelect: editorContextMenu.menuClosedBySelect,
        }
      )

      // AI 指令子页：添加自定义指令（表单 → 保存 → 列表与设置同步）
      const commandDialogFlow = await run(
        'ai-commands-dialog',
        `document.getElementById('ai-commands-open').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const root = document.getElementById('settings');
         const page = document.querySelector('#settings .settings-page[data-settings-page="ai-commands"]');
         const open = !!root && !root.hidden && !!page && !page.hidden;
         const beforeCount = document.querySelectorAll('#settings-custom-list [data-ai-custom-command]').length;
         const legacyDialog = !!document.getElementById('ai-commands');
         document.getElementById('settings-cmd-label').value = '转成要点';
         document.getElementById('settings-cmd-prompt').value = '把下面的内容改写成 3 条要点。';
         document.getElementById('settings-cmd-scope').value = 'document';
         document.getElementById('settings-cmd-apply').value = 'none';
         document.getElementById('settings-cmd-save').click();
         await new Promise((resolve) => setTimeout(resolve, 600));
         const settings = await window.api.saveSettings({});
         const afterCount = document.querySelectorAll('#settings-custom-list [data-ai-custom-command]').length;
         const cardIds = [...document.querySelectorAll('#ai-command-list [data-ai-command]')].map((card) => card.dataset.aiCommand);
         const cardTitles = [...document.querySelectorAll('#ai-command-list .ai-quick-title')].map((node) => node.textContent);
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         return {
           open,
           legacyDialog,
           beforeCount,
           afterCount,
           persisted: settings.aiCustomCommands.map((command) => ({ id: command.id, label: command.label, scope: command.scope, apply: command.apply })),
           cardIds,
           cardTitles,
           closed: document.getElementById('settings').hidden,
         }`
      )
      assert(
        'AI 指令子页可添加自定义指令并同步到设置与快捷卡片',
        commandDialogFlow &&
          commandDialogFlow.open === true &&
          commandDialogFlow.legacyDialog === false &&
          commandDialogFlow.beforeCount === 1 &&
          commandDialogFlow.afterCount === 2 &&
          commandDialogFlow.persisted.some((command) => command.label === '转成要点' && command.scope === 'document' && command.apply === 'none') &&
          commandDialogFlow.cardTitles.includes('转成要点') &&
          commandDialogFlow.cardTitles[0] !== undefined &&
          commandDialogFlow.cardIds.length >= 11 &&
          commandDialogFlow.closed === true,
        commandDialogFlow && { persisted: commandDialogFlow.persisted, cardTitles: commandDialogFlow.cardTitles.slice(0, 3) }
      )

      // AI 指令子页截图（供 docs 与 README 使用）
      await run(
        'ai-commands-shot-open',
        `document.getElementById('ai-commands-open').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(200)
      await shot('27-settings-commands')
      await run(
        'ai-commands-shot-close',
        `const close = document.getElementById('settings-close');
         if (close && !document.getElementById('settings').hidden) close.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         return true`
      )

      // 清理：移除测试用自定义指令，避免影响后续截图与断言；文档已通过 Ctrl+Z 恢复原文
      const commandCardsCleanup = await run(
        'ai-commands-cleanup',
        `await window.__qm.setAiCustomCommands([]);
         await new Promise((resolve) => setTimeout(resolve, 300));
         const editor = document.getElementById('editor');
         const count = document.querySelectorAll('#ai-command-list [data-ai-command]').length;
         return {
           count,
           docRestored: !editor.value.includes('路面的光被拉成细线，像一串没说完的话。') && editor.value.includes('苟且'),
         }`
      )
      assert(
        '清理自定义指令后快捷卡片回到内置列表；示例文档已恢复原文',
        commandCardsCleanup && commandCardsCleanup.count >= 10 && commandCardsCleanup.docRestored === true,
        commandCardsCleanup
      )

      // 9.6c 全文审阅态：全文类指令（修正错别字）→ 编辑区原位列出 3 处修改（默认全部勾选）
      //      → 取消其中 1 处 → 保留 → 文档只改了 2 处；Ctrl+Z 一次整体回退
      const reviewDocumentFlow = await run(
        'ai-review-document',
        `await window.__qm.setViewMode('split');
         // 用右键菜单触发「修正错别字」（全文类指令）
         const editor = document.getElementById('editor');
         editor.focus();
         editor.setSelectionRange(0, 0);
         editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const rows = [...document.querySelectorAll('#context-menu .ctx-item')];
         const fixRow = rows.find((row) => (row.querySelector('.ctx-label') || {}).textContent === 'AI · 修正错别字');
         const fixDisabled = fixRow ? fixRow.disabled : null;
         if (fixRow && !fixRow.disabled) fixRow.click();
         const startedAt = Date.now();
         let ready = false;
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const layer = document.getElementById('ai-review-layer');
           if (layer && layer.querySelector('[data-review-action="keep"]')) { ready = true; break; }
         }
         const layer = document.getElementById('ai-review-layer');
         const before = editor.value;
         const hunks = layer ? [...layer.querySelectorAll('[data-review-hunk]')] : [];
         const checks = hunks.map((node) => Boolean(node.querySelector('input[type="checkbox"]')?.checked));
         const keepBtn = layer ? layer.querySelector('[data-review-action="keep"]') : null;
         const keepLabel = keepBtn ? keepBtn.textContent : '';
         const scopeLabel = layer ? ((layer.querySelector('.ai-review-scope') || {}).textContent || '') : '';
         const title = layer ? ((layer.querySelector('.ai-review-title') || {}).textContent || '') : '';
         const warning = layer ? Boolean(layer.querySelector('.ai-review-warning')) : false;
         // 取消第 3 处（索引 2）
         const third = layer ? layer.querySelectorAll('input[type="checkbox"]')[2] : null;
         if (third) { third.checked = false; third.dispatchEvent(new Event('change', { bubbles: true })); }
         // toggleHunk 会重渲染整个审阅层：必须重新查询按钮，旧引用已脱离 DOM
         const keepBtn2 = document.getElementById('ai-review-layer').querySelector('[data-review-action="keep"]');
         const keepLabelAfter = keepBtn2 ? keepBtn2.textContent : '';
         const keepEnabled = keepBtn2 ? !keepBtn2.disabled : null;
         if (keepBtn2 && !keepBtn2.disabled) keepBtn2.click();
         await new Promise((resolve) => setTimeout(resolve, 500));
         const after = editor.value;
         const layerGone = !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden;
         return {
           fixDisabled,
           ready,
           hunkCount: hunks.length,
           checks,
           keepLabel,
           keepLabelAfter,
           keepEnabled,
           scopeLabel,
           title,
           warning,
           layerGone,
           change1: after.includes('示例文档（已校对）'),
           change2: after.includes('苟且（改）'),
           change3: after.includes('**轻量**的 Markdown'),
           dirty: document.getElementById('app').dataset.dirty,
           toastUndo: Boolean(document.querySelector('#toasts .toast-action')),
         }`
      )
      const reviewDocumentRequest = await readMockLastRequest()
      assert(
        '全文类指令（修正错别字）附带整篇文档，编辑区原位进入审阅态并列出 3 处修改（默认全部勾选）',
        reviewDocumentFlow &&
          reviewDocumentFlow.fixDisabled === false &&
          reviewDocumentFlow.ready === true &&
          reviewDocumentFlow.hunkCount === 3 &&
          reviewDocumentFlow.checks.every(Boolean) &&
          /保留全部 3 处/.test(reviewDocumentFlow.keepLabel || '') &&
          reviewDocumentFlow.scopeLabel === '全文' &&
          /AI 建议修改 3 处/.test(reviewDocumentFlow.title || '') &&
          reviewDocumentFlow.warning === false &&
          reviewDocumentRequest && reviewDocumentRequest.isCommand === true && reviewDocumentRequest.hasContext === true && reviewDocumentRequest.contextName === '示例.md',
        {
          flow: reviewDocumentFlow && { fixDisabled: reviewDocumentFlow.fixDisabled, ready: reviewDocumentFlow.ready, hunkCount: reviewDocumentFlow.hunkCount, checks: reviewDocumentFlow.checks, keepLabel: reviewDocumentFlow.keepLabel, title: reviewDocumentFlow.title },
          request: reviewDocumentRequest && { isCommand: reviewDocumentRequest.isCommand, contextName: reviewDocumentRequest.contextName },
        }
      )
      assert(
        '取消一处后按钮变为「保留选中的 2 处」；保留后文档只改了这两处，退出审阅态，toast 带撤销',
        reviewDocumentFlow &&
          /保留选中的 2 处/.test(reviewDocumentFlow.keepLabelAfter || '') &&
          reviewDocumentFlow.keepEnabled === true &&
          reviewDocumentFlow.layerGone === true &&
          reviewDocumentFlow.change1 === true && reviewDocumentFlow.change2 === true && reviewDocumentFlow.change3 === false &&
          reviewDocumentFlow.dirty === 'true' &&
          reviewDocumentFlow.toastUndo === true,
        reviewDocumentFlow && {
          keepLabelAfter: reviewDocumentFlow.keepLabelAfter,
          layerGone: reviewDocumentFlow.layerGone,
          change1: reviewDocumentFlow.change1,
          change2: reviewDocumentFlow.change2,
          change3: reviewDocumentFlow.change3,
          dirty: reviewDocumentFlow.dirty,
          toastUndo: reviewDocumentFlow.toastUndo,
        }
      )
      // Ctrl+Z 一次整体回退（审阅态应用是单次 replaceRange）
      const reviewUndo = await run(
        'ai-review-undo',
        `const editor = document.getElementById('editor');
         editor.focus();
         document.execCommand('undo');
         await new Promise((resolve) => setTimeout(resolve, 300));
         return {
           restored: !editor.value.includes('示例文档（已校对）') && !editor.value.includes('苟且（改）') && editor.value.includes('这是一份用于验收预览渲染的示例文档'),
           clean: document.getElementById('app').dataset.dirty === 'false',
         }`
      )
      assert('Ctrl+Z 一次撤销整次审阅应用，文档恢复原文', reviewUndo && reviewUndo.restored === true && reviewUndo.clean === true, reviewUndo)

      // 「重新生成」：同一指令再请求一次，审阅层更新为新回答，期间不写回文档
      const reviewRedoFlow = await run(
        'ai-review-redo',
        `const editor = document.getElementById('editor');
         const before = editor.value;
         editor.focus();
         editor.setSelectionRange(0, 0);
         editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const rows = [...document.querySelectorAll('#context-menu .ctx-item')];
         const fixRow = rows.find((row) => (row.querySelector('.ctx-label') || {}).textContent === 'AI · 修正错别字');
         if (fixRow && !fixRow.disabled) fixRow.click();
         const startedAt = Date.now();
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const layer = document.getElementById('ai-review-layer');
           if (layer && layer.querySelector('[data-review-action="redo"]')) break;
         }
         const layer = document.getElementById('ai-review-layer');
         const redoBtn = layer ? layer.querySelector('[data-review-action="redo"]') : null;
         const titleBefore = layer ? ((layer.querySelector('.ai-review-title') || {}).textContent || '') : '';
         if (redoBtn) redoBtn.click();
         // 点击后 ai-agent 会同步渲染 loading 态；先立即采样一次，避免 mock 响应过快导致轮询错过
         const layerRightAfterClick = document.getElementById('ai-review-layer');
         const titleRightAfterClick = (layerRightAfterClick && layerRightAfterClick.querySelector('.ai-review-title') || {}).textContent || '';
         let sawLoading = /正在生成/.test(titleRightAfterClick);
         // 重做期间回到 loading 态，然后重新就绪
         const redoStarted = Date.now();
         let readyAgain = false;
         while (Date.now() - redoStarted < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 120));
           const l = document.getElementById('ai-review-layer');
           const t = (l && l.querySelector('.ai-review-title') || {}).textContent || '';
           if (/正在生成/.test(t)) sawLoading = true;
           if (l && l.querySelector('[data-review-action="keep"]') && /建议修改/.test(t)) { readyAgain = true; break; }
         }
         const l2 = document.getElementById('ai-review-layer');
         const hunksAfter = l2 ? l2.querySelectorAll('[data-review-hunk]').length : 0;
         const discardBtn = l2 ? l2.querySelector('[data-review-action="discard"]') : null;
         if (discardBtn) discardBtn.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         return {
           redoFound: Boolean(redoBtn),
           titleBefore,
           sawLoading,
           readyAgain,
           hunksAfter,
           unchanged: editor.value === before,
           layerGone: !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden,
         }`
      )
      const redoRequest = await readMockLastRequest()
      assert(
        '「重新生成」用同一指令再请求一次，审阅层先回到生成中、再显示新的修改；撤销后文档不变',
        reviewRedoFlow &&
          reviewRedoFlow.redoFound === true &&
          /建议修改/.test(reviewRedoFlow.titleBefore || '') &&
          reviewRedoFlow.sawLoading === true &&
          reviewRedoFlow.readyAgain === true &&
          reviewRedoFlow.hunksAfter === 3 &&
          reviewRedoFlow.unchanged === true &&
          reviewRedoFlow.layerGone === true &&
          redoRequest && redoRequest.isCommand === true && redoRequest.hasContext === true,
        reviewRedoFlow
      )

      // 切换文档 = 撤销审阅态：审阅中打开另一文件，审阅层消失、原文档未被修改
      const reviewSwitchFlow = await run(
        'ai-review-switch-doc',
        `const editor = document.getElementById('editor');
         const sample = window.__qm.getState().filePath;
         const before = editor.value;
         editor.focus();
         editor.setSelectionRange(0, 0);
         editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const rows = [...document.querySelectorAll('#context-menu .ctx-item')];
         const fixRow = rows.find((row) => (row.querySelector('.ctx-label') || {}).textContent === 'AI · 修正错别字');
         if (fixRow && !fixRow.disabled) fixRow.click();
         const startedAt = Date.now();
         while (Date.now() - startedAt < 15000) {
           await new Promise((resolve) => setTimeout(resolve, 200));
           const layer = document.getElementById('ai-review-layer');
           if (layer && layer.querySelector('[data-review-action="keep"]')) break;
         }
         const reviewing = !document.getElementById('ai-review-layer').hidden;
         const files = [...document.querySelectorAll('#tree li.tree-item[data-type="file"]')].map((node) => node.dataset.path || '').filter((p) => p && p !== sample);
         const other = files.find((p) => /[\\\\/]欢迎\.md$/.test(p)) || files[0] || null;
         if (other) await window.__qm.openPath(other);
         await new Promise((resolve) => setTimeout(resolve, 500));
         const layerGone = !document.getElementById('ai-review-layer') || document.getElementById('ai-review-layer').hidden;
         const editorBack = getComputedStyle(editor).visibility !== 'hidden';
         // 回到示例文档，确认未被修改
         await window.__qm.openPath(sample);
         await new Promise((resolve) => setTimeout(resolve, 500));
         return { reviewing, other: Boolean(other), layerGone, editorBack, sampleUnchanged: editor.value === before }`
      )
      assert('切换文档时审阅态自动撤销，原文档未被修改', reviewSwitchFlow && reviewSwitchFlow.reviewing === true && reviewSwitchFlow.other === true && reviewSwitchFlow.layerGone === true && reviewSwitchFlow.editorBack === true && reviewSwitchFlow.sampleUnchanged === true, reviewSwitchFlow)

      // 窄窗口：面板应从 dock 切换为 overlay，且无横向溢出
      const originalAiBounds = win.getContentBounds()
      win.setContentSize(900, 600)
      // resize 事件到达时间受窗口合成影响，轮询等待 overlay 状态（最多 5s）
      const overlayStateScript = `const app = document.getElementById('app');
         const panel = document.getElementById('ai-panel');
         if (app.dataset.aiOverlay !== 'true') return null;
         return {
           width: window.innerWidth,
           overlay: app.dataset.aiOverlay,
           mode: panel && panel.dataset.mode,
           overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
         }`
      let aiOverlay = await waitFor('ai-overlay', overlayStateScript, 5000)
      if (!aiOverlay) {
        // 超时后补一次现场快照，便于定位是面板状态还是 resize 未生效
        aiOverlay = await run(
          'ai-overlay-state',
          `const app = document.getElementById('app');
           const panel = document.getElementById('ai-panel');
           return {
             width: window.innerWidth,
             overlay: app.dataset.aiOverlay || null,
             mode: panel && panel.dataset.mode,
             overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
           }`
        )
      }
      win.setContentBounds(originalAiBounds)
      await delay(400)
      assert(
        '窄窗口（900×600）AI 面板切换为 overlay 且无横向溢出',
        aiOverlay && aiOverlay.overlay === 'true' && aiOverlay.overflowX === false,
        aiOverlay
      )

      // 截图 22/23/24：先准备一段干净的成功对话（Markdown + 代码块 + 上下文）
      await run(
        'ai-shot-prepare',
        `document.getElementById('ai-new-chat').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const contextToggle = document.getElementById('ai-context-toggle');
         if (contextToggle && contextToggle.dataset.checked !== 'true') contextToggle.click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         const composer = document.getElementById('ai-composer');
         composer.value = '这段开头可以怎么改得更含蓄？';
         composer.dispatchEvent(new Event('input', { bubbles: true }));
         document.getElementById('ai-send').click();
         return true`
      )
      const shotReply = await waitFor(
        'ai-shot-reply',
        `const articles = [...document.querySelectorAll('#ai-messages article.ai-msg[data-role="assistant"]')];
         const last = articles[articles.length - 1];
         if (!last || last.dataset.status === 'streaming') return null;
         return { status: last.dataset.status, text: last.textContent || '' }`
      )
      assert(
        '截图前对话准备完成（含当前文档上下文）',
        shotReply && shotReply.status === 'done' && shotReply.text.includes('写作建议'),
        shotReply && { status: shotReply.status }
      )
      await run(
        'ai-shot-light',
        `await window.__qm.setTheme('light');
         await new Promise((resolve) => setTimeout(resolve, 350));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(300)
      await shot('22-ai-panel-light')
      await run(
        'ai-shot-dark',
        `await window.__qm.setTheme('dark');
         await new Promise((resolve) => setTimeout(resolve, 350));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(300)
      await shot('23-ai-panel-dark')
      await run(
        'ai-shot-settings',
        `await window.__qm.setTheme('light');
         const panel = document.getElementById('ai-panel');
         if (panel && !panel.hidden) document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="ai"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(250)
      await shot('24-settings-ai')
      await run(
        'settings-shot-general',
        `const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="general"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(200)
      await shot('25-settings-general')
      await run(
        'settings-shot-dark',
        `await window.__qm.setTheme('dark');
         const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="ai"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         document.getElementById('toasts').replaceChildren();
         return true`
      )
      await delay(200)
      await shot('26-settings-ai-dark')
      await run(
        'ai-cleanup',
        `const close = document.getElementById('settings-close');
         if (close && !document.getElementById('settings').hidden) close.click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         await window.__qm.setTheme('light');
         document.getElementById('ai-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         await window.api.ai.clearKey();
         await window.api.saveSettings({ aiPanelMode: 'closed', aiModel: 'deepseek-flash', aiIncludeContext: false });
         return true`
      )
      await delay(300)
    } else {
      step('AI 面板验收', { skipped: true, reason: '未提供 --ai-base-url（需通过 npm run smoke 启动）' })
    }

    // 10. 未捕获错误
    const jsErrors = await run('collect-errors', 'return window.__e2eErrors || []')
    assert('运行期无未捕获 JS 错误', Array.isArray(jsErrors) && jsErrors.length === 0, jsErrors)

    // 11. 收尾截图
    await run('final-light', `await window.__qm.setTheme('light'); await window.__qm.setViewMode('split'); return true`)
    await shot('10-final-light')

    // 12. 最小窗口尺寸下的布局（900×600，不应出现横向滚动条）
    try {
      const originalBounds = win.getContentBounds()
      win.setContentSize(900, 600)
      await delay(500)
      const layout = await run(
        'min-window-layout',
        `return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        }`
      )
      assert('最小窗口 900×600 无横向溢出', layout && layout.overflowX === false, layout)
      await shot('11-min-window')
      win.setContentBounds(originalBounds)
      await delay(300)
    } catch (err) {
      fail('min-window-layout', err)
    }

    // 13. 设置持久化（写入 -> 读回 -> 复原）
    const settings = await run(
      'settings-roundtrip',
      `const saved = await window.api.saveSettings({ theme: 'dark' });
       const readback = await window.api.saveSettings({});
       await window.api.saveSettings({ theme: 'system', viewMode: 'split' });
       return { saved: saved && saved.theme, readback: readback && readback.theme }`
    )
    assert('设置持久化接口正常', settings && settings.saved === 'dark' && settings.readback === 'dark', settings)

    // 13b. 设置页：入口 / 导航 / 控件 / 搜索 / 快捷键与关于 / 键盘与焦点 / 旧弹窗退役
    {
      const closedBefore = await run(
        'settings-closed-before',
        `return {
          hidden: document.getElementById('settings').hidden,
          legacySettings: !!document.getElementById('ai-settings'),
          legacyCommands: !!document.getElementById('ai-commands'),
        }`
      )
      assert(
        '旧 AI 设置 / 指令弹窗已退役，设置页默认关闭',
        closedBefore && closedBefore.hidden === true && closedBefore.legacySettings === false && closedBefore.legacyCommands === false,
        closedBefore
      )

      const gearOpen = await run(
        'settings-gear-open',
        `const gear = document.getElementById('settings-toggle');
         gear.click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const root = document.getElementById('settings');
         const active = document.querySelector('#settings .settings-page.is-active');
         return {
           open: !!root && !root.hidden,
           page: active ? active.dataset.settingsPage : null,
           title: (document.getElementById('settings-title') || {}).textContent,
           navCount: document.querySelectorAll('#settings .settings-nav-item').length,
         }`
      )
      const knownTitles = { general: '通用', editor: '编辑', preview: '预览', ai: 'AI 助手', shortcuts: '快捷键', about: '关于与数据' }
      assert(
        '工具栏齿轮打开设置页（记忆上次分区，6 个导航项）',
        gearOpen &&
          gearOpen.open === true &&
          gearOpen.navCount === 6 &&
          Object.prototype.hasOwnProperty.call(knownTitles, gearOpen.page) &&
          gearOpen.title === knownTitles[gearOpen.page],
        gearOpen
      )

      const shortcutsHotkey = await run(
        'settings-hotkey-close',
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const closed = document.getElementById('settings').hidden;
         window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         return { closed, reopened: !document.getElementById('settings').hidden, focusId: (document.activeElement || {}).id || '' }`
      )
      assert(
        'Ctrl+, 打开 / 关闭设置页',
        shortcutsHotkey && shortcutsHotkey.closed === true && shortcutsHotkey.reopened === true,
        shortcutsHotkey
      )

      // 导航 + 通用控件：主题 / 默认视图 / 侧栏 / 字号
      const generalFlow = await run(
        'settings-general-controls',
        `const click = (selector) => { const node = document.querySelector(selector); if (node) node.click(); return !!node; };
         click('#settings-theme [data-theme-value="dark"]');
         await new Promise((resolve) => setTimeout(resolve, 200));
         const darkTheme = document.getElementById('app').dataset.theme;
         click('#settings-theme [data-theme-value="light"]');
         await new Promise((resolve) => setTimeout(resolve, 200));
         const lightTheme = document.getElementById('app').dataset.theme;
         const viewClicked = click('#settings-view-mode [data-view-mode="preview"]');
         await new Promise((resolve) => setTimeout(resolve, 200));
         const viewState = window.__qm.getState().viewMode;
         click('#settings-view-mode [data-view-mode="split"]');
         const sidebarSwitch = document.getElementById('settings-sidebar-visible');
         const sidebarBefore = sidebarSwitch.getAttribute('aria-checked');
         sidebarSwitch.click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         const sidebarAfter = sidebarSwitch.getAttribute('aria-checked');
         sidebarSwitch.click();
         const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="editor"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         const editorPage = document.querySelector('#settings .settings-page[data-settings-page="editor"]');
         const editorActive = !!editorPage && !editorPage.hidden;
         const fontInput = document.getElementById('settings-font-size');
         const fontBefore = Number(fontInput.value);
         const plus = document.querySelector('#settings [data-stepper="fontSize"][data-stepper-delta="1"]');
         if (plus) plus.click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         const fontAfter = Number(document.getElementById('settings-font-size').value);
         const cssSize = getComputedStyle(document.getElementById('app')).getPropertyValue('--editor-font-size').trim();
         const minus = document.querySelector('#settings [data-stepper="fontSize"][data-stepper-delta="-1"]');
         if (minus) minus.click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         return { darkTheme, lightTheme, viewClicked, viewState, sidebarBefore, sidebarAfter, editorActive, fontBefore, fontAfter, cssSize }`
      )
      assert(
        '设置页通用控件：主题 / 默认视图 / 侧栏 / 字号即时生效',
        generalFlow &&
          generalFlow.darkTheme === 'dark' &&
          generalFlow.lightTheme === 'light' &&
          generalFlow.viewClicked === true &&
          generalFlow.viewState === 'preview' &&
          generalFlow.sidebarBefore === 'true' &&
          generalFlow.sidebarAfter === 'false' &&
          generalFlow.editorActive === true &&
          generalFlow.fontAfter === generalFlow.fontBefore + 1 &&
          generalFlow.cssSize === generalFlow.fontAfter + 'px',
        generalFlow
      )

      // 预览样式卡片
      const previewFlow = await run(
        'settings-preview-style',
        `const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="preview"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const cards = [...document.querySelectorAll('#settings-preview-styles [data-preview-style]')];
         const github = cards.find((card) => card.dataset.previewStyle === 'github');
         if (github) github.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         const attr = document.getElementById('app').dataset.previewStyle;
         const active = document.querySelector('#settings-preview-styles [data-preview-style="github"]').classList.contains('is-active');
         const codex = cards.find((card) => card.dataset.previewStyle === 'codex');
         if (codex) codex.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         return { count: cards.length, attr, active, restored: document.getElementById('app').dataset.previewStyle }`
      )
      assert(
        '设置页 7 套预览样式卡片可切换并持久化',
        previewFlow && previewFlow.count === 7 && previewFlow.attr === 'github' && previewFlow.active === true && previewFlow.restored === 'codex',
        previewFlow
      )

      // 搜索：过滤 → 跳转 → 高亮
      const searchFlow = await run(
        'settings-search',
        `const input = document.getElementById('settings-search-input');
         input.value = '字号';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 200));
         const results = [...document.querySelectorAll('#settings-search-results .settings-search-result')];
         const labels = results.map((node) => (node.querySelector('.settings-search-label') || {}).textContent || '');
         results[0]?.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const active = document.querySelector('#settings .settings-page.is-active');
         const highlighted = !!document.querySelector('#settings .settings-row.is-highlight');
         input.value = '';
         input.dispatchEvent(new Event('input', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 150));
         return { count: results.length, labels, page: active ? active.dataset.settingsPage : null, highlighted }`
      )
      assert(
        '设置页搜索可过滤并跳转到对应设置行',
        searchFlow && searchFlow.count >= 1 && searchFlow.labels.includes('正文字号') && searchFlow.page === 'editor' && searchFlow.highlighted === true,
        searchFlow
      )

      // 快捷键 / 关于 / 帮助菜单入口
      const infoFlow = await run(
        'settings-shortcuts-about',
        `const navShortcuts = document.querySelector('#settings .settings-nav-item[data-settings-nav="shortcuts"]');
         if (navShortcuts) navShortcuts.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         const shortcutsText = document.querySelector('#settings .settings-page[data-settings-page="shortcuts"]').textContent;
         const navAbout = document.querySelector('#settings .settings-nav-item[data-settings-nav="about"]');
         if (navAbout) navAbout.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         const about = document.querySelector('#settings .settings-page[data-settings-page="about"]');
         const aboutText = about ? about.textContent : '';
         const versionText = (document.getElementById('settings-about-version') || {}).textContent || '';
         const envText = (document.getElementById('settings-about-env') || {}).textContent || '';
         const navVersion = (document.getElementById('settings-nav-version') || {}).textContent || '';
         return { shortcutsText, aboutText, versionText, envText, navVersion }`
      )
      assert(
        '设置页快捷键与关于分区内容完整',
        infoFlow &&
          infoFlow.shortcutsText.includes('Ctrl+Shift+A') &&
          infoFlow.shortcutsText.includes('打开设置') &&
          infoFlow.aboutText.includes('MIT License') &&
          infoFlow.versionText.includes(pkg.version) &&
          /Electron \d/.test(infoFlow.envText) &&
          infoFlow.navVersion.includes(pkg.version),
        infoFlow && { versionText: infoFlow.versionText, navVersion: infoFlow.navVersion }
      )

      // Esc 关闭 + 焦点还原到齿轮
      const focusFlow = await run(
        'settings-focus-restore',
        `if (!document.getElementById('settings').hidden) {
           document.getElementById('settings-close').click();
           await new Promise((resolve) => setTimeout(resolve, 250));
         }
         const gear = document.getElementById('settings-toggle');
         gear.focus();
         gear.click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         return { closed: document.getElementById('settings').hidden, focusId: (document.activeElement || {}).id || '' }`
      )
      assert(
        'Esc 关闭设置页并把焦点还原到触发按钮',
        focusFlow && focusFlow.closed === true && focusFlow.focusId === 'settings-toggle',
        focusFlow
      )

      // 900×600：设置面板不横向溢出，底栏与内容区可用
      const minBounds = win.getContentBounds()
      win.setContentSize(900, 600)
      await delay(400)
      const minSettings = await run(
        'settings-min-window',
        `document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 350));
         const panel = document.querySelector('#settings .settings-panel');
         const rect = panel ? panel.getBoundingClientRect() : null;
         const scroll = document.getElementById('settings-scroll');
         const result = {
           panelWidth: rect ? Math.round(rect.width) : 0,
           panelHeight: rect ? Math.round(rect.height) : 0,
           innerWidth: window.innerWidth,
           innerHeight: window.innerHeight,
           contentOverflowX: scroll ? scroll.scrollWidth > scroll.clientWidth + 1 : true,
           footerVisible: !!document.getElementById('settings-done') && document.getElementById('settings-done').getClientRects().length > 0,
         };
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         return result`
      )
      win.setContentBounds(minBounds)
      await delay(300)
      assert(
        '最小窗口 900×600 下设置面板不溢出且底栏可用',
        minSettings &&
          minSettings.panelWidth <= minSettings.innerWidth &&
          minSettings.panelHeight <= minSettings.innerHeight &&
          minSettings.contentOverflowX === false &&
          minSettings.footerVisible === true,
        minSettings
      )
    }

    // 13c. P1：启动 / 编辑器 / 预览偏好 + 本机数据
    {
      const p1 = await run(
        'settings-p1-preferences',
        `const click = (selector) => { const node = document.querySelector(selector); if (node) node.click(); return !!node; };
         const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         click('#settings .settings-nav-item[data-settings-nav="general"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         const restoreSwitch = document.getElementById('settings-restore-folders');
         const restoreBefore = restoreSwitch.getAttribute('aria-checked');
         restoreSwitch.click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         const restoreAfter = restoreSwitch.getAttribute('aria-checked');
         const startup = document.getElementById('settings-startup-mode');
         startup.value = 'last-file';
         startup.dispatchEvent(new Event('change', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 500));
         const savedStartup = await window.api.saveSettings({});
         click('#settings .settings-nav-item[data-settings-nav="editor"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         const fontBefore = document.getElementById('app').dataset.editorFont;
         click('#settings-editor-font [data-editor-font="system"]');
         await new Promise((resolve) => setTimeout(resolve, 200));
         const fontAfter = document.getElementById('app').dataset.editorFont;
         click('#settings-tab-size [data-tab-size="4"]');
         await new Promise((resolve) => setTimeout(resolve, 500));
         const tabSize = (await window.api.saveSettings({})).tabSize;
         const wordWrapBefore = document.getElementById('editor').getAttribute('wrap');
         document.getElementById('settings-word-wrap').click();
         await new Promise((resolve) => setTimeout(resolve, 200));
         const wordWrapAfter = document.getElementById('editor').getAttribute('wrap');
         click('#settings .settings-nav-item[data-settings-nav="preview"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('settings-preview-sync').click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         const widthSelect = document.getElementById('settings-preview-width');
         widthSelect.value = 'wide';
         widthSelect.dispatchEvent(new Event('change', { bubbles: true }));
         await new Promise((resolve) => setTimeout(resolve, 500));
         const previewWidth = getComputedStyle(document.getElementById('app')).getPropertyValue('--preview-max-width').trim();
         const savedP1 = await window.api.saveSettings({});
         click('#settings .settings-nav-item[data-settings-nav="about"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         const dataPath = (document.getElementById('settings-userdata-path') || {}).textContent || '';
         const recentSummary = (document.getElementById('settings-recent-summary') || {}).textContent || '';
         return {
           restoreBefore,
           restoreAfter,
           startupMode: savedStartup.startupMode,
           restoreFolders: savedStartup.restoreFoldersOnStartup,
           fontBefore,
           fontAfter,
           tabSize,
           wordWrapBefore,
           wordWrapAfter,
           syncScroll: savedP1.previewSyncScroll,
           previewWidth,
           savedWidth: savedP1.previewWidth,
           dataPath,
           recentSummary,
         }`
      )
      assert(
        '设置页 P1：启动偏好（恢复文件夹 / 启动页）持久化',
        p1 &&
          p1.restoreBefore === 'true' &&
          p1.restoreAfter === 'false' &&
          p1.restoreFolders === false &&
          p1.startupMode === 'last-file',
        p1
      )
      assert(
        '设置页 P1：编辑器字体 / Tab 宽度 / 自动换行',
        p1 &&
          p1.fontBefore === 'mono' &&
          p1.fontAfter === 'system' &&
          p1.tabSize === 4 &&
          p1.wordWrapBefore === 'soft' &&
          p1.wordWrapAfter === 'off',
        p1
      )
      assert(
        '设置页 P1：预览同步滚动与内容宽度',
        p1 && p1.syncScroll === false && p1.savedWidth === 'wide' && p1.previewWidth === '820px',
        p1
      )
      assert(
        '设置页 P1：数据目录与最近记录展示',
        p1 && /AppData|MoDex/i.test(p1.dataPath) && p1.recentSummary.includes('文件夹'),
        p1
      )

      // Tab 宽度实际生效（4 空格）并可通过撤销恢复文档
      const tabBehavior = await run(
        'settings-tab-behavior',
        `if (!document.getElementById('settings').hidden) {
           document.getElementById('settings-close').click();
           await new Promise((resolve) => setTimeout(resolve, 250));
         }
         const editor = document.getElementById('editor');
         const before = editor.value;
         editor.focus();
         editor.setSelectionRange(0, 0);
         editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 180));
         const after = editor.value;
         const added = after.length - before.length;
         const fourSpaces = after.startsWith('    ');
         document.execCommand('undo');
         await new Promise((resolve) => setTimeout(resolve, 180));
         return { added, fourSpaces, restored: editor.value === before }`
      )
      assert(
        'Tab 宽度 4 空格生效且可撤销',
        tabBehavior && tabBehavior.added === 4 && tabBehavior.fourSpaces === true && tabBehavior.restored === true,
        tabBehavior
      )

      // 清空最近打开记录
      const recentClear = await run(
        'settings-recent-clear',
        `const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="about"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('settings-clear-recent').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const bootstrap = await window.api.bootstrap();
         const summary = (document.getElementById('settings-recent-summary') || {}).textContent || '';
         return { recentFiles: bootstrap.recentFiles.length, recentFolders: bootstrap.recentFolders.length, summary }`
      )
      assert(
        '设置页「清空最近打开记录」生效',
        recentClear &&
          recentClear.recentFiles === 0 &&
          recentClear.recentFolders === 0 &&
          recentClear.summary.includes('0 个文件'),
        recentClear
      )
    }

    // 13d. P2：快捷键自定义 / 冲突检测 / 恢复默认
    {
      const shortcutFlow = await run(
        'settings-shortcuts-custom',
        `const click = (selector) => { const node = document.querySelector(selector); if (node) node.click(); return !!node; };
         const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         click('#settings .settings-nav-item[data-settings-nav="shortcuts"]');
         await new Promise((resolve) => setTimeout(resolve, 300));
         document.querySelector('[data-shortcut-record="view:theme-toggle"]').click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 550));
         const saved = await window.api.saveSettings({});
         const comboText = (document.querySelector('[data-shortcut-id="view:theme-toggle"] kbd') || {}).textContent || '';
         document.querySelector('[data-shortcut-record="file:new"]').click();
         await new Promise((resolve) => setTimeout(resolve, 150));
         window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 500));
         const conflictText = (document.getElementById('settings-shortcuts-status') || {}).textContent || '';
         const savedAfterConflict = await window.api.saveSettings({});
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         await window.__qm.setTheme('light');
         await new Promise((resolve) => setTimeout(resolve, 200));
         const themeBefore = document.getElementById('app').dataset.theme;
         window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 250));
         const themeAfterOld = document.getElementById('app').dataset.theme;
         window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         const themeAfterNew = document.getElementById('app').dataset.theme;
         return {
           shortcuts: saved.shortcuts,
           comboText,
           conflictText,
           fileNewKept: !(savedAfterConflict.shortcuts && savedAfterConflict.shortcuts['file:new']),
           themeBefore,
           themeAfterOld,
           themeAfterNew,
         }`
      )
      assert(
        '自定义快捷键：录制后旧键失效、新键生效',
        shortcutFlow &&
          shortcutFlow.shortcuts &&
          shortcutFlow.shortcuts['view:theme-toggle'] === 'Ctrl+Shift+Y' &&
          shortcutFlow.comboText.includes('Ctrl+Shift+Y') &&
          shortcutFlow.themeBefore === 'light' &&
          shortcutFlow.themeAfterOld === 'light' &&
          shortcutFlow.themeAfterNew === 'dark',
        shortcutFlow
      )
      assert(
        '自定义快捷键：冲突组合被拒绝并给出提示',
        shortcutFlow &&
          shortcutFlow.conflictText.includes('冲突') &&
          shortcutFlow.fileNewKept === true &&
          (!shortcutFlow.shortcuts || !shortcutFlow.shortcuts['file:new']),
        shortcutFlow && { conflictText: shortcutFlow.conflictText }
      )

      const shortcutReset = await run(
        'settings-shortcuts-reset',
        `const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const nav = document.querySelector('#settings .settings-nav-item[data-settings-nav="shortcuts"]');
         if (nav) nav.click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('settings-shortcuts-reset-all').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const saved = await window.api.saveSettings({});
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         await window.__qm.setTheme('light');
         return { shortcuts: saved.shortcuts }`
      )
      assert(
        '快捷键「全部恢复默认」生效',
        shortcutReset && shortcutReset.shortcuts && Object.keys(shortcutReset.shortcuts).length === 0,
        shortcutReset
      )
    }

    // 13e. P2：设置备份导出 / 导入
    {
      const backupFlow = await run(
        'settings-backup',
        `const click = (selector) => { const node = document.querySelector(selector); if (node) node.click(); return !!node; };
         const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         click('#settings .settings-nav-item[data-settings-nav="about"]');
         await new Promise((resolve) => setTimeout(resolve, 300));
         document.getElementById('settings-export-backup').click();
         await new Promise((resolve) => setTimeout(resolve, 300));
         const exportStatus = (document.getElementById('settings-backup-status') || {}).textContent || '';
         const backupJson = JSON.stringify({
           version: 1,
           settings: { theme: 'dark', fontSize: 17, editorFont: 'system', shortcuts: { 'view:theme-toggle': 'Ctrl+Shift+Y' } },
           aiCustomCommands: [],
         });
         try {
           Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => backupJson } });
         } catch (error) {
           window.__backupStubError = String(error && error.message ? error.message : error);
         }
         document.getElementById('settings-import-paste').click();
         await new Promise((resolve) => setTimeout(resolve, 1100));
         const saved = await window.api.saveSettings({});
         const importStatus = (document.getElementById('settings-backup-status') || {}).textContent || '';
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         return {
           exportStatus,
           importStatus,
           stubError: window.__backupStubError || '',
           theme: saved.theme,
           fontSize: saved.fontSize,
           editorFont: saved.editorFont,
           shortcut: saved.shortcuts && saved.shortcuts['view:theme-toggle'],
           appTheme: document.getElementById('app').dataset.theme,
         }`
      )
      assert(
        '设置备份：导出 JSON 与从剪贴板导入均成功',
        backupFlow &&
          backupFlow.exportStatus.includes('已复制') &&
          backupFlow.importStatus.includes('已导入') &&
          backupFlow.theme === 'dark' &&
          backupFlow.fontSize === 17 &&
          backupFlow.editorFont === 'system' &&
          backupFlow.shortcut === 'Ctrl+Shift+Y' &&
          backupFlow.appTheme === 'dark',
        backupFlow
      )

      // 恢复默认外观，避免影响后续用例
      await run(
        'settings-backup-restore',
        `const settingsRootEl = document.getElementById('settings');
         if (settingsRootEl.hidden) document.getElementById('settings-toggle').click();
         await new Promise((resolve) => setTimeout(resolve, 400));
         const click = (selector) => { const node = document.querySelector(selector); if (node) node.click(); return !!node; };
         click('#settings .settings-nav-item[data-settings-nav="general"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         click('#settings [data-settings-reset="general"]');
         click('#settings .settings-nav-item[data-settings-nav="editor"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         click('#settings [data-settings-reset="editor"]');
         click('#settings .settings-nav-item[data-settings-nav="preview"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         click('#settings [data-settings-reset="preview"]');
         click('#settings .settings-nav-item[data-settings-nav="shortcuts"]');
         await new Promise((resolve) => setTimeout(resolve, 250));
         click('#settings-shortcuts-reset-all');
         await new Promise((resolve) => setTimeout(resolve, 250));
         document.getElementById('settings-close').click();
         await new Promise((resolve) => setTimeout(resolve, 250));
         await window.__qm.setTheme('light');
         return true`
      )
    }

    // 14. 父目录重命名后，已打开文档的路径必须跟着迁移
    //     回归点：onRenamed 只做「精确相等」比较，父目录改名时文档仍指向旧路径，
    //     之后的保存会写回不存在的旧位置（主进程判 CONFLICT/deleted）。
    const subDir = path.join(rootDir, '子目录')
    const renamedDir = path.join(rootDir, '子目录-改名')
    const subFile = path.join(subDir, '笔记.md')
    const renameFlow = await run(
      'rename-parent-dir',
      `const dirRowByName = (name) => {
         const item = [...document.querySelectorAll('#tree li.tree-item[data-type="dir"]')].find(
           (node) => (node.querySelector('.tree-label') || {}).textContent === name
         );
         return item ? item.querySelector('.tree-row') || item : null;
       };
       const ensureExpanded = async (name) => {
         for (let i = 0; i < 12; i += 1) {
           const item = [...document.querySelectorAll('#tree li.tree-item[data-type="dir"]')].find(
             (node) => (node.querySelector('.tree-label') || {}).textContent === name
           );
           if (item && item.dataset.expanded === 'true') return true;
           if (item) {
             (item.querySelector('.tree-row') || item).click();
           } else {
             // 目录行根本没渲染 => 根目录被折叠了，先展开根
             const rootItem = document.querySelector('#tree li.tree-item[data-root="true"]');
             const rootRow = rootItem ? rootItem.querySelector('.tree-row') : null;
             if (rootRow) rootRow.click();
           }
           await new Promise((resolve) => setTimeout(resolve, 350));
         }
         return false;
       };
       const renameDir = async (fromName, toName) => {
         if (!(await ensureExpanded(fromName))) return { ok: false, reason: 'not-expanded:' + fromName };
         const row = dirRowByName(fromName);
         if (!row) return { ok: false, reason: 'no-row:' + fromName };
         const rect = row.getBoundingClientRect();
         row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 60, clientY: rect.top + 12 }));
         await new Promise((resolve) => setTimeout(resolve, 300));
         const menu = document.getElementById('context-menu');
         const renameButton = menu ? menu.querySelector('li[data-menu-action="tree:rename"] button') : null;
         if (!renameButton) return { ok: false, reason: 'no-rename-item' };
         renameButton.click();
         let input = null;
         for (let i = 0; i < 20 && !input; i += 1) {
           await new Promise((resolve) => setTimeout(resolve, 150));
           input = document.querySelector('#tree .tree-input');
         }
         if (!input) return { ok: false, reason: 'no-inline-input' };
         input.value = toName;
         input.dispatchEvent(new Event('input', { bubbles: true }));
         input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
         await new Promise((resolve) => setTimeout(resolve, 1200));
         return { ok: true };
       };

       await window.__qm.openPath(${JSON.stringify(subFile)});
       await new Promise((resolve) => setTimeout(resolve, 500));
       const before = window.__qm.getState();

       const step1 = await renameDir('子目录', '子目录-改名');
       const afterRename = window.__qm.getState();
       const oldPath = await window.api.pathInfo(${JSON.stringify(subFile)});

       const step2 = await renameDir('子目录-改名', '子目录');
       const afterRestore = window.__qm.getState();

       return {
         beforePath: before.filePath,
         step1,
         afterPath: afterRename.filePath,
         afterName: afterRename.fileName,
         oldStillExists: Boolean(oldPath && oldPath.exists),
         step2,
         restoredPath: afterRestore.filePath,
       }`
    )
    assert(
      '父目录改名后已打开文档的路径随之迁移',
      renameFlow &&
        renameFlow.beforePath === subFile &&
        Boolean(renameFlow.step1 && renameFlow.step1.ok) &&
        renameFlow.afterPath === path.join(renamedDir, '笔记.md') &&
        renameFlow.afterName === '笔记.md',
      renameFlow
    )
    assert(
      '父目录改名后旧路径已不存在，改回后文档路径复原',
      renameFlow &&
        renameFlow.oldStillExists === false &&
        Boolean(renameFlow.step2 && renameFlow.step2.ok) &&
        renameFlow.restoredPath === subFile,
      renameFlow && { oldStillExists: renameFlow.oldStillExists, restoredPath: renameFlow.restoredPath }
    )
  } catch (err) {
    fail('unexpected', err)
  }

  report.ok = report.assertions.length > 0 && report.assertions.every((item) => item.pass) && report.errors.length === 0
  report.finishedAt = new Date().toISOString()
  const summary = {
    ok: report.ok,
    assertions: `${report.assertions.filter((item) => item.pass).length}/${report.assertions.length}`,
    errors: report.errors,
    screenshots: report.screenshots,
  }
  try {
    await fsp.mkdir(path.dirname(reportPath), { recursive: true })
    await fsp.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8')
  } catch (err) {
    console.error('[e2e] 写入报告失败：', err)
  }
  console.log('[e2e] RESULT ' + JSON.stringify(summary))
  return report
}

/**
 * 关闭软件自动保存验证（main 的 --autosave-test 模式专用）：
 * 打开目标文件 → 追加固定标记 → 触发 win.close()；预期自动保存后应用退出，不出现保存询问。
 * 文件落盘由 scripts/smoke.mjs 在进程退出后校验。
 */
async function runAutoSaveCloseTest({ win, cli }) {
  const marker = 'AUTO_SAVE_CLOSE_CHECK'
  const target = cli.autosaveTest || cli.open || null
  const result = await win.webContents.executeJavaScript(
    `(async () => {
      await window.__qm.ready
      const target = ${JSON.stringify(target)}
      for (let i = 0; i < 50; i += 1) {
        const state = window.__qm.getState()
        if (!target || state.filePath === target) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const state = window.__qm.getState()
      if (target && state.filePath !== target) throw new Error('目标文件未打开：' + state.filePath)
      const editor = document.getElementById('editor')
      editor.focus()
      editor.value = editor.value + '\\n\\n' + ${JSON.stringify(marker)} + '\\n'
      editor.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 700))
      const next = window.__qm.getState()
      return { dirty: next.dirty, filePath: next.filePath }
    })()`,
    true
  )
  if (!result || result.dirty !== true) {
    throw new Error(`编辑后 dirty 预期为 true：${JSON.stringify(result)}`)
  }
  console.log('[autosave-test] 已编辑并触发窗口关闭：', JSON.stringify(result))
  win.close()
}

module.exports = { runE2E, runAutoSaveCloseTest }
