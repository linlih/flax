// 资料库被恢复、拷贝，或者上传结果不确定时，同步不能悄悄丢改动。
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Library, LibraryTooNewError, resetDeviceIdentity } from '../library'
import { Hlc } from './hlc'
import type { PaperMeta } from '../model'
import { createLibrary, SyncEngine } from './engine'
import { webdav, type Backend } from './backend'
import { memoryBackend, nodeCodec } from './node.testutil'

const meta = (title: string): PaperMeta => ({ title, authors: [{ family: 'V' }], identifiers: {}, source: 'user' })
let clock = Date.parse('2026-11-09T10:00:00Z')
const tick = () => new Date((clock += 1000)).toISOString()
const dir = mkdtempSync(join(tmpdir(), 'flax-recovery-'))
let n = 0

function open(backend: Backend, key: Uint8Array | null, db = new DatabaseSync(join(dir, `d${n++}.sqlite`))) {
  const lib = new Library(db, { now: tick })
  const engine = new SyncEngine({ backend, codec: nodeCodec, stores: [lib.syncStore(), lib.conversationSyncStore()], state: { get: (k) => lib.metaGet(k), set: (k, v) => lib.metaSet(k, v) }, deviceId: lib.deviceId, deviceName: 'x', platform: 't', key, now: () => clock })
  return { db, lib, engine }
}
const copy = (db: DatabaseSync) => {
  const f = join(dir, `copy${n++}.sqlite`)
  db.exec(`VACUUM INTO '${f}'`)
  return new DatabaseSync(f)
}
const titles = (l: Library) => l.listPapers().map((p) => p.title).sort()

it('a library copied to a second machine (same device id) still exchanges changes', async () => {
  const backend = memoryBackend()
  const { key } = await createLibrary(backend, nodeCodec, null)
  const a = open(backend, key)
  a.lib.addPaper(meta('base'))
  await a.engine.sync()
  const b = open(backend, key, copy(a.db))
  expect(b.lib.deviceId).toBe(a.lib.deviceId)
  a.lib.addPaper(meta('from A'))
  b.lib.addPaper(meta('from B'))
  await a.engine.sync(); await b.engine.sync(); await a.engine.sync(); await b.engine.sync()
  expect(titles(a.lib)).toEqual(titles(b.lib))
})

it('after going back to an older copy of the database, later changes still reach other devices and its own lost changes come back', async () => {
  const backend = memoryBackend()
  const { key } = await createLibrary(backend, nodeCodec, null)
  const a = open(backend, key)
  const b = open(backend, key)
  a.lib.addPaper(meta('p1'))
  await a.engine.sync()
  const backup = copy(a.db)
  a.lib.addPaper(meta('p2'))
  await a.engine.sync()
  await b.engine.sync()
  const a2 = open(backend, key, backup)
  a2.lib.addPaper(meta('p3 after restore'))
  await a2.engine.sync()
  await b.engine.sync(); await a2.engine.sync(); await b.engine.sync()
  expect(titles(b.lib)).toEqual(['p1', 'p2', 'p3 after restore'])
  expect(titles(a2.lib)).toEqual(['p1', 'p2', 'p3 after restore'])
})

it('an upload that reached the server but looked failed is not rewritten under the same number', async () => {
  const mem = memoryBackend()
  const { key } = await createLibrary(mem, nodeCodec, null)
  let lie = false
  const flaky: Backend = { ...mem, list: (d) => mem.list(d), get: (p) => mem.get(p), del: (p) => mem.del(p), put: async (p, d) => { await mem.put(p, d); if (lie && p.startsWith('log/')) throw new Error('timeout') } }
  const a = open(flaky, key)
  const b = open(mem, key)
  a.lib.addPaper(meta('p1'))
  lie = true
  await a.engine.sync().catch(() => {})
  lie = false
  await b.engine.sync()
  a.lib.addPaper(meta('p2'))
  await a.engine.sync()
  await b.engine.sync(); await b.engine.sync()
  expect(titles(b.lib)).toEqual(['p1', 'p2'])
})

it('a backup opened on another machine is a new device, and newer edits elsewhere still win', async () => {
  const backend = memoryBackend()
  const { key } = await createLibrary(backend, nodeCodec, null)
  const a = open(backend, key)
  const p = a.lib.addPaper(meta('old title'))
  await a.engine.sync()
  const backup = copy(a.db)
  resetDeviceIdentity(backup)
  a.lib.updatePaper(p.id, { title: 'newer title' })
  await a.engine.sync()

  const c = open(backend, key, backup)
  expect(c.lib.deviceId).not.toBe(a.lib.deviceId)
  c.lib.addPaper(meta('added on C'))
  await c.engine.sync(); await a.engine.sync(); await c.engine.sync()
  expect(titles(a.lib)).toEqual(['added on C', 'newer title'])
  expect(titles(c.lib)).toEqual(['added on C', 'newer title'])
})

