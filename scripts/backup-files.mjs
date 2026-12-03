#!/usr/bin/env node
// Copies every stored file (resumes, profile photos, GATE scorecards) out of Supabase Storage and encrypts the copy the
// same way as the database backup (AES-256, BACKUP_PASSPHRASE). Run nightly by .github/workflows/backup.yml.
//
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SECRET_KEY=... BACKUP_PASSPHRASE=... node scripts/backup-files.mjs <out-dir>
//
// Fails, so the workflow opens an issue, when a bucket cannot be listed or a file cannot be downloaded: a backup that is
// quietly missing files is worse than a failed one. Restoring: testing/BACKUPS.md.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

process.umask(0o077)
const url = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const key = process.env.SUPABASE_SECRET_KEY ?? ''
const pass = process.env.BACKUP_PASSPHRASE ?? ''
const out = process.argv[2]
if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY (testing/BACKUPS.md).')
if (pass.length < 20) throw new Error('BACKUP_PASSPHRASE must be at least 20 characters.')
if (!out) throw new Error('Usage: backup-files.mjs <output-dir>')

const headers = { apikey: key, authorization: `Bearer ${key}` }
const BUCKETS = (process.env.BACKUP_BUCKETS ?? 'resumes,avatars').split(',').map((b) => b.trim()).filter(Boolean)

async function call(path, init = {}) {
  const res = await fetch(`${url}/storage/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]}: ${res.status}`)
  return res
}

/** Every file in a bucket, walking folders. Storage lists 1,000 entries a page; a folder has no id. */
async function list(bucket, prefix = '') {
  const files = []
  for (let offset = 0; ; offset += 1000) {
    const page = await (await call(`object/list/${bucket}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
    })).json()
    for (const e of page) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      if (e.id) files.push(path)
      else files.push(...(await list(bucket, path)))
    }
    if (page.length < 1000) return files
  }
}

const work = mkdtempSync(join(tmpdir(), 'piq-files-'))
try {
  const counts = {}
  for (const bucket of BUCKETS) {
    const files = await list(bucket)
    for (const path of files) {
      if (path.split('/').some((p) => p === '..' || p === '')) throw new Error(`unsafe path in ${bucket}`)
      const body = new Uint8Array(await (await call(`object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer())
      const target = join(work, bucket, ...path.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, body)
    }
    counts[bucket] = files.length
  }
  writeFileSync(join(work, 'manifest.json'), JSON.stringify({ at: new Date().toISOString(), counts }, null, 2))
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const name = join(out, `placementiq-files-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}.tar.gz.gpg`)
  // The archive is written next to the work folder, never inside it, then encrypted; only the encrypted file is kept.
  const archive = `${work}.tar.gz`
  try {
    execFileSync('tar', ['-C', work, '-czf', archive, '.'])
    execFileSync('gpg', ['--batch', '--yes', '--quiet', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--symmetric', '--cipher-algo', 'AES256',
      '--s2k-digest-algo', 'SHA512', '--s2k-count', '65011712', '--output', name, archive], { input: pass })
  } finally {
    rmSync(archive, { force: true })
  }
  console.log(`files backed up: ${Object.entries(counts).map(([b, n]) => `${b} ${n}`).join(', ')}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
