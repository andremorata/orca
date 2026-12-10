import { app } from 'electron'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import {
  mergeCookieImportRecord,
  type CookieFingerprint,
  type CookieImportRecord,
  type CookieImportSiteRecord,
  type CookieImportSourceRecord
} from './cookie-import-record-model'

/** Keyed by the jar's partition: a profile's own, an SSH host's or a paired server's route jar. */
const FILE_NAME = 'browser-cookie-import-records.json'
const FORMAT_VERSION = 1

type StoredRecords = Map<string, CookieImportRecord>

let loaded: Promise<StoredRecords | null> | null = null
let changes: Promise<unknown> = Promise.resolve()
// Bumped synchronously by forget so an in-flight import/refresh cannot recreate a cleared record.
const partitionGeneration = new Map<string, number>()

function storePath(): string | null {
  try {
    return join(app.getPath('userData'), FILE_NAME)
  } catch {
    return null
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const isFingerprint = (v: unknown): v is CookieFingerprint =>
  isObj(v) &&
  typeof v.n === 'string' &&
  typeof v.d === 'string' &&
  typeof v.p === 'string' &&
  typeof v.h === 'string' &&
  (v.e === undefined || typeof v.e === 'number') &&
  (v.ho === undefined || v.ho === 1)

function isImportRecord(v: unknown): v is CookieImportRecord {
  if (!isObj(v) || !isObj(v.source) || !isObj(v.sites)) {
    return false
  }
  const { source } = v
  return (
    typeof source.browserFamily === 'string' &&
    typeof source.profileDirectory === 'string' &&
    typeof source.profileName === 'string' &&
    (v.fullImportAt === null || typeof v.fullImportAt === 'number') &&
    (v.lastRefreshedAt === undefined || typeof v.lastRefreshedAt === 'number') &&
    Object.values(v.sites).every(
      (s) =>
        isObj(s) &&
        typeof s.importedAt === 'number' &&
        Array.isArray(s.cookies) &&
        s.cookies.every(isFingerprint)
    )
  )
}

function parseRecords(raw: string): StoredRecords | null {
  const parsed: unknown = JSON.parse(raw)
  if (!isObj(parsed) || parsed.version !== FORMAT_VERSION) {
    return null
  }
  const records: StoredRecords = new Map()
  if (isObj(parsed.partitions)) {
    for (const [partition, record] of Object.entries(parsed.partitions)) {
      if (isImportRecord(record)) {
        records.set(partition, record)
      }
    }
  }
  return records
}

function load(): Promise<StoredRecords | null> {
  if (loaded) {
    return loaded
  }
  const path = storePath()
  if (!path) {
    return Promise.resolve(null)
  }
  const pending = readFile(path, 'utf-8').then(
    (raw) => {
      try {
        return parseRecords(raw)
      } catch {
        return new Map()
      }
    },
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return new Map()
      }
      // Transient read errors (EBUSY/EPERM/EMFILE) must not cache empty and wipe other jars on write.
      if (loaded === pending) {
        loaded = null
      }
      return null
    }
  )
  loaded = pending
  return pending
}

function change(apply: (records: StoredRecords) => StoredRecords | null): Promise<void> {
  const run = changes.then(async () => {
    const current = await load()
    const path = storePath()
    const next = current && path ? apply(current) : null
    if (!next || !path) {
      return
    }
    loaded = Promise.resolve(next)
    const tmp = `${path}.${process.pid}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        tmp,
        JSON.stringify({ version: FORMAT_VERSION, partitions: Object.fromEntries(next) }),
        { mode: 0o600 }
      )
      await renameFileWithWindowsRetryAsync(tmp, path)
    } catch {
      await unlink(tmp).catch(() => {})
    }
  })
  changes = run.catch(() => {})
  return run
}

export const readCookieImportPartitionGeneration = (partition: string): number =>
  partitionGeneration.get(partition) ?? 0

export const readCookieImportRecord = async (
  partition: string
): Promise<CookieImportRecord | null> => (await load())?.get(partition) ?? null

export function recordCookieImport(
  partition: string,
  next: {
    source: CookieImportSourceRecord
    full: boolean
    at: number
    refreshed?: boolean
    sites: Record<string, CookieImportSiteRecord>
    expectedGeneration?: number
    requireMatchingSource?: boolean
  }
): Promise<void> {
  return change((records) => {
    if (
      next.expectedGeneration !== undefined &&
      readCookieImportPartitionGeneration(partition) !== next.expectedGeneration
    ) {
      return null
    }
    const existing = records.get(partition) ?? null
    if (
      next.requireMatchingSource &&
      (!existing ||
        existing.source.browserFamily !== next.source.browserFamily ||
        existing.source.profileDirectory !== next.source.profileDirectory)
    ) {
      return null
    }
    const updated = new Map(records)
    updated.set(partition, mergeCookieImportRecord(existing, next))
    return updated
  })
}

/** A cleared or deleted jar has nothing left to refresh. */
export function forgetCookieImportRecord(partition: string): Promise<void> {
  partitionGeneration.set(partition, readCookieImportPartitionGeneration(partition) + 1)
  return change((records) => {
    if (!records.has(partition)) {
      return null
    }
    const next = new Map(records)
    next.delete(partition)
    return next
  })
}
