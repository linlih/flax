import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DiagnosticLog, Library } from '@flax/core'
import { AutoBackupManager, createFileLogSink } from './reliability'

it('rotates file logs when exceeding maxBytes and reads back recent entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flax-log-'))
  const sink = createFileLogSink(dir, 180)
  const log = new DiagnosticLog({ sink })
  for (let i = 0; i < 8; i++) log.info('sync', `event number ${i} with enough text to rotate cleanly`)

  expect(existsSync(join(dir, 'flax.log'))).toBe(true)
  expect(existsSync(join(dir, 'flax.log.1'))).toBe(true)

  const reloaded = new DiagnosticLog({ sink })
  expect(reloaded.recent(10).length).toBeGreaterThanOrEqual(4)
  expect(reloaded.recent(10).at(-1)!.msg).toContain('event number 7')
})

it('creates verified hot SQLite + notes auto-backups and rotates old snapshots', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flax-autobackup-'))
  const dataDir = join(root, 'data')
  const backupRoot = join(root, 'auto-backups')
  mkdirSync(join(dataDir, 'notes'), { recursive: true })
  writeFileSync(join(dataDir, 'notes', 'note1.md'), '# hello\nworld\n', 'utf8')

  const db = new DatabaseSync(join(dataDir, 'library.sqlite'))
  db.exec('PRAGMA journal_mode = WAL;')
  const lib = new Library(db)
  lib.addPaper({ title: 'Backed Up Paper', authors: [{ family: 'Turing' }], identifiers: {}, source: 'user' })

  let clock = Date.parse('2026-12-01T00:00:00Z')
  const mgr = new AutoBackupManager({
    db,
    dataDir,
    backupRoot,
    keep: 2,
    minIntervalMs: 3600_000,
    now: () => clock
  })

  const first = await mgr.maybeRun()
  expect(first?.count).toBe(1)

  // 未到间隔时不重复备份
  clock += 1000
  const skipped = await mgr.maybeRun()
  expect(skipped?.at).toBe(first?.at)

  // 连拍两份，超过 keep=2 后自动轮转只剩 2 份，且最新备份包含完整 SQLite 与笔记
  clock += 7200_000
  await mgr.maybeRun()
  clock += 7200_000
  const third = await mgr.maybeRun()
  expect(third?.count).toBe(2)
  const dirs = readdirSync(backupRoot).sort()
  expect(dirs).toHaveLength(2)
  expect(readFileSync(join(backupRoot, dirs[1]!, 'notes', 'note1.md'), 'utf8')).toBe('# hello\nworld\n')

  const verifyDb = new DatabaseSync(join(backupRoot, dirs[1]!, 'library.sqlite'), { readOnly: true })
  expect(new Library(verifyDb).listPapers().map((p) => p.title)).toEqual(['Backed Up Paper'])
  verifyDb.close()
  db.close()
})