it('restoring a backup makes its content win over edits made after the backup', async () => {
  const backend = memoryBackend()
  const { key } = await createLibrary(backend, nodeCodec, null)
  const a = open(backend, key)
  const b = open(backend, key)
  const p = a.lib.addPaper(meta('as backed up'))
  const gone = a.lib.addPaper(meta('deleted later'))
  await a.engine.sync(); await b.engine.sync()
  const backup = copy(a.db)
  b.lib.updatePaper(p.id, { title: 'edited on B afterwards' })
  b.lib.removePaper(gone.id)
  b.lib.addPaper(meta('added on B afterwards'))
  await b.engine.sync(); await a.engine.sync()

  resetDeviceIdentity(backup, clock + 10_000)
  const a2 = open(backend, key, backup)
  await a2.engine.sync(); await b.engine.sync(); await a2.engine.sync()
  const want = ['added on B afterwards', 'as backed up', 'deleted later']
  expect(titles(a2.lib)).toEqual(want)
  expect(titles(b.lib)).toEqual(want)
})

it('the clock counter never grows past 4 digits, so stamps keep sorting as strings', () => {
  const h = new Hlc('dev', null, () => 1000)
  let prev = ''
  for (let i = 0; i < 25_000; i++) {
    const s = h.tick(1000)
    expect(s > prev).toBe(true)
    expect(s).toMatch(/^\d{16}-\d{4}-dev$/)
    prev = s
  }
})

it('refuses a database made by a newer version instead of opening it', () => {
  const db = new DatabaseSync(':memory:')
  new Library(db)
  db.exec('PRAGMA user_version = 999')
  expect(() => new Library(db)).toThrow(LibraryTooNewError)
})

it('trash: a deleted paper can be put back; deleting it for good frees its PDF on every device', async () => {
  const backend = memoryBackend()
  const { key } = await createLibrary(backend, nodeCodec, null)
  const a = open(backend, key)
  const b = open(backend, key)
  const file = (hash: string) => ({ file: { hash, size: 1, mime: 'application/pdf' as const, role: 'main' as const, addedAt: tick() } })
  const keep = a.lib.addPaper(meta('keep'), file('aa'.repeat(32)))
  const gone = a.lib.addPaper(meta('gone'), file('bb'.repeat(32)))
  await a.engine.sync(); await b.engine.sync()

  a.lib.removePaper(keep.id)
  a.lib.removePaper(gone.id)
  expect(a.lib.listTrash().map((p) => p.title).sort()).toEqual(['gone', 'keep'])
  // 还在废纸篓里：PDF 不动
  expect(a.lib.takeOrphanFiles()).toEqual([])
  a.lib.restorePaper(keep.id)
  a.lib.purgePaper(gone.id)
  expect(a.lib.listTrash()).toEqual([])
  expect(a.lib.takeOrphanFiles()).toEqual(['bb'.repeat(32)])
  expect(a.lib.takeOrphanFiles()).toEqual([])

  await a.engine.sync(); await b.engine.sync()
  expect(titles(b.lib)).toEqual(['keep'])
  expect(b.lib.listTrash()).toEqual([])
  expect(b.lib.takeOrphanFiles()).toEqual(['bb'.repeat(32)])
  // 没删的那篇的 PDF 一直在
  expect(b.lib.liveFileHashes()).toEqual(['aa'.repeat(32)])
})

