import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, protocol, safeStorage, shell, type MenuItemConstructorOptions } from 'electron'
import { auditLibraryFiles, DiagnosticLog, formatDiagnosticReport, IDENTIFY_IMAGES_MAX, IDENTIFY_TEXT_MAX, Library, LibraryTooNewError, resetDeviceIdentity, resolveLocale, TAG_COLORS, toBibTeX, toRIS, tr, type AnnotationPatch, type NewAnnotation, type PageImage, type PaperMeta, type PaperPatch, type ReadingPosition, type TagColor } from '@flax/core'
import type { ImportNotice, LibrarySnapshot, MenuCommand, SyncConnect } from '../shared/api'
import { createAiContextProvider } from './aiContext'
import { AutoBackupManager, createFileLogSink } from './reliability'
import { Importer } from './importer'
import { createNet } from './net'
import { createHandler, SCHEME, SCHEME_PRIVILEGES } from './protocol'
import { createAppearance } from './appearance'
import { createLanguage } from './language'
import { AiService, importConversationFiles } from './ai/service'
import { AiSettings } from './ai/settings'
import { AppleTranslator } from './ai/apple'
import { copyData, migrateLegacyDataDir, saveDataDir, savedDataDir, targetKind } from './dataLocation'
import { NoteStore } from './notes'
import { Updater, realUpdater } from './updater'
import { FileStore } from './store'
import { SyncService } from './sync'
import { deviceName } from './device'
import { createWebCopies } from './arxivHtml'
import { ConnectorService } from './connectorService'
import { createSearch } from './search'
import { createLocalCrypt, type Crypt } from './localCrypt'

app.setName('Flax')

/** 应用图标（源文件在 brand/，这里是 macOS 网格留边版）。打包后由 .icns 接管，这里主要给开发态的 Dock 和 Windows/Linux 窗口用 */
const iconPath = join(__dirname, '../../resources/icon.png')

// 必须在 ready 之前登记，渲染进程才能用 fetch 读 flax://
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: SCHEME_PRIVILEGES }])

/** 默认的资料文件夹：数据库、PDF、笔记。放在应用数据目录的 Flax/Library，不和 Electron 自己的缓存混在一起。
 *  测试时可以用环境变量 FLAX_DATA_DIR 换到别处 */
const testDataDir = process.env['FLAX_DATA_DIR']
const defaultDataDir = testDataDir ?? join(app.getPath('appData'), 'Flax', 'Library')
/** 记"资料文件夹换到了哪"的地方。测试时跟着 FLAX_DATA_DIR 走，不读真实的记录 */
const configDir = process.env['FLAX_CONFIG_DIR'] ?? (testDataDir ? join(testDataDir, '..', 'config') : join(app.getPath('appData'), 'Flax'))
/** 现在用的资料文件夹：用户在设置里换过就用换过的 */
let dataDir = savedDataDir(configDir) ?? defaultDataDir

/** 改名前的资料在 Paper 文件夹里：用默认位置时先搬过来。出错就报出来，不悄悄打开一个空的资料库 */
function moveLegacyData(): boolean {
  if (testDataDir || dataDir !== defaultDataDir) return true
  try {
    migrateLegacyDataDir(join(app.getPath('appData'), 'Paper'), defaultDataDir)
    return true
  } catch (e) {
    dialog.showErrorBox(
      m('没能搬动资料文件夹', 'Could not move library folder'),
      m(
        `${e instanceof Error ? e.message : String(e)}\n\n原来的资料还在 ${join(app.getPath('appData'), 'Paper')}，没有删除。`,
        `${e instanceof Error ? e.message : String(e)}\n\nYour existing data is still at ${join(app.getPath('appData'), 'Paper')} and was not deleted.`
      )
    )
    return false
  }
}

let win: BrowserWindow | null = null
let updater: Updater | null = null
let appearance!: ReturnType<typeof createAppearance>
let language: ReturnType<typeof createLanguage> | null = null
const m = (zh: string, en: string): string => tr(language ? language.locale() : resolveLocale('system', [app.getLocale()]), zh, en)
let connector: ConnectorService | null = null

// 打包后只开一个 Flax（两个进程同时写一个资料库会出问题；Windows 上点 flax:// 链接也会再启动一个）。
// 开发版不抢这把锁，不然装好的 Flax 开着时开发版就起不来
const secondInstance = app.isPackaged && !app.requestSingleInstanceLock()
if (secondInstance) app.quit()

/** 把窗口拉到最前面；窗口关了（macOS 上应用还在）就重新开一个 */
function bringToFront(): void {
  if (!app.isReady()) return
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  app.focus({ steal: true })
}

// 浏览器插件在 Flax 没开时打开 flax://open 唤起应用。链接里不带任何数据，打开后插件再通过本地服务传论文
if (app.isPackaged && !secondInstance) {
  app.setAsDefaultProtocolClient('flax')
  app.on('second-instance', () => bringToFront())
}
app.on('open-url', (e) => {
  e.preventDefault()
  bringToFront()
})

/** 换过的资料文件夹找不到（比如在没接上的移动硬盘上）：让用户接上再试、另选一个，或者退出。不悄悄换成空的资料库 */
async function findDataDir(): Promise<boolean> {
  // 默认位置第一次用时还不存在，后面会建好；只有换过的位置找不到才问
  while (dataDir !== defaultDataDir && !existsSync(dataDir)) {
    // 还没有窗口，提示框要自己到最前面，不然会被别的应用挡住
    app.focus({ steal: true })
    const r = await dialog.showMessageBox({
      type: 'warning',
      message: m('找不到资料文件夹', 'Library folder not found'),
      detail: m(
        `${dataDir}\n\n如果它在移动硬盘或网络位置上，接上后点"再试一次"。也可以选另一个 ${app.name} 资料文件夹。`,
        `${dataDir}\n\nIf it is on an external drive or network volume, reconnect it and click "Try Again", or pick another ${app.name} library folder.`
      ),
      buttons: [m('再试一次', 'Try Again'), m('选择文件夹…', 'Choose Folder…'), m('退出', 'Quit')],
      defaultId: 0,
      cancelId: 2
    })
    if (r.response === 2) return false
    if (r.response === 1) {
      const pick = await dialog.showOpenDialog({ title: m(`选择 ${app.name} 资料文件夹`, `Select ${app.name} Library Folder`), buttonLabel: m('用这个文件夹', 'Use This Folder'), properties: ['openDirectory'] })
      const dir = pick.filePaths[0]
      if (pick.canceled || !dir) continue
      if (!existsSync(join(dir, 'library.sqlite'))) {
        await dialog.showMessageBox({ type: 'info', message: m('这个文件夹不是 Flax 资料文件夹', 'Not a Flax library folder'), detail: m('里面没有 library.sqlite。', 'library.sqlite was not found in this folder.') })
        continue
      }
      dataDir = dir
      saveDataDir(configDir, dir, defaultDataDir)
    }
  }
  return true
}

