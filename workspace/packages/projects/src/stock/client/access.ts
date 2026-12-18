/** Public endpoint names describe only the capabilities routed by the private Projects façade. */
import type { Context } from '@deepseek-ai/cordis'
import type { ClientRemoteAccess } from '@deepseek-ai/dsh-api-remote-access/client'
import type { ClientModuleLoader } from '@deepseek-ai/dsh-client-modules/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { whenAllowed } from './native/when-allowed.ts'

export interface ProjectChildInputAccess {
  readonly sessionId: SessionId
  readonly writable: HostObservable<boolean>
}

export interface ProjectLiveSessionAccess {
  readonly isWritable: (sessionId: SessionId) => boolean
  readonly subscribe: (listener: () => void) => () => void
}

export type ProjectNativeAccessPolicy = ProjectChildInputAccess | ProjectLiveSessionAccess

const SESSION_WRITABLE_ACTIONS = new Set<string>([
  'session/prompt',
  'session/cancel',
  'fileUploads/upload',
  'job/kill',
])

const EMPTY_CLIENT_MODULES = {
  subscribeModules: () => () => {},
  activeRecords: () => [],
  resolveAsset: (reference: string) => reference,
} as unknown as ClientModuleLoader

/** Private Projects renderers mount inside the host document whose root UiRenderer already owns module styles. */
export function installProjectNativeModules(ctx: Context): void {
  ctx.provide('modules', EMPTY_CLIENT_MODULES)
}

/** Expose only the session write capabilities routed by the private Projects façade; root and read-only endpoints stay unavailable. */
export function installProjectNativeAccess(ctx: Context, policy?: ProjectNativeAccessPolicy): void {
  const unavailable = createSnapshotStore(false)
  const liveObservables = new Map<SessionId, HostObservable<boolean>>()
  const liveObservableFor = (live: ProjectLiveSessionAccess, sessionId: SessionId): HostObservable<boolean> => {
    let observable = liveObservables.get(sessionId)
    if (observable === undefined) {
      observable = {
        getSnapshot: () => live.isWritable(sessionId),
        subscribe: listener => live.subscribe(listener),
      }
      liveObservables.set(sessionId, observable)
    }
    return observable
  }
  const source: ClientRemoteAccess['source'] = (kind, id, action) => {
    if (policy === undefined || kind !== 'session' || !SESSION_WRITABLE_ACTIONS.has(action)) return unavailable
    if ('sessionId' in policy) return id === policy.sessionId ? policy.writable : unavailable
    return liveObservableFor(policy, id as SessionId)
  }
  const access: ClientRemoteAccess = {
    source,
    whenAccess: () => () => {},
    whenResourceAccess: (kind, id, action, callback) => whenAllowed(ctx, source(kind, id, action), callback, 'Projects private session access'),
  }
  ctx.provide('remoteAccess', access)
}
