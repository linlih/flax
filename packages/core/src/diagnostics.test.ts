import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Library } from './library'
import { auditLibraryFiles, DiagnosticLog, formatDiagnosticReport, redactSecrets } from './diagnostics'

it('redacts credentials, auth headers, and API keys from logs and reports', () => {
  const s = 'https://alice:s3cr3t@dav.example.com/dav/ Authorization: Basic YWxpY2U6cGFzcw== sk-ant-api03-abcdef123456 {"password":"topsecret"}'
  const out = redactSecrets(s)
  expect(out).not.toContain('s3cr3t')
  expect(out).not.toContain('YWxpY2U6cGFzcw==')
  expect(out).not.toContain('sk-ant-api03-abcdef123456')
  expect(out).not.toContain('topsecret')
  expect(out).toContain('https://***:***@dav.example.com')
})

it('maintains a bounded diagnostic ring buffer and audits missing local files', () => {
  const db = new DatabaseSync(':memory:')
  const lib = new Library(db)
  const p1 = lib.addPaper(
    { title: 'Present Paper', authors: [{ family: 'A' }], identifiers: {}, source: 'user' },
    { file: { hash: 'aa'.repeat(32), size: 10, mime: 'application/pdf', role: 'main', addedAt: '2026-12-01T00:00:00Z' } }
  )
  lib.addPaper(
    { title: 'Cloud Only Paper', authors: [{ family: 'B' }], identifiers: {}, source: 'user' },
    { file: { hash: 'bb'.repeat(32), size: 10, mime: 'application/pdf', role: 'main', addedAt: '2026-12-01T00:00:00Z' } }
  )

  const log = new DiagnosticLog({ maxEntries: 3 })
  log.info('sync', 'step 1', { password: 'hidden' })
  log.info('sync', 'step 2')
  log.warn('sync', 'step 3')
  log.error('backup', 'step 4 sk-test1234567890')

  const recent = log.recent(10)
  expect(recent).toHaveLength(3)
  expect(recent[0]!.msg).toBe('step 2')
  expect(recent[2]!.msg).not.toContain('sk-test1234567890')

  const audit = auditLibraryFiles(lib, (h) => h === p1.files[0]!.hash)
  expect(audit.papers).toBe(2)
  expect(audit.referencedFiles).toBe(2)
  expect(audit.presentLocal).toBe(1)
  expect(audit.missingLocal).toHaveLength(1)
  expect(audit.missingLocal[0]!.title).toBe('Cloud Only Paper')

  const report = formatDiagnosticReport({
    version: '0.1.33',
    platform: 'darwin',
    dataDir: 'https://u:pw@dav.example.com/Flax',
    library: { papers: 2, trash: 0, folders: 0, annotations: 0, indexedFiles: 1 },
    sync: { state: 'error', encrypted: true, error: 'Bearer secret-token-123' },
    fileAudit: audit,
    autoBackup: { at: '2026-12-13T10:00:00Z', count: 3, dir: '/tmp/backups' },
    logs: recent
  })
  expect(report).toContain('Flax 诊断报告')
  expect(report).toContain('Cloud Only Paper')
  expect(report).not.toContain('pw@dav')
  expect(report).not.toContain('secret-token-123')
})
