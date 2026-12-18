import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'

import type { RootWriteScope } from './metadata-contract.ts'
export type { RootWriteScope } from './metadata-contract.ts'

import { DurableMutationError, type DurableMutationEffect, type DurableMutationStage } from './metadata-errors.ts'
export { DurableMutationError, durableMutationDetails } from './metadata-errors.ts'
export type { DurableMutationEffect, DurableMutationStage } from './metadata-errors.ts'

const nativeWriteFile = writeFile
const DURABLE_DIRECTORY_CACHE_MAX = 512
const durableDirectories = new Map<string, string>()

const LOCK_BACKOFF_MS = [2, 4, 8, 16, 25] as const

interface InProcessLockWaiter {
  readonly grant: () => void
  readonly cancel: (reason: unknown) => void
  settled: boolean
}
interface InProcessAnchorQueue {
  locked: boolean
  readonly waiters: InProcessLockWaiter[]
}
const inProcessAnchorQueues = new Map<string, InProcessAnchorQueue>()

function hasCode(error: unknown, code: string): boolean { return (error as NodeJS.ErrnoException | undefined)?.code === code }

function recordDurableDirectory(resolvedPath: string, stamp: string): void {
  if (durableDirectories.has(resolvedPath)) durableDirectories.delete(resolvedPath)
  durableDirectories.set(resolvedPath, stamp)
  if (durableDirectories.size > DURABLE_DIRECTORY_CACHE_MAX) {
    const oldest = durableDirectories.keys().next().value
    if (oldest !== undefined) durableDirectories.delete(oldest)
  }
}

function acquireInProcessLock(anchorPath: string, signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted()
  let queue = inProcessAnchorQueues.get(anchorPath)
  if (queue === undefined) {
    queue = { locked: false, waiters: [] }
    inProcessAnchorQueues.set(anchorPath, queue)
  }
  const makeRelease = (): (() => void) => {
    let released = false
    return () => {
      if (released) return
      released = true
      while (queue!.waiters.length > 0) {
        const next = queue!.waiters.shift()!
        if (!next.settled) {
          next.settled = true
          next.grant()
          return
        }
      }
      queue!.locked = false
      if (inProcessAnchorQueues.get(anchorPath) === queue) inProcessAnchorQueues.delete(anchorPath)
    }
  }
  if (!queue.locked) {
    queue.locked = true
    return Promise.resolve(makeRelease())
  }
  return new Promise<() => void>((resolveLock, rejectLock) => {
    const waiter: InProcessLockWaiter = {
      settled: false,
      grant: () => {
        signal?.removeEventListener('abort', onAbort)
        resolveLock(makeRelease())
      },
      cancel: (reason: unknown) => {
        rejectLock(reason)
      },
    }
    const onAbort = () => {
      if (waiter.settled) return
      waiter.settled = true
      const index = queue!.waiters.indexOf(waiter)
      if (index >= 0) queue!.waiters.splice(index, 1)
      waiter.cancel(signal!.reason)
    }
    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
    queue!.waiters.push(waiter)
  })
}

export function fileStatStamp(value: BigIntStats): string {
  return [value.dev, value.ino, value.mode, value.size, value.mtimeNs, value.ctimeNs, value.birthtimeNs].join(':')
}

export interface StatCachedJsonOptions {
  /** Maximum cached entries before LRU eviction. Default: 256. */
  readonly maxEntries?: number
  /** Reject symlinks and non-regular files via lstat + O_NOFOLLOW. Default: false. */
  readonly rejectSymlink?: boolean
  /** Custom error factory when rejectSymlink is true and target is not a regular file. */
  readonly onNonRegular?: (path: string) => Error
}

/**
 * Bounded LRU stat-stamp cache for parsed+validated JSON files.
 * Every read still performs a fresh stat/lstat and validates before/after fstat
 * + path stat identity on cache miss, matching ProjectStoreIO's atomic contract.
 */
export class StatCachedJsonStore<T> {
  readonly #entries = new Map<string, { readonly stamp: string; readonly value: T }>()
  readonly #maxEntries: number
  readonly #rejectSymlink: boolean
  readonly #onNonRegular?: (path: string) => Error

  constructor(options: StatCachedJsonOptions = {}) {
    this.#maxEntries = options.maxEntries ?? 256
    this.#rejectSymlink = options.rejectSymlink ?? false
    this.#onNonRegular = options.onNonRegular
  }