const isMac = process.platform === 'darwin'

/** 窗口底色，和 Windows 右上角窗口按钮的底色、图标色，跟着浅色 / 深色走（和 tokens.css 的 --bg、--text 一致） */
function overlay(): { color: string; symbolColor: string; height: number } {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#121212', symbolColor: '#E6E6E6', height: 36 }
    : { color: '#FFFFFF', symbolColor: '#1F1F1F', height: 36 }
}

/**
 * 能不能用系统钥匙串加密。macOS 上 isEncryptionAvailable() 本身就要读钥匙串里的密钥，
 * 应用更新后第一次读会弹窗要电脑密码，所以只为了"能不能用"不去问：macOS 和 Windows 总是有，只有 Linux 要看有没有装密钥服务
 */
const keychainAvailable = (): boolean => process.platform !== 'linux' || safeStorage.isEncryptionAvailable()

let crypt: Crypt | null = null
let diagLog: DiagnosticLog | null = null
/** 加密 API Key 和同步密码。Windows、Linux 用系统的（safeStorage）；macOS 用存在本机的密钥，
 *  不然每次更新都要输电脑密码（为什么见 localCrypt.ts），以前用钥匙串加密的读到时换过来 */
function secrets(): Crypt {
  if (crypt) return crypt
  const keychain: Crypt = {
    available: keychainAvailable,
    encrypt: (t) => safeStorage.encryptString(t),
    decrypt: (b) => safeStorage.decryptString(b)
  }
  crypt = process.platform === 'darwin' ? createLocalCrypt(join(app.getPath('userData'), 'secret.key'), keychain) : keychain
  return crypt
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: '文献库',
    icon: iconPath,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } }
      // Windows / Linux：去掉系统标题栏，右上角留系统自己的最小化、最大化、关闭按钮
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: overlay() }),
    // 窗口底色跟页面的 --bg 一样，不能透明：网页还没画完的地方（比如刚切到网页版时）会露出底色，
    // 透明的话就透出窗口后面的东西，深色外观下一条浅色横条
    backgroundColor: overlay().color,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  // 万一 ready-to-show 没来（启动时被系统弹窗挡住之类），过一会儿照样显示，不留一个看不见的窗口
  const shown = win
  setTimeout(() => {
    if (!shown.isDestroyed() && !shown.isVisible()) shown.show()
  }, 4000)
  win.on('closed', () => (win = null))
  // 外部链接用系统浏览器打开，不在应用里导航
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', (_e, details) => {
    diagLog?.error('app', 'renderer process gone', { reason: details.reason, exitCode: details.exitCode })
  })
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function setup(): void {
  const log = (diagLog ??= new DiagnosticLog({ sink: createFileLogSink(join(app.getPath('userData'), 'logs')) }))
  const db = new DatabaseSync(join(dataDir, 'library.sqlite'))
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  const library = new Library(db)
  const autoBackup = new AutoBackupManager({
    db,
    dataDir,
    backupRoot: join(app.getPath('userData'), 'auto-backups'),
    log
  })
  setTimeout(() => void autoBackup.maybeRun().catch(() => {}), 15_000).unref()
  const store = new FileStore(dataDir)
  const send = (channel: string, payload?: unknown) => win?.webContents.send(channel, payload)
  const importer = new Importer({
    library,
    store,
    ...createNet((url, init) => net.fetch(String(url), init)),
    onChanged: () => send('library:changed'),
    onNotice: (n: ImportNotice) => send('library:notice', n)
  })
  const changed = () => send('library:changed')
  let sync: SyncService | null = null
  const webCopy = createWebCopies({
    cacheRoot: join(app.getPath('userData'), 'arxiv-html'),
    store,
    library,
    fetchSynced: (hash) => sync?.download(hash) ?? Promise.resolve(false),
    fetchImpl: (url, init) => net.fetch(url, init)
  })
  protocol.handle(SCHEME, createHandler({
    fetchMissing: (hash) => sync?.download(hash) ?? Promise.resolve(false),
    fileFor: (hash) => {
      try {
        return library.findDuplicate({ hash }) ? store.pathFor(hash) : null
      } catch {
        return null
      }
    }
  }))

  const str = (v: unknown, name: string): string => {
    if (typeof v !== 'string') throw new Error(`${name} must be a string`)
    return v
  }
  const mainFile = (id: string) => {
    const p = library.getPaper(id)
    const f = p?.files.find((x) => x.role === 'main') ?? p?.files[0]
    return f ? store.pathFor(f.hash) : null
  }
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, (e, ...args) => {
      // 只接受自己窗口的请求
      if (e.sender !== win?.webContents) throw new Error('unknown sender')
      // 改了东西的话，同步过几秒会传上去（只查本地数据库，不联网）
      sync?.poke()
      return fn(...args)
    })

  handle('app:appearance', () => appearance.get())
  handle('app:setAppearance', (v) => appearance.set(v))
  handle('app:language', () => language!.get())
  handle('app:locale', () => language!.locale())
  handle('app:setLanguage', (v) => language!.set(v))
  handle('app:info', () => ({ version: app.getVersion(), dataDir }))
  handle('app:updateState', () => updater?.get() ?? { kind: 'idle' })
  handle('app:checkUpdate', () => updater?.check(true) ?? { kind: 'dev', manual: true })
  handle('app:installUpdate', () => updater?.install())
  handle('app:showData', () => void shell.openPath(dataDir))
  // Windows 没有菜单栏：侧栏左上角的按钮弹出同一份菜单
  handle('app:popupMenu', (x, y) => {
    if (win) Menu.getApplicationMenu()?.popup({ window: win, x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) })
  })
  // 换资料文件夹：选一个空文件夹就把资料搬过去（拷完原来的移到废纸篓），选一个已有的 Flax 资料文件夹就改用它（原来的不动）。然后重启
  handle('app:moveData', async () => {
    if (!win) return false
    const r = await dialog.showOpenDialog(win, { title: m('选择新的资料文件夹', 'Choose New Library Folder'), message: m('选一个空文件夹把资料搬过去，或者选一个已有的 Flax 资料文件夹', 'Select an empty folder to move data into, or an existing Flax library folder'), buttonLabel: m('用这个文件夹', 'Use This Folder'), properties: ['openDirectory', 'createDirectory'] })
    const target = r.filePaths[0]
    if (r.canceled || !target) return false
    const kind = targetKind(dataDir, target)
    if (kind === 'same') return false
    if (kind === 'inside') throw new Error(m('不能放在现在的资料文件夹里面。', 'Cannot place inside the current library folder.'))
    if (kind === 'other') throw new Error(m('这个文件夹里已经有别的文件。请选一个空文件夹（可以在选择窗口里新建），或者一个已有的 Flax 资料文件夹。', 'This folder already contains other files. Choose an empty folder or an existing Flax library folder.'))
    const move = kind === 'empty'
    const bin = process.platform === 'darwin' ? m('废纸篓', 'Trash') : m('回收站', 'Recycle Bin')
    const ok = await dialog.showMessageBox(win, {
      type: 'question',
      message: move ? m('把资料搬到这个文件夹？', 'Move library to this folder?') : m('改用这个文件夹里的资料库？', 'Switch to the library in this folder?'),
      detail: move
        ? m(`论文、批注、笔记和设置会拷到：\n${target}\n\n拷好后原来的文件夹移到${bin}，${app.name} 会重新打开。`, `Papers, annotations, notes, and settings will be copied to:\n${target}\n\nAfter copying, the old folder will be moved to ${bin} and ${app.name} will relaunch.`)
        : m(`那里已经有一个 ${app.name} 资料库，切换后打开的是它。现在的资料留在原处，不会改动：\n${dataDir}\n\n${app.name} 会重新打开。`, `An existing ${app.name} library was found there and will be opened instead. Current data stays untouched at:\n${dataDir}\n\n${app.name} will relaunch.`),
      buttons: [move ? m('搬过去', 'Move') : m('改用它', 'Switch'), m('取消', 'Cancel')],
      defaultId: 0,
      cancelId: 1
    })
    if (ok.response !== 0) return false
    if (move) {
      // 先把 WAL 里的内容写回数据库再关掉，拷过去的是完整的一份
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.close()
      try {
        await copyData(dataDir, target)
      } catch (e) {
        // 拷失败：原来的资料没动，重新打开还用原来的
        await dialog.showMessageBox(win, { type: 'error', message: m('搬资料失败', 'Failed to move library'), detail: m(`${e instanceof Error ? e.message : String(e)}\n\n原来的资料没有改动。${app.name} 会重新打开。`, `${e instanceof Error ? e.message : String(e)}\n\nOriginal data was not modified. ${app.name} will relaunch.`) })
        app.relaunch()
        app.exit(0)
        return false
      }
      saveDataDir(configDir, target, defaultDataDir)
      await shell.trashItem(dataDir).catch((e: unknown) => console.error('trash old data dir:', e))
    } else {
      saveDataDir(configDir, target, defaultDataDir)
    }
    app.relaunch()
    app.exit(0)
    return true
  })
  // 从备份恢复：现在的资料先整体挪到资料文件夹旁边的"恢复前"文件夹（不删任何东西），再把备份拷进来，然后重启
  handle('app:restore', async () => {
    if (!win) return false
    const r = await dialog.showOpenDialog(win, { title: m('选择一个 Flax 备份文件夹', 'Select a Flax Backup Folder'), buttonLabel: m('从这个备份恢复', 'Restore from Backup'), properties: ['openDirectory'] })
    const src = r.filePaths[0]
    if (r.canceled || !src) return false
    if (!existsSync(join(src, 'library.sqlite'))) throw new Error(m('这个文件夹不是 Flax 的备份：里面没有 library.sqlite。', 'This folder is not a Flax backup: library.sqlite is missing.'))
    if (src === dataDir) throw new Error(m('这就是现在用的资料文件夹。', 'This is already the active library folder.'))
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const aside = `${dataDir} ${m('恢复前', 'before-restore')} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    const ok = await dialog.showMessageBox(win, {
      type: 'warning',
      message: m('用这个备份替换现在的资料库？', 'Replace current library with this backup?'),
      detail: m(
        `现在的论文、批注和笔记会先挪到旁边的文件夹，不会删除：\n${aside}\n\n恢复后 ${app.name} 会重新打开。API Key 保留现在的。${sync?.enabled ? '\n\n同步开着：恢复回来的内容会同步到其他设备，盖掉备份之后在那些设备上做的修改。' : ''}`,
        `Current papers, annotations, and notes will be moved aside (not deleted) to:\n${aside}\n\n${app.name} will relaunch after restore. API keys remain unchanged.${sync?.enabled ? '\n\nSync is enabled: restored data will sync to other devices and overwrite edits made after the backup.' : ''}`
      ),
      buttons: [m('恢复', 'Restore'), m('取消', 'Cancel')],
      defaultId: 1,
      cancelId: 1
    })
    if (ok.response !== 0) return false
    // ai/conversations：0.1.4 以前的备份里对话还是文件，恢复后启动时读进数据库
    const items = ['library.sqlite', 'library.sqlite-wal', 'library.sqlite-shm', 'files', 'notes', 'prefs.json', join('ai', 'conversations'), join('ai', 'settings.json')]
    sync?.stop()
    db.close()
    const had = items.filter((name) => existsSync(join(dataDir, name)))
    const moved: string[] = []
    try {
      await mkdir(join(aside, 'ai'), { recursive: true })
      for (const name of had) {
        await rename(join(dataDir, name), join(aside, name))
        moved.push(name)
      }
      for (const name of items) if (existsSync(join(src, name))) await cp(join(src, name), join(dataDir, name), { recursive: true })
      // 备份里的数据库带着原来那台设备的 id 和同步进度：清掉，当成一台新设备；恢复回来的内容算现在改的
      const restored = new DatabaseSync(join(dataDir, 'library.sqlite'))
      try {
        resetDeviceIdentity(restored, Date.now())
      } finally {
        restored.close()
      }
    } catch (e) {
      // 中途出错：把拷了一半的删掉（只删拷进来的，原来的那些已经挪到旁边了），再把原来的挪回来
      for (const name of items) if (moved.includes(name) || !had.includes(name)) await rm(join(dataDir, name), { recursive: true, force: true }).catch(() => {})
      for (const name of moved) await rename(join(aside, name), join(dataDir, name)).catch((err: unknown) => console.error('restore rollback:', err))
      await dialog.showMessageBox(win, { type: 'error', message: m('恢复失败', 'Restore failed'), detail: m(`${e instanceof Error ? e.message : String(e)}\n\n现在的资料没有改动。${app.name} 会重新打开。`, `${e instanceof Error ? e.message : String(e)}\n\nCurrent data was not modified. ${app.name} will relaunch.`) })
      app.relaunch()
      app.exit(0)
      return false
    }
    app.relaunch()
    app.exit(0)
    return true
  })
  // 备份：数据库用 VACUUM INTO 拷一份一致的快照（AI 对话也在里面），再复制 PDF、笔记和偏好；Key 是本机加密的，不备份
  handle('app:backup', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { title: m('选择备份放在哪里', 'Choose Backup Destination'), buttonLabel: m('备份到这里', 'Back Up Here'), properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const target = join(r.filePaths[0], `${app.name} ${m('备份', 'Backup')} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`)
    if (existsSync(target)) throw new Error(m('那里已经有一个同名的备份了，过一分钟再试。', 'A backup with that name already exists there. Try again in a minute.'))
    await mkdir(target, { recursive: true })
    db.exec(`VACUUM INTO '${join(target, 'library.sqlite').replace(/'/g, "''")}'`)
    // 备份不带这台设备的 id 和同步进度：恢复到哪台电脑上都是一台新设备，不会和这台抢同一个名字
    const copy = new DatabaseSync(join(target, 'library.sqlite'))
    try {
      resetDeviceIdentity(copy)
    } finally {
      copy.close()
    }
    for (const name of ['files', 'notes', 'prefs.json', join('ai', 'settings.json')]) {
      const from = join(dataDir, name)
      if (existsSync(from)) await cp(from, join(target, name), { recursive: true })
    }
    return target
  })

  handle('library:snapshot', (): LibrarySnapshot => ({
    papers: library.listPapers(),
    trash: library.listTrash(),
    folders: library.listFolders(),
    tags: library.listTags(),
    annotationCounts: library.annotationCounts(),
    terms: library.listTerms(),
    importing: importer.importingIds(),
    downloading: importer.downloadingIds()
  }))
  handle('library:importPaths', (paths) => {
    if (!Array.isArray(paths)) throw new Error('paths must be an array')
    return importer.importPaths(paths.map((p) => str(p, 'path')))
  })
  handle('library:pickAndImport', async () => {
    if (!win) return
    const r = await dialog.showOpenDialog(win, { title: m('选择 PDF', 'Select PDFs'), properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!r.canceled) await importer.importPaths(r.filePaths)
  })
  // 从 Zotero 等导入：读 BibTeX，PDF 按 file 字段一起导进来
  handle('library:importBibTeX', async () => {
    if (!win) return
    const r = await dialog.showOpenDialog(win, { title: m('选择 BibTeX 文件', 'Select BibTeX File'), message: m('在 Zotero 里：文件 › 导出文献库…，格式选 BibTeX，勾选"导出文件"', 'In Zotero: File › Export Library…, choose BibTeX and check "Export Files"'), properties: ['openFile'], filters: [{ name: 'BibTeX', extensions: ['bib', 'bibtex', 'txt'] }] })
    if (r.canceled || !r.filePaths[0]) return
    const result = await importer.importBibTeX(readFileSync(r.filePaths[0], 'utf8'))
    send('library:notice', { kind: 'bib_done', ...result } satisfies ImportNotice)
  })
  // 导出参考文献：ids 为空就是全部
  handle('library:exportCitations', async (ids, format) => {
    if (!win) return false
    const want = Array.isArray(ids) && ids.length ? new Set(ids.map((x) => str(x, 'id'))) : null
    const papers = library.listPapers().filter((p) => !want || want.has(p.id))
    if (!papers.length) return false
    const ris = format === 'ris'
    const r = await dialog.showSaveDialog(win, { title: m('导出参考文献', 'Export Citations'), defaultPath: `${papers.length === 1 ? papers[0]!.title.slice(0, 60).replace(/[/\\:*?"<>|]/g, ' ') : m('Flax 文献', 'Flax Library')}.${ris ? 'ris' : 'bib'}`, filters: [ris ? { name: 'RIS', extensions: ['ris'] } : { name: 'BibTeX', extensions: ['bib'] }] })
    if (r.canceled || !r.filePath) return false
    writeFileSync(r.filePath, ris ? toRIS(papers) : toBibTeX(papers))
    return true
  })
  handle('library:addFromText', (text) => importer.addFromText(str(text, 'text')))
  handle('library:update', (id, patch) => {
    library.updatePaper(str(id, 'id'), patch as PaperPatch)
    changed()
  })
  handle('library:remove', (id) => {
    library.removePaper(str(id, 'id'))
    changed()
  })
  handle('library:restore', (id) => {
    library.restorePaper(str(id, 'id'))
    changed()
  })
  // 永久删除后没人用的 PDF：本机那份移到系统废纸篓（还能找回来），云端那份删掉
  const cleanFiles = async () => {
    for (const hash of library.takeOrphanFiles()) {
      const path = store.pathFor(hash)
      if (existsSync(path)) await shell.trashItem(path).catch((e: unknown) => console.error('trash pdf:', e))
      await sync?.deleteRemoteFile(hash)
    }
  }
  handle('library:purge', async (ids) => {
    if (!win || !Array.isArray(ids)) return false
    const trash = library.listTrash()
    const want = ids.length ? trash.filter((p) => ids.includes(p.id)) : trash
    if (!want.length) return false
    const bin = process.platform === 'darwin' ? m('废纸篓', 'Trash') : m('回收站', 'Recycle Bin')
    const ok = await dialog.showMessageBox(win, {
      type: 'warning',
      message: want.length === 1 ? m(`永久删除"${want[0]!.title}"？`, `Permanently delete "${want[0]!.title}"?`) : m(`永久删除这 ${want.length} 篇论文？`, `Permanently delete ${want.length} papers?`),
      detail: m(`论文的信息和批注在所有设备上都会删除，不能恢复。PDF 文件会移到系统的${bin}。写过的笔记不受影响。`, `Paper metadata and annotations will be deleted across all devices and cannot be undone. PDF files will be moved to ${bin}. Existing notes are not affected.`),
      buttons: [m('永久删除', 'Delete Permanently'), m('取消', 'Cancel')],
      defaultId: 1,
      cancelId: 1
    })
    if (ok.response !== 0) return false
    for (const p of want) library.purgePaper(p.id)
    changed()
    await cleanFiles()
    return true
  })
  handle('library:retryLookup', (id) => importer.retry(str(id, 'id')))
  handle('library:downloadPdf', (id) => importer.startDownload(str(id, 'id')))
  handle('library:searchCandidates', (id) => importer.candidates(str(id, 'id')))
  handle('library:applyCandidate', (id, meta) => importer.applyCandidate(str(id, 'id'), meta as PaperMeta))
  handle('library:resolveDuplicate', (token, action) => importer.resolveDuplicate(str(token, 'token'), action === 'add_version' ? 'add_version' : 'skip'))
  handle('library:openFile', async (id) => {
    const p = mainFile(str(id, 'id'))
    if (p) await shell.openPath(p)
  })
  handle('library:fileMissing', async (id) => {
    const p = mainFile(str(id, 'id'))
    if (!p) return true
    if (existsSync(p)) return false
    // 在别的设备上加的论文：先从同步下载
    const hash = p.split(/[\\/]/).pop()!.replace(/\.pdf$/, '')
    return !(await (sync?.download(hash) ?? Promise.resolve(false)).catch(() => false))
  })
  handle('library:relink', async (id) => {
    if (!win) return 'cancel'
    const r = await dialog.showOpenDialog(win, { title: m('重新选择这篇论文的 PDF', 'Relink PDF for This Paper'), properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (r.canceled || !r.filePaths[0]) return 'cancel'
    return importer.relink(str(id, 'id'), r.filePaths[0])
  })
  // 进入阅读器：记打开时间。打开看一眼不算"在读"，阅读器里真读了一会儿才改（见 Reader 的 startedReading）
  handle('library:markOpened', (id) => {
    const p = library.getPaper(str(id, 'id'))
    if (!p) return
    library.updatePaper(p.id, { lastOpenedAt: new Date().toISOString() })
    changed()
  })
  // 阅读位置滚动时频繁保存，不通知界面刷新
  // 关阅读器时最后存一次（final），这时才通知界面刷新
  // 读到第几页也记进会同步的 positions，但隔两分钟才记一次（关阅读器时一定记），免得读着读着每翻一页都同步一次
  const shared = new Map<string, number>()
  handle('library:savePosition', (id, pos, final) => {
    const p = pos as ReadingPosition
    if (!p || typeof p.page !== 'number' || typeof p.fileHash !== 'string') throw new Error('bad position')
    const pid = str(id, 'id')
    if (!library.getPaper(pid)) return
    const share = final === true || Date.now() - (shared.get(pid) ?? 0) > 120_000
    if (share) shared.set(pid, Date.now())
    library.savePosition(pid, p, share ? deviceName() : undefined)
    if (final === true) changed()
  })
  handle('library:positionElsewhere', (id) => library.positionElsewhere(str(id, 'id')))
  handle('library:annotations', (id) => library.listAnnotations(str(id, 'id')))
  handle('library:addAnnotation', (a) => {
    const n = a as NewAnnotation
    if (!n || !library.getPaper(str(n.paperId, 'paperId'))) throw new Error('paper not found')
    const r = library.addAnnotation(n)
    changed()
    return r
  })
  handle('library:updateAnnotation', (id, patch) => library.updateAnnotation(str(id, 'id'), patch as AnnotationPatch))
  handle('library:removeAnnotation', (id) => {
    library.removeAnnotation(str(id, 'id'))
    changed()
  })
  handle('library:restoreAnnotation', (id) => {
    library.restoreAnnotation(str(id, 'id'))
    changed()
  })
  handle('library:annotation', (id) => library.getAnnotation(str(id, 'id')))

  // —— 笔记：notes/ 目录里的 .md 文件 ——
  const notes = new NoteStore(join(dataDir, 'notes'), { trash: (p) => shell.trashItem(p) })
  const notesChanged = () => send('notes:changed')
  notes.watch(notesChanged)
  app.on('before-quit', () => notes.close())

  // —— 同步：设置和密钥存在资料文件夹的 sync/ 里，密钥加密存（见 secrets()）——
  sync = new SyncService({
    dataDir,
    db,
    library,
    notes,
    files: store,
    crypt: secrets(),
    fetch: (url, init) => net.fetch(url, init as RequestInit),
    onStatus: (st) => send('sync:status', st),
    onLog: (e) => log.record(e.level, 'sync', e.msg, e.data),
    onReceived: () => {
      // 别的设备永久删除了论文：这台上那些 PDF 也清掉
      void cleanFiles()
      notes.scan()
      changed()
      notesChanged()
    }
  })
  const syncSvc = sync
  const conn = (v: unknown): SyncConnect => {
    const o = (v ?? {}) as Record<string, unknown>
    if (o['kind'] === 'folder') return { kind: 'folder', path: str(o['path'], 'path') }
    if (o['kind'] !== 'webdav') throw new Error('bad sync kind')
    return {
      kind: 'webdav',
      url: str(o['url'] ?? '', 'url'),
      username: str(o['username'], 'username'),
      ...(typeof o['password'] === 'string' && o['password'] ? { password: o['password'] } : {}),
      ...(typeof o['folder'] === 'string' ? { folder: o['folder'] } : {})
    }
  }
  handle('sync:status', () => syncSvc.get())
  handle('sync:probe', (c) => syncSvc.probe(conn(c)))
  handle('sync:connect', (c, pw) => syncSvc.connect(conn(c), pw === null ? null : pw === undefined ? undefined : str(pw, 'password')))
  handle('sync:disconnect', () => syncSvc.disconnect())
  handle('sync:syncNow', () => syncSvc.syncNow())
  handle('sync:inspect', () => syncSvc.inspect())
  handle('sync:reconcile', () => syncSvc.reconcile())
  handle('sync:pickFolder', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { title: m('选择同步文件夹', 'Choose Sync Folder'), message: m('比如 Dropbox、OneDrive 或 iCloud 云盘里的一个文件夹。Flax 会在里面建一个 Flax 文件夹。', 'For example a folder inside Dropbox, OneDrive, or iCloud Drive. Flax will create a Flax subfolder inside it.'), buttonLabel: m('用这个文件夹', 'Use This Folder'), properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  app.on('browser-window-focus', () => syncSvc.focused())
  app.on('browser-window-blur', () => syncSvc.blurred())
  app.on('before-quit', () => syncSvc.stop())
  syncSvc.start()
  // 全文搜索：索引放在应用自己的文件夹里（能随时重建），坏了就删掉重来
  const searchDb = (() => {
    const file = join(app.getPath('userData'), 'search.sqlite')
    try {
      return new DatabaseSync(file)
    } catch (e) {
      console.error('search index:', e)
      rmSync(file, { force: true })
      return new DatabaseSync(file)
    }
  })()
  searchDb.exec('PRAGMA journal_mode = WAL;')
  const search = createSearch({ db: searchDb, library, pathFor: (h) => store.pathFor(h), notes })
  search.prune()
  handle('search:pending', () => search.pending())
  handle('search:put', (hash, pages) => search.put(str(hash, 'hash'), pages))
  handle('search:query', (q) => search.query(str(q, 'query')))
  handle('diagnostics:summary', () => ({
    fileAudit: auditLibraryFiles(library, (h) => existsSync(store.pathFor(h))),
    autoBackup: autoBackup.latest(),
    recentLogs: log.recent(80)
  }))
  handle('diagnostics:backup', () => autoBackup.runNow())
  handle('diagnostics:export', async () => {
    const fileAudit = auditLibraryFiles(library, (h) => existsSync(store.pathFor(h)))
    const syncSt = syncSvc.get()
    const health = syncSvc.enabled ? await syncSvc.inspect().catch(() => null) : null
    const counts = Object.values(library.annotationCounts()).reduce((a, b) => a + b, 0)
    const text = formatDiagnosticReport({
      version: app.getVersion(),
      platform: `${process.platform} (${process.arch})`,
      dataDir,
      library: {
        papers: library.listPapers().length,
        trash: library.listTrash().length,
        folders: library.listFolders().length,
        annotations: counts,
        indexedFiles: search.indexedCount()
      },
      sync: {
        state: syncSt.state,
        encrypted: syncSt.encrypted,
        ...(syncSt.lastSync ? { lastSync: syncSt.lastSync } : {}),
        ...(syncSt.error ? { error: syncSt.error } : {}),
        ...(syncSt.config ? { kind: syncSt.config.kind, endpoint: syncSt.config.kind === 'webdav' ? syncSt.config.url : syncSt.config.path } : {})
      },
      health,
      fileAudit,
      autoBackup: autoBackup.latest(),
      logs: log.recent(200)
    })
    if (!win) return { savedPath: null, text }
    const pick = await dialog.showSaveDialog(win, {
      title: m('导出诊断报告', 'Export Diagnostic Report'),
      defaultPath: `flax-diagnostics-${new Date().toISOString().slice(0, 10)}.md`,
      filters: [{ name: m('Markdown / 文本', 'Markdown / Text'), extensions: ['md', 'txt'] }]
    })
    if (pick.canceled || !pick.filePath) return { savedPath: null, text }
    writeFileSync(pick.filePath, text, 'utf8')
    return { savedPath: pick.filePath, text }
  })
  app.on('before-quit', () => searchDb.close())

  handle('notes:list', () => notes.list())
  handle('notes:read', (id) => notes.read(str(id, 'id')))
  handle('notes:create', (opts) => {
    const o = (opts ?? {}) as { title?: unknown; paperId?: unknown; body?: unknown }
    const paperId = typeof o.paperId === 'string' ? o.paperId : undefined
    const title = typeof o.title === 'string' ? o.title : paperId ? library.getPaper(paperId)?.title : undefined
    const note = notes.create({ title, paperId, body: typeof o.body === 'string' ? o.body : '' })
    notesChanged()
    return note
  })
  handle('notes:save', (id, body) => {
    const note = notes.save(str(id, 'id'), typeof body === 'string' ? body : '')
    notesChanged()
    return note
  })
  handle('notes:rename', (id, title) => {
    const note = notes.rename(str(id, 'id'), str(title, 'title'))
    notesChanged()
    return note
  })
  handle('notes:remove', async (id) => {
    await notes.remove(str(id, 'id'))
    notesChanged()
  })
  handle('notes:showInFinder', (id) => {
    const n = notes.read(str(id, 'id'))
    if (n) shell.showItemInFolder(join(notes.dir, `${n.note.title}.md`))
  })

  // —— AI：Key 加密存（见 secrets()）；请求走 Electron 的网络栈（跟随系统代理）——
  const aiDir = join(dataDir, 'ai')
  // macOS 自带翻译的小助手：打包后放在 Resources/bin，开发时用 native/out 里编好的
  const apple = new AppleTranslator(app.isPackaged ? join(process.resourcesPath, 'bin', 'flax-translate') : join(app.getAppPath(), 'native', 'out', 'flax-translate'))
  app.on('will-quit', () => apple.stop())
  // 以前存成文件的对话读进数据库（只有第一次启动新版本时有事做）
  const conversations = library.conversations()
  importConversationFiles(aiDir, conversations)
  const ai = new AiService({
    apple,
    conversations,
    settings: new AiSettings(aiDir, secrets()),
    contextFor: createAiContextProvider({ library, searchDb: search, notes }),
    emit: (e) => send('ai:event', e),
    onStatus: (st) => send('ai:status', st),
    fetch: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init)
  })
  void ai.checkApple()
  // 用户点了"用 AI 识别"：渲染进程把前几页的文字或图片传过来，这里只转给 AI，不自己去读别的
  handle('library:identifyWithAi', async (id, input) => {
    const paperId = str(id, 'id')
    const raw = (input ?? {}) as { text?: unknown; images?: unknown }
    const images = (Array.isArray(raw.images) ? raw.images : [])
      .filter((im): im is PageImage => !!im && typeof im === 'object' && (im.mime === 'image/jpeg' || im.mime === 'image/png') && typeof im.base64 === 'string' && im.base64.length < 4_000_000)
      .slice(0, IDENTIFY_IMAGES_MAX)
    const r = await ai.identify({ ...(typeof raw.text === 'string' ? { text: raw.text.slice(0, IDENTIFY_TEXT_MAX) } : {}), images })
    if (!r.ok) return r
    await importer.applyIdentified(paperId, r.meta)
    return { ok: true }
  })
  handle('ai:status', () => ai.status())
  handle('ai:saveService', (service, key) => ai.saveService(service, key === null ? null : typeof key === 'string' ? key : undefined))
  handle('ai:removeService', (id) => ai.removeService(str(id, 'id')))
  handle('ai:models', (id, refresh) => ai.models(str(id, 'id'), refresh === true))
  handle('ai:select', (sel) => ai.select(sel))
  handle('ai:setEffort', (e) => ai.setEffort(e))
  handle('ai:conversation', (paperId, id) => ai.conversation(str(paperId, 'paperId'), typeof id === 'string' ? id : undefined))
  handle('ai:conversations', (paperId) => ai.conversations(str(paperId, 'paperId')))
  handle('ai:newConversation', (paperId) => ai.newConversation(str(paperId, 'paperId')))
  handle('ai:openConversation', (paperId, id) => ai.openConversation(str(paperId, 'paperId'), str(id, 'id')))
  handle('ai:renameConversation', (paperId, id, title) => ai.renameConversation(str(paperId, 'paperId'), str(id, 'id'), str(title, 'title')))
  handle('ai:deleteConversation', (paperId, id) => ai.deleteConversation(str(paperId, 'paperId'), str(id, 'id')))
  handle('ai:ask', (paperId, question, quote) => ai.ask(str(paperId, 'paperId'), str(question, 'question'), typeof quote === 'string' ? quote : undefined))
  handle('ai:translate', (text) => {
    const t = str(text, 'text')
    return ai.translate(t, library.termsIn(t).map(({ term, translation }) => ({ term, translation })))
  })
  handle('ai:setTranslateEngine', (e) => ai.setTranslateEngine(e))
  handle('ai:saveTranslateAccount', (a, secret) => ai.saveTranslateAccount(a, secret === null ? null : typeof secret === 'string' ? secret : undefined))
  handle('ai:testTranslate', (e) => ai.testTranslate(e))
  handle('ai:checkAppleTranslate', () => ai.checkApple())
  // 系统设置 › 通用 › 语言与地区（翻译语言在这一页的最下面）
  handle('ai:openTranslateLanguages', () => shell.openExternal('x-apple.systempreferences:com.apple.Localization-Settings.extension'))
  handle('ai:cancel', (requestId) => ai.cancel(str(requestId, 'requestId')))

  // —— 浏览器插件：本地连接服务（docs/12-浏览器插件.md）——
  const showPaper = (id: string): boolean => {
    if (!library.getPaper(id)) return false
    bringToFront()
    const deliver = () => win?.webContents.send('app:showPaper', id)
    if (win?.webContents.isLoading()) win.webContents.once('did-finish-load', deliver)
    else deliver()
    return true
  }
  // 通知对象要留着，不然被回收以后点了没反应
  const shown = new Set<Notification>()
  connector = new ConnectorService({
    configDir,
    deps: {
      version: app.getVersion(),
      findPage: (p) => importer.findPage(p),
      addFromPage: (p) => importer.addFromPage(p),
      addPdfData: (data, name, paperId) => importer.addPdfData(data, name, paperId),
      findOpenPdf: (id) => importer.findOpenPdf(id),
      saveTargets: () => importer.saveTargets(),
      updateSaved: (id, patch) => importer.updateSaved(id, patch),
      open: showPaper
    },
    notify: (title, body, onClick) => {
      if (!Notification.isSupported()) return
      const n = new Notification({ title, body, silent: true })
      shown.add(n)
      n.on('click', () => (shown.delete(n), onClick()))
      n.on('close', () => shown.delete(n))
      n.show()
    },
    onState: (st) => send('connector:state', st)
  })
  connector.start()
  app.on('will-quit', () => connector?.stop())
  handle('connector:status', () => ({ settings: connector!.settings(), state: connector!.state() }))
  handle('connector:set', (patch) => connector!.set((patch ?? {}) as { enabled?: unknown; port?: unknown }))

  handle('library:webCopy', async (paperId, id, version) => {
    const r = await webCopy(str(paperId, 'paperId'), str(id, 'id'), version === null || version === undefined ? null : str(version, 'version'))
    // 新存了一份的话（下载要一阵），记录和文件要传上去
    if (r.ok) sync?.poke()
    return r
  })
  handle('library:showInFinder', (id) => {
    const p = mainFile(str(id, 'id'))
    if (p) shell.showItemInFolder(p)
  })
  handle('library:createFolder', (name) => {
    const f = library.createFolder(str(name, 'name'))
    changed()
    return f
  })
  handle('library:renameFolder', (id, name) => {
    library.renameFolder(str(id, 'id'), str(name, 'name'))
    changed()
  })
  handle('library:removeFolder', (id) => {
    library.removeFolder(str(id, 'id'))
    changed()
  })
  handle('library:renameTag', (from, to) => {
    library.renameTag(str(from, 'from'), str(to, 'to'))
    changed()
  })
  handle('library:setTagColor', (tag, color) => {
    if (color !== null && !TAG_COLORS.includes(color as TagColor)) throw new Error('bad color')
    library.setTagColor(str(tag, 'tag'), color as TagColor | null)
    changed()
  })
  handle('library:addTerm', (t) => {
    const o = (t ?? {}) as Record<string, unknown>
    const term = library.addTerm({ term: str(o['term'], 'term'), translation: str(o['translation'], 'translation'), note: typeof o['note'] === 'string' ? o['note'] : undefined, paperId: typeof o['paperId'] === 'string' ? o['paperId'] : undefined })
    changed()
    return term
  })
  handle('library:updateTerm', (id, patch) => {
    const o = (patch ?? {}) as Record<string, unknown>
    const pick = (k: string) => (typeof o[k] === 'string' ? { [k]: o[k] as string } : {})
    const term = library.updateTerm(str(id, 'id'), { ...pick('term'), ...pick('translation'), ...pick('note') })
    changed()
    return term
  })
  handle('library:removeTerm', (id) => {
    library.removeTerm(str(id, 'id'))
    changed()
  })
  handle('library:restoreTerm', (id) => {
    library.restoreTerm(str(id, 'id'))
    changed()
  })
}

/** 自己的菜单：去掉默认的"实际大小 / 放大 / 缩小"，⌘0 ⌘+ ⌘- 留给阅读器缩放页面 */
function setMenu(): void {
  const cmd = (c: MenuCommand) => () => {
    if (!win) createWindow()
    win?.webContents.send('app:menu', c)
  }
  const settings: MenuItemConstructorOptions = { label: m('设置…', 'Settings…'), accelerator: 'CmdOrCtrl+,', click: cmd('settings') }
  const checkUpdate: MenuItemConstructorOptions = { label: m('检查更新…', 'Check for Updates…'), click: () => { if (!win) createWindow(); updater?.check(true) } }
  const fileItems: MenuItemConstructorOptions[] = [
    { label: m('导入 PDF…', 'Import PDFs…'), accelerator: 'CmdOrCtrl+O', click: cmd('importPdf') },
    { label: m('通过 DOI 或 arXiv 链接添加…', 'Add via DOI or arXiv Link…'), accelerator: 'Shift+CmdOrCtrl+O', click: cmd('addLink') },
    { label: m('从 Zotero 或 BibTeX 导入…', 'Import from Zotero or BibTeX…'), click: cmd('importBib') },
    { label: m('新建笔记', 'New Note'), accelerator: 'CmdOrCtrl+N', click: cmd('newNote') },
    { type: 'separator' },
    { label: m('导出全部为 BibTeX…', 'Export All as BibTeX…'), click: cmd('exportBib') },
    { label: m('导出全部为 RIS…', 'Export All as RIS…'), click: cmd('exportRis') }
  ]
  // macOS 有应用菜单（关于、设置、服务、隐藏）；Windows 没有，设置和退出放进"文件"
  const head: MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: app.name,
          submenu: [
            { role: 'about', label: m(`关于 ${app.name}`, `About ${app.name}`) },
            checkUpdate,
            { type: 'separator' },
            settings,
            { type: 'separator' },
            { role: 'services', label: m('服务', 'Services') },
            { type: 'separator' },
            { role: 'hide', label: m(`隐藏 ${app.name}`, `Hide ${app.name}`) },
            { role: 'hideOthers', label: m('隐藏其他', 'Hide Others') },
            { role: 'unhide', label: m('全部显示', 'Show All') },
            { type: 'separator' },
            { role: 'quit', label: m(`退出 ${app.name}`, `Quit ${app.name}`) }
          ]
        },
        { label: m('文件', 'File'), submenu: [...fileItems, { type: 'separator' }, { role: 'close', label: m('关闭窗口', 'Close Window') }] }
      ]
    : [{ label: m('文件', 'File'), submenu: [...fileItems, { type: 'separator' }, settings, { type: 'separator' }, { role: 'quit', label: m('退出', 'Exit') }] }]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...head,
    {
      label: m('编辑', 'Edit'),
      submenu: [
        { role: 'undo', label: m('撤销', 'Undo') },
        { role: 'redo', label: m('重做', 'Redo') },
        { type: 'separator' },
        { role: 'cut', label: m('剪切', 'Cut') },
        { role: 'copy', label: m('拷贝', 'Copy') },
        { role: 'paste', label: m('粘贴', 'Paste') },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' as const, label: m('粘贴并匹配样式', 'Paste and Match Style') }] : []),
        { role: 'delete', label: m('删除', 'Delete') },
        { role: 'selectAll', label: m('全选', 'Select All') }
      ]
    },
    {
      label: m('显示', 'View'),
      submenu: [
        {
          label: m('外观', 'Appearance'),
          submenu: ([['system', m('跟随系统', 'System')], ['light', m('浅色', 'Light')], ['dark', m('深色', 'Dark')]] as const).map(([value, label]) => ({
            label,
            type: 'radio' as const,
            checked: appearance.get() === value,
            click: () => appearance.set(value)
          }))
        },
        {
          label: m('语言', 'Language'),
          submenu: ([['system', m('跟随系统', 'Follow System')], ['en', 'English'], ['zh', '简体中文']] as const).map(([value, label]) => ({
            label,
            type: 'radio' as const,
            checked: language?.get() === value,
            click: () => language?.set(value)
          }))
        },
        { type: 'separator' as const },
        { label: m('笔记', 'Notes'), accelerator: 'Alt+CmdOrCtrl+N', click: cmd('toggleNotes') },
        { label: 'AI', accelerator: 'Alt+CmdOrCtrl+A', click: cmd('toggleAi') },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const, label: m('进入全屏幕', 'Toggle Full Screen') },
        ...(app.isPackaged ? [] : [{ type: 'separator' as const }, { role: 'toggleDevTools' as const, label: m('开发者工具', 'Developer Tools') }])
      ]
    },
    {
      label: m('窗口', 'Window'),
      role: 'windowMenu',
      submenu: isMac
        ? [{ role: 'minimize', label: m('最小化', 'Minimize') }, { role: 'zoom', label: m('缩放', 'Zoom') }, { type: 'separator' }, { role: 'front', label: m('前置全部窗口', 'Bring All to Front') }]
        : [{ role: 'minimize', label: m('最小化', 'Minimize') }, { role: 'close', label: m('关闭窗口', 'Close Window') }]
    },
    {
      label: m('帮助', 'Help'),
      role: 'help',
      submenu: [
        { label: m('键盘快捷键', 'Keyboard Shortcuts'), accelerator: 'CmdOrCtrl+/', click: cmd('shortcuts') },
        ...(isMac ? [] : [{ type: 'separator' as const }, checkUpdate, { role: 'about' as const, label: m(`关于 ${app.name}`, `About ${app.name}`) }])
      ]
    }
  ]))
}