it('a new device receives all papers from snapshot even when an earlier log segment was left behind', async () => {
  const base = memoryBackend()
  const { key } = await createLibrary(base, nodeCodec, null)
  let leaveSeg1 = true
  const backend: Backend = {
    ...base,
    del: async (path) => {
      if (leaveSeg1 && path.endsWith('/0000000001.flx')) throw new Error('503 busy')
      return base.del(path)
    }
  }
  const dbA = new DatabaseSync(join(dir, `snapgap-a-${n++}.sqlite`))
  const libA = new Library(dbA, { now: tick })
  const engineA = new SyncEngine({
    backend,
    codec: nodeCodec,
    stores: [libA.syncStore(), libA.conversationSyncStore()],
    state: { get: (k) => libA.metaGet(k), set: (k, v) => libA.metaSet(k, v) },
    deviceId: libA.deviceId,
    deviceName: 'a',
    platform: 't',
    key,
    snapshotEvery: 3,
    now: () => clock
  })

  libA.addPaper(meta('p1')); await engineA.sync()
  libA.addPaper(meta('p2')); await engineA.sync()
  libA.addPaper(meta('p3'))
  // 第 3 段触发快照，但删除第 1 段失败，留下 0000000001.flx（2、3 段已被删），snapSeq 未推进
  await expect(engineA.sync()).rejects.toThrow('503 busy')
  expect(libA.metaGet('sync.snapSeq')).toBeNull()
  // 第 4 段在禁用 del 拦截前先模拟只写日志、不再次触发快照的场景，直接检查新设备能否从快照补齐 2、3 段
  leaveSeg1 = false
  libA.addPaper(meta('p4'))
  // 写第 4 段时，因为上次 snapSeq 没推进，这次会重新打快照并把残留的 0000000001.flx 和旧快照一并清理
  await engineA.sync()
  expect(libA.metaGet('sync.snapSeq')).toBe('4')
  expect(await base.list(`log/${libA.deviceId}/`)).toBeNull()
  expect(await base.list('snap/')).toEqual([`${libA.deviceId}-0000000004.flx`])

  // 再手动放回一个"既有 4 号快照、又残留 1 号日志和新增 5 号日志"的状态，验证新设备不会漏掉 2~4 号
  const bOnly1 = memoryBackend()
  await createLibrary(bOnly1, nodeCodec, null)
  const db1 = new DatabaseSync(join(dir, `snapgap-1-${n++}.sqlite`))
  const lib1 = new Library(db1, { now: tick })
  lib1.addPaper(meta('p1'))
  const e1 = new SyncEngine({ backend: bOnly1, codec: nodeCodec, stores: [lib1.syncStore()], state: { get: (k) => lib1.metaGet(k), set: (k, v) => lib1.metaSet(k, v) }, deviceId: libA.deviceId, deviceName: 'a', platform: 't', key, now: () => clock })
  await e1.sync()
  const realSeg1 = await bOnly1.get(`log/${libA.deviceId}/0000000001.flx`)
  await base.put(`log/${libA.deviceId}/0000000001.flx`, realSeg1!)

  libA.addPaper(meta('p5'))
  await engineA.sync()

  const b = open(base, key)
  await b.engine.sync()
  expect(titles(b.lib)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
})

it('notifies onApplied for partial pulls even when a later device fails', async () => {
  const base = memoryBackend()
  const { key } = await createLibrary(base, nodeCodec, null)
  const a = open(base, key)
  const b = open(base, key)
  a.lib.addPaper(meta('from A')); await a.engine.sync()
  b.lib.addPaper(meta('from B')); await b.engine.sync()

  let logLists = 0
  const flaky: Backend = {
    ...base,
    list: async (prefix) => {
      if (prefix.startsWith('log/') && prefix.length > 4) {
        logLists++
        if (logLists === 2) throw new Error('rate limited')
      }
      return base.list(prefix)
    }
  }
  const dbC = new DatabaseSync(join(dir, `partial-${n++}.sqlite`))
  const libC = new Library(dbC, { now: tick })
  let appliedCalls = 0
  const engineC = new SyncEngine({
    backend: flaky,
    codec: nodeCodec,
    stores: [libC.syncStore(), libC.conversationSyncStore()],
    state: { get: (k) => libC.metaGet(k), set: (k, v) => libC.metaSet(k, v) },
    deviceId: libC.deviceId,
    deviceName: 'c',
    platform: 't',
    key,
    onApplied: () => { appliedCalls++ },
    now: () => clock
  })

  await expect(engineC.sync()).rejects.toThrow('rate limited')
  expect(appliedCalls).toBe(1)
  expect(libC.listPapers().length).toBe(1)
})

it('inspect detects behind segments and gaps, and reconcile recovers missed records without data loss', async () => {
  const base = memoryBackend()
  const { key } = await createLibrary(base, nodeCodec, null)
  const a = open(base, key)
  const b = open(base, key)
  a.lib.addPaper(meta('p1')); await a.engine.sync()
  a.lib.addPaper(meta('p2')); await a.engine.sync()

  const h1 = await b.engine.inspect()
  expect(h1.status).toBe('warn')
  expect(h1.devices[0]!.behindSegments).toBe(2)

  // 先同步拿到 p1、p2，再故意把游标改错（超前到 2），模拟错过某段后的无损重对账
  await b.engine.sync()
  expect(titles(b.lib)).toEqual(['p1', 'p2'])
  b.lib.addPaper(meta('local B'))
  b.lib.metaSet('sync.cursors', JSON.stringify({ [a.lib.deviceId]: 99 }))
  a.lib.addPaper(meta('p3')); await a.engine.sync()
  await b.engine.sync()
  expect(titles(b.lib)).toEqual(['local B', 'p1', 'p2'])

  await b.engine.reconcile()
  expect(titles(b.lib)).toEqual(['local B', 'p1', 'p2', 'p3'])
  const h2 = await b.engine.inspect()
  expect(h2.status).toBe('ok')
})

it('webdav retries transient 503 rate limits before succeeding', async () => {
  let attempts = 0
  const dav = webdav({
    url: 'https://dav.example.com/dav/',
    username: 'u',
    password: 'p',
    retryDelays: [0, 0],
    fetch: async () => {
      attempts++
      if (attempts < 3) return { status: 503, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      return { status: 200, text: async () => '', arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }
    }
  })
  const got = await dav.get('flax.json')
  expect(attempts).toBe(3)
  expect([...got!]).toEqual([1, 2, 3])
})