  async read(path: string, parse: (raw: unknown) => T, cacheKey: string = path): Promise<T | undefined> {
    try {
      const info = this.#rejectSymlink
        ? await lstat(path, { bigint: true })
        : await stat(path, { bigint: true })
      if (this.#rejectSymlink && (!info.isFile() || info.isSymbolicLink())) {
        this.#entries.delete(cacheKey)
        throw this.#nonRegularError(path)
      }
      const stamp = fileStatStamp(info)
      const previous = this.#entries.get(cacheKey)
      if (previous?.stamp === stamp) {
        this.#entries.delete(cacheKey)
        this.#entries.set(cacheKey, previous)
        return previous.value
      }
      this.#entries.delete(cacheKey)
      const flags = this.#rejectSymlink ? constants.O_RDONLY | constants.O_NOFOLLOW : constants.O_RDONLY
      const file = await open(path, flags)
      let serialized: string
      let confirmed: string | undefined
      try {
        const beforeInfo = await file.stat({ bigint: true })
        if (this.#rejectSymlink && !beforeInfo.isFile()) throw this.#nonRegularError(path)
        const before = fileStatStamp(beforeInfo)
        serialized = await file.readFile('utf8')
        const after = fileStatStamp(await file.stat({ bigint: true }))
        if (before === after) {
          try {
            const currentInfo = this.#rejectSymlink
              ? await lstat(path, { bigint: true })
              : await stat(path, { bigint: true })
            if ((!this.#rejectSymlink || (currentInfo.isFile() && !currentInfo.isSymbolicLink()))
              && after === fileStatStamp(currentInfo)) {
              confirmed = after
            }
          } catch { /* Opened read remains valid; the next call checks the path afresh. */ }
        }
      } finally {
        await file.close()
      }
      const value = parse(JSON.parse(serialized))
      if (confirmed !== undefined) this.#set(cacheKey, confirmed, value)
      return value
    } catch (error) {
      this.#entries.delete(cacheKey)
      if (hasCode(error, 'ENOENT')) return undefined
      if (this.#rejectSymlink && hasCode(error, 'ELOOP')) throw this.#nonRegularError(path)
      throw error
    }
  }

  async prime(path: string, value: T, cacheKey: string = path): Promise<void> {
    try {
      const info = this.#rejectSymlink
        ? await lstat(path, { bigint: true })
        : await stat(path, { bigint: true })
      if (this.#rejectSymlink && (!info.isFile() || info.isSymbolicLink())) {
        this.#entries.delete(cacheKey)
        return
      }
      this.#set(cacheKey, fileStatStamp(info), value)
    } catch {
      this.#entries.delete(cacheKey)
    }
  }

  invalidate(cacheKey: string): void {
    this.#entries.delete(cacheKey)
  }

  clear(): void {
    this.#entries.clear()
  }

  #nonRegularError(path: string): Error {
    return this.#onNonRegular !== undefined
      ? this.#onNonRegular(path)
      : new Error(`Metadata file is not a regular file: ${path}`)
  }

  #set(cacheKey: string, stamp: string, value: T): void {
    if (this.#entries.has(cacheKey)) this.#entries.delete(cacheKey)
    this.#entries.set(cacheKey, { stamp, value })
    if (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value
      if (oldest !== undefined) this.#entries.delete(oldest)
    }
  }
}

export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

/** For an owner's stable root or already-authorized child directory only. */
export async function ensureDirectoryDurable(path: string): Promise<void> {
  const resolved = resolve(path)
  try {
    const current = await stat(resolved, { bigint: true })
    if (!current.isDirectory()) {
      durableDirectories.delete(resolved)
      throw new Error(`Metadata directory is not a directory: ${path}`)
    }
    const stamp = `${current.dev}:${current.ino}`
    if (durableDirectories.get(resolved) === stamp) {
      recordDurableDirectory(resolved, stamp)
      return
    }
    // Another process may have just created this entry and not synced its parent yet.
    await syncDirectory(dirname(resolved))
    recordDurableDirectory(resolved, stamp)
    return
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    durableDirectories.delete(resolved)
  }
  const parent = dirname(resolved)
  if (parent === resolved) throw new Error(`Cannot create metadata filesystem root: ${path}`)
  await ensureDirectoryDurable(parent)
  try { await mkdir(resolved, { mode: 0o700 }) } catch (error) { if (!hasCode(error, 'EEXIST')) throw error }
  await syncDirectory(parent)
  try {
    const created = await stat(resolved, { bigint: true })
    if (created.isDirectory()) recordDurableDirectory(resolved, `${created.dev}:${created.ino}`)
  } catch { /* Non-fatal: cache miss on next call will re-verify. */ }
}

/**
 * The anchor is stable and never unlinked. An in-process FIFO queue serializes
 * same-process writers without spin-polling, while kernel flock coordinates
 * every process using this owner root. Cross-process contention backs off
 * exponentially with jitter and remains cancellable via options.signal.
 */
export async function withRootWriteLock<T>(
  options: { root: string; anchor: string; signal?: AbortSignal },
  action: (scope: RootWriteScope) => Promise<T>,
): Promise<T> {
  if (!options.anchor || options.anchor === '.' || options.anchor === '..' || /[\\/]/u.test(options.anchor)) throw new TypeError('Metadata lock anchor must be a basename')
  options.signal?.throwIfAborted()
  await ensureDirectoryDurable(resolve(options.root))
  const root = await realpath(options.root)
  const anchorPath = join(root, options.anchor)
  const releaseInProcess = await acquireInProcessLock(anchorPath, options.signal)
  try {
    options.signal?.throwIfAborted()
    const file = await open(anchorPath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
    let active = true
    let acquired = false
    let actionSucceeded = false
    const scope: RootWriteScope = {
      root, anchorPath,
      async assertCurrent() {
        if (!active || !acquired) throw new Error('Metadata write scope is not active')
        const held = await file.stat({ bigint: true })
        const current = await lstat(anchorPath, { bigint: true })
        if (!current.isFile() || current.isSymbolicLink() || held.dev !== current.dev || held.ino !== current.ino) throw new Error('Metadata lock anchor identity changed')
        const currentRoot = await realpath(options.root)
        if (currentRoot !== root) throw new Error('Metadata owner root identity changed')
      },
    }
    try {
      let attempt = 0
      for (;;) {
        options.signal?.throwIfAborted()
        try { await tryLockExclusive(file.fd); acquired = true; break }
        catch (error) {
          if (!hasCode(error, 'EAGAIN') && !hasCode(error, 'EWOULDBLOCK')) throw error
          const base = LOCK_BACKOFF_MS[Math.min(attempt, LOCK_BACKOFF_MS.length - 1)]!
          attempt += 1
          const delayMs = Math.max(1, Math.round(base * (0.75 + Math.random() * 0.25)))
          try { await wait(delayMs, undefined, options.signal === undefined ? {} : { signal: options.signal }) }
          catch (waitError) { options.signal?.throwIfAborted(); throw waitError }
        }
      }
      options.signal?.throwIfAborted()
      await scope.assertCurrent()
      const result = await action(scope)
      actionSucceeded = true
      return result
    } finally {
      active = false
      // action is awaited before release, including its original I/O drain.
      try { await file.close() } catch (error) {
        // Releasing a lock cannot retroactively make a confirmed write disappear.
        if (actionSucceeded) console.warn('Metadata transaction completed but lock release was not confirmed', error)
        else console.warn('Metadata transaction failed and lock release also failed', error)
      }
    }
  } finally {
    releaseInProcess()
  }
}

/** Durable same-directory replacement. Parent existence/authorization is the owner’s responsibility. */
export async function writeFileDurable(
  path: string, content: string | Uint8Array, options?: { beforePublish?: () => void },
): Promise<void> {
  const scratch = `${path}.${randomUUID()}.tmp`
  let stage: DurableMutationStage = 'write'
  let published = false
  let scratchIdentity: { ino: bigint; dev: bigint } | undefined
  try {
    if (writeFile === nativeWriteFile) {
      const file = await open(scratch, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try {
        await file.writeFile(content)
        stage = 'file-sync'
        scratchIdentity = await file.stat({ bigint: true })
        await file.sync()
      } finally {
        await file.close()
      }
    } else {
      // Preserve fault-injection hooks that wrap node:fs/promises.writeFile in tests.
      await writeFile(scratch, content, { flag: 'wx', mode: 0o600 })
      stage = 'file-sync'
      const file = await open(scratch, constants.O_RDONLY | constants.O_NOFOLLOW)
      try { scratchIdentity = await file.stat({ bigint: true }); await file.sync() } finally { await file.close() }
    }
    options?.beforePublish?.()
    stage = 'rename'
    await rename(scratch, path)
    published = true
    stage = 'directory-sync'
    await syncDirectory(dirname(path))
  } catch (error) {
    let effect: DurableMutationEffect = published ? 'published-durability-unknown' : 'none'
    if (!published && stage === 'rename') {
      try {
        const actual = await stat(path, { bigint: true })
        if (scratchIdentity === undefined || actual.ino === scratchIdentity.ino && actual.dev === scratchIdentity.dev) effect = 'published-durability-unknown'
      } catch (readError) { if (!hasCode(readError, 'ENOENT')) effect = 'published-durability-unknown' }
    }
    const failure = new DurableMutationError(stage, effect, error)
    try { await unlink(scratch) } catch (cleanup) {
      if (!hasCode(cleanup, 'ENOENT')) console.warn('Metadata scratch cleanup failed after original mutation failure', cleanup)
    }
    throw failure
  }
}

export async function removeFileDurable(path: string): Promise<'removed' | 'already-absent'> {
  let removed = false
  let originalExists = false
  try {
    try { await lstat(path); originalExists = true } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
    try { await unlink(path); removed = true } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
    await syncDirectory(dirname(path))
    return removed ? 'removed' : 'already-absent'
  } catch (error) {
    let effect: DurableMutationEffect = removed ? 'published-durability-unknown' : 'none'
    if (!removed && originalExists) {
      try { await lstat(path) } catch (readError) {
        // The call rejected after a possibly effective unlink, or current visibility is unknown.
        effect = 'published-durability-unknown'
      }
    }
    throw new DurableMutationError(removed ? 'directory-sync' : 'remove', effect, error)
  }
}