app.whenReady().then(async () => {
  if (secondInstance) return
  diagLog ??= new DiagnosticLog({ sink: createFileLogSink(join(app.getPath('userData'), 'logs')) })
  process.on('uncaughtException', (err) => {
    diagLog?.error('app', 'uncaughtException', { error: err.stack ?? err.message })
  })
  process.on('unhandledRejection', (reason) => {
    diagLog?.error('app', 'unhandledRejection', { error: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason) })
  })
  if (!moveLegacyData() || !(await findDataDir())) return app.quit()
  mkdirSync(dataDir, { recursive: true })
  appearance = createAppearance(dataDir, () => setMenu())
  language = createLanguage(dataDir, (st) => {
    setMenu()
    win?.webContents.send('app:language', st)
  })
  // 打包后的图标来自 .icns；开发时用 png 换掉 Electron 的默认图标。图标出问题不能挡住窗口打开
  if (process.platform === 'darwin' && !app.isPackaged) {
    try {
      app.dock?.setIcon(iconPath)
    } catch {}
  }
  setMenu()
  try {
    setup()
  } catch (e) {
    if (!(e instanceof LibraryTooNewError)) throw e
    dialog.showErrorBox(m('打不开资料库', 'Cannot Open Library'), `${e.message}\n\n${dataDir}`)
    return app.quit()
  }
  createWindow()
  // Windows 的窗口按钮不会自己跟着深浅色变
  nativeTheme.on('updated', () => {
    win?.setBackgroundColor(overlay().color)
    if (!isMac) win?.setTitleBarOverlay(overlay())
  })
  // 打开一会儿后悄悄检查更新，之后每 6 小时一次
  void realUpdater().catch((e: unknown) => (console.error('updater:', e), null)).then((u) => {
    updater = new Updater(u, (st) => win?.webContents.send('app:update', st))
    setTimeout(() => updater?.check(), 10_000)
    setInterval(() => updater?.check(), 6 * 3600_000)
  })
  // 点程序坞图标：没有窗口就开一个；有但没显示出来（页面已经加载完）就显示。还在加载的等 ready-to-show，免得先闪一下空窗口
  app.on('activate', () => {
    if (!win) return createWindow()
    if (!win.isVisible() && !win.webContents.isLoading()) win.show()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
