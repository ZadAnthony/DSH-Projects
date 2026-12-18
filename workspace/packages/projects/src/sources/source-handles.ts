/** Session-scoped bounded short handles (`H1`, `H2`, ...) for `NativeEventSource` locators. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { decodeNativeEventSource, nativeProjectSourceKey, type NativeEventSource } from '../shared/native-source.ts'

export const DEFAULT_SOURCE_HANDLE_MAX = 512
const HANDLE_PATTERN = /^H[1-9][0-9]*$/

interface HandleEntry {
  readonly key: string
  readonly source: NativeEventSource
}

/** Bounded per-session LRU registry mapping short handles (`H1`, `H2`, ...) to exact `NativeEventSource`s. */
export class SessionSourceHandleRegistry {
  private nextId = 1
  private readonly byHandle = new Map<string, HandleEntry>()
  private readonly handleByKey = new Map<string, string>()

  constructor(readonly maxEntries = DEFAULT_SOURCE_HANDLE_MAX) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('SessionSourceHandleRegistry maxEntries must be a positive safe integer.')
    }
  }

  get size(): number {
    return this.byHandle.size
  }

  /** Register a validated `NativeEventSource`, reusing its existing handle if still cached. */
  register(source: NativeEventSource): string {
    const normalized = decodeNativeEventSource(source)
    const key = nativeProjectSourceKey(normalized)
    const existing = this.handleByKey.get(key)
    if (existing !== undefined) {
      const entry = this.byHandle.get(existing)
      if (entry !== undefined) {
        this.byHandle.delete(existing)
        this.byHandle.set(existing, entry)
        return existing
      }
      this.handleByKey.delete(key)
    }
    const handle = `H${this.nextId++}`
    while (this.byHandle.size >= this.maxEntries) {
      const oldest = this.byHandle.keys().next().value
      if (oldest === undefined) break
      const evicted = this.byHandle.get(oldest)
      this.byHandle.delete(oldest)
      if (evicted !== undefined) this.handleByKey.delete(evicted.key)
    }
    this.byHandle.set(handle, { key, source: normalized })
    this.handleByKey.set(key, handle)
    return handle
  }

  /** Resolve a handle to a detached copy of its exact `NativeEventSource`, or `undefined` if unknown/evicted. */
  resolve(handle: string): NativeEventSource | undefined {
    if (!HANDLE_PATTERN.test(handle)) return undefined
    const entry = this.byHandle.get(handle)
    if (entry === undefined) return undefined
    this.byHandle.delete(handle)
    this.byHandle.set(handle, entry)
    return decodeNativeEventSource(entry.source)
  }

  has(handle: string): boolean {
    return this.byHandle.has(handle)
  }

  clear(): void {
    this.byHandle.clear()
    this.handleByKey.clear()
  }

  /** Emit `source_handle` alongside returned `NativeEventSource` entries without mutating originals. */
  annotateResult(value: unknown): unknown {
    const root = plainRecord(value)
    if (root === undefined) return value
    let changed = false
    let next: Record<string, unknown> = root
    const edit = (): Record<string, unknown> => {
      if (!changed) {
        next = { ...root }
        changed = true
      }
      return next
    }
    if (Array.isArray(root.items)) {
      let itemsChanged = false
      const items = root.items.map(entry => {
        const annotated = this.annotateItem(entry)
        if (annotated !== entry) itemsChanged = true
        return annotated
      })
      if (itemsChanged) edit().items = items
    }
    const directSource = tryDecodeNativeEventSource(root.source)
    if (directSource !== undefined) {
      edit().source_handle = this.register(directSource)
    } else if (plainRecord(root.source) !== undefined) {
      const annotatedSource = this.annotateResult(root.source)
      if (annotatedSource !== root.source) edit().source = annotatedSource
    }
    return next
  }

  private annotateItem(value: unknown): unknown {
    const item = plainRecord(value)
    if (item === undefined) return value
    const primary = tryDecodeNativeEventSource(item.nativeSource) ?? tryDecodeNativeEventSource(item.source)
    if (primary === undefined) return value
    const handle = this.register(primary)
    return item.source_handle === handle ? value : { ...item, source_handle: handle }
  }
}

const sessionRegistries = new WeakMap<Agent, SessionSourceHandleRegistry>()

/** Return the session-scoped handle registry bound to this exact `Agent` instance. */
export function sessionSourceHandles(
  agent: Agent,
  options?: { readonly maxEntries?: number },
): SessionSourceHandleRegistry {
  let registry = sessionRegistries.get(agent)
  if (registry === undefined) {
    registry = new SessionSourceHandleRegistry(options?.maxEntries)
    sessionRegistries.set(agent, registry)
  }
  return registry
}

/** Clear and detach any short handles bound to this `Agent` instance. */
export function clearSessionSourceHandles(agent: Agent): void {
  const registry = sessionRegistries.get(agent)
  if (registry !== undefined) {
    registry.clear()
    sessionRegistries.delete(agent)
  }
}

/** Resolve a handle string (`"H1"`) or `{ source_handle: "H1" }`; pass full source objects through unchanged. */
export function resolveSourceHandleInput(
  value: unknown,
  registry: SessionSourceHandleRegistry | undefined,
  label: string,
): unknown {
  if (typeof value === 'string') {
    return requireResolvedHandle(value, registry, label)
  }
  const raw = plainRecord(value)
  if (raw !== undefined && Object.hasOwn(raw, 'source_handle')) {
    const keys = Object.keys(raw)
    if (keys.length !== 1 || keys[0] !== 'source_handle') {
      throw new ToolArgsError([`${label}: cannot combine source_handle with other source fields; pass either a short handle or a complete source object.`])
    }
    if (typeof raw.source_handle !== 'string') {
      throw new ToolArgsError([`${label}.source_handle: must be a handle string like "H1".`])
    }
    return requireResolvedHandle(raw.source_handle, registry, label)
  }
  return value
}

/**
 * Resolve short handles in `project_overview_put_block`'s `sources` array:
 * accepts `"H1"`, `{ source_handle: "H1" }`, `{ kind: "native", source_handle: "H1" }`,
 * `{ kind: "native", source: "H1" }`, or `{ kind: "native", source: { source_handle: "H1" } }`.
 */
export function resolveOverviewSourceInput(
  value: unknown,
  registry: SessionSourceHandleRegistry | undefined,
  label: string,
): unknown {
  if (typeof value === 'string') {
    return { kind: 'native', source: requireResolvedHandle(value, registry, label) }
  }
  const raw = plainRecord(value)
  if (raw === undefined) return value
  if (Object.hasOwn(raw, 'source_handle')) {
    const keys = Object.keys(raw)
    if (keys.length === 1 && keys[0] === 'source_handle') {
      if (typeof raw.source_handle !== 'string') {
        throw new ToolArgsError([`${label}.source_handle: must be a handle string like "H1".`])
      }
      return { kind: 'native', source: requireResolvedHandle(raw.source_handle, registry, label) }
    }
    if (keys.length === 2 && raw.kind === 'native' && keys.every(key => key === 'kind' || key === 'source_handle')) {
      if (typeof raw.source_handle !== 'string') {
        throw new ToolArgsError([`${label}.source_handle: must be a handle string like "H1".`])
      }
      return { kind: 'native', source: requireResolvedHandle(raw.source_handle, registry, label) }
    }
    throw new ToolArgsError([`${label}: cannot combine source_handle with other fields; pass "H1", {source_handle:"H1"}, or a complete source object.`])
  }
  if (raw.kind === 'native' && Object.hasOwn(raw, 'source')) {
    const resolved = resolveSourceHandleInput(raw.source, registry, `${label}.source`)
    if (resolved !== raw.source) return { ...raw, source: resolved }
  }
  return value
}

function requireResolvedHandle(
  handle: string,
  registry: SessionSourceHandleRegistry | undefined,
  label: string,
): NativeEventSource {
  if (!HANDLE_PATTERN.test(handle)) {
    throw new ToolArgsError([`${label}: invalid source handle "${handle}". Pass a handle like "H1" returned by project_history/project_read in this session, or pass the full source object.`])
  }
  const resolved = registry?.resolve(handle)
  if (resolved === undefined) {
    throw new ToolArgsError([`${label}: unknown, expired, evicted, or foreign-session source handle "${handle}". Re-read the entry with project_history or project_read in this session to obtain a valid handle or full source object.`])
  }
  return resolved
}

function tryDecodeNativeEventSource(value: unknown): NativeEventSource | undefined {
  const raw = plainRecord(value)
  if (raw?.kind !== 'native-event') return undefined
  try {
    return decodeNativeEventSource(raw)
  } catch {
    return undefined
  }
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
