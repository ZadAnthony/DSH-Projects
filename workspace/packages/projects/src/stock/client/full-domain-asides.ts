/** Aside focus, retention, and pure subagent ancestry/catalog verification helpers for FullProjectClientDomain. */
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { ProjectDetail } from '../../public-types.ts'
import type { NativeProjectSource } from '../../shared/source-types.ts'
import type { ProjectUiCarrierAddress, ProjectUiSubagentInfo } from '../ui-host/types.ts'
import type { CarrierAddress } from './draft/types.ts'
import type { ProjectConversationPresentation } from './product/index.tsx'
import type { ProjectFileBinding } from './read/index.tsx'
import type { ProjectSessions } from './sessions.ts'
import { sameSubagentAddress } from './subagent/index.tsx'

export const MAX_RETAINED_CHILD_ASIDES = 4

export type Focus = ProjectConversationPresentation['focus']

export interface SourceFocusIntent {
  readonly revision: number
  readonly detail: ProjectDetail
  readonly source: NativeProjectSource
  /** Exact navigation produced by this source gesture, not a coincident coordinate prop. */
  readonly coordinate?: string
}

export interface ProjectConversationIdentity {
  readonly projectName: string
  readonly role: 'main' | 'execution'
  readonly projectId?: string
  readonly logicalSessionId?: string
  readonly detail?: ProjectDetail
}

export interface ProjectChildAside {
  readonly key: string
  readonly address: SubagentAddress
  readonly rootProof: CarrierAddress
  readonly childSource: ProjectFileBinding
  readonly detail: ProjectDetail
}

export interface AsideReturnFocus {
  readonly opener?: HTMLElement
  readonly root?: CarrierAddress
  readonly rootWasCurrent: boolean
}

export function coordinateFocusKey(sessionId: string, focus: NonNullable<Focus>): string {
  return JSON.stringify([sessionId, focus.id, focus.eventSeq, focus.messageId ?? null])
}

export async function painted(signal?: AbortSignal): Promise<void> {
  for (let count = 0; count < 2; count++) {
    signal?.throwIfAborted()
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }
  signal?.throwIfAborted()
}

export function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined
}

/** Native visibility plus the collapsible ancestors not represented by computed display in jsdom. */
export function usableAsideFocus(element: HTMLElement, container: HTMLElement): boolean {
  if (!element.isConnected || !container.contains(element) || element.matches(':disabled, [aria-disabled="true"]')) return false
  if (element.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]') !== null) return false
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
    const style = element.ownerDocument.defaultView?.getComputedStyle(node)
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.opacity === '0' || style?.contentVisibility === 'hidden') return false
    if (node.tagName === 'DETAILS' && !node.hasAttribute('open') && !node.querySelector(':scope > summary')?.contains(element)) return false
  }
  return true
}

function isSubagentMode(mode: string): mode is SubagentAddress['mode'] {
  return mode === 'one-shot' || mode === 'continuable' || mode === 'unknown'
}

export function normalizeSubagentAddress(address: SubagentAddress): SubagentAddress {
  const frozen = Object.freeze({ ...address })
  if (!frozen.parentSessionId || !frozen.childSessionId || frozen.parentSessionId === frozen.childSessionId
    || !isSubagentMode(frozen.mode)) {
    throw new Error('PROJECT_SUBAGENT_IDENTITY_INVALID')
  }
  return frozen
}

export function subagentAsideKey(address: SubagentAddress, rootProof: CarrierAddress): string {
  return JSON.stringify([
    address.parentSessionId, address.childSessionId, address.mode,
    rootProof.hostSessionId, rootProof.sessionCreatedAt, rootProof.carrierEpoch,
  ])
}

type ProjectionsBySession = ReturnType<ProjectSessions['list']['getSnapshot']>['projectionsBySession']

export interface ResolvedSubagentRootProof {
  readonly rootProof: CarrierAddress
  readonly hints: readonly ProjectUiSubagentInfo[]
  readonly unchangedCatalogs: readonly (() => boolean)[]
}

/**
 * Locate the candidate root carrier for a subagent aside from already-open child asides,
 * direct Project carriers, or captured native subagentCatalog projections.
 */
export function resolveSubagentRootProof(options: {
  readonly address: SubagentAddress
  readonly childAsides: readonly ProjectChildAside[]
  readonly resolveCarrierAddress: (sessionId: SessionId) => CarrierAddress | undefined
  readonly getProjectionsBySession: () => ProjectionsBySession
}): ResolvedSubagentRootProof {
  const { address, childAsides, resolveCarrierAddress, getProjectionsBySession } = options
  const parentAside = childAsides.find(row => row.address.childSessionId === address.parentSessionId)
  const hints: ProjectUiSubagentInfo[] = []
  const unchangedCatalogs: Array<() => boolean> = []
  if (parentAside !== undefined) return { rootProof: parentAside.rootProof, hints, unchangedCatalogs }
  const directRoot = resolveCarrierAddress(address.parentSessionId)
  if (directRoot !== undefined) return { rootProof: directRoot, hints, unchangedCatalogs }

  const snapshots = getProjectionsBySession()
  const hint = (parentId: SessionId, childId: SessionId, mode?: SubagentAddress['mode']): ProjectUiSubagentInfo => {
    const catalog = snapshots[parentId]?.values.subagentCatalog
    const entries = catalog?.filter(row => row.id === childId) ?? []
    const row = entries[0]
    if (entries.length !== 1 || row === undefined || !Number.isFinite(row.createdAt)
      || !isSubagentMode(row.mode) || mode !== undefined && row.mode !== mode) {
      throw new Error('PROJECT_SUBAGENT_ANCESTRY_UNCONFIRMED')
    }
    unchangedCatalogs.push(() => getProjectionsBySession()[parentId]?.values.subagentCatalog === catalog)
    const proof: ProjectUiSubagentInfo = {
      address: { parentSessionId: parentId, childSessionId: childId, mode: row.mode },
      sessionCreatedAt: row.createdAt,
    }
    hints.push(proof)
    return proof
  }

  hint(address.parentSessionId, address.childSessionId, address.mode)
  const seen = new Set<string>([address.childSessionId])
  let cursor = address.parentSessionId
  for (;;) {
    if (seen.has(cursor)) throw new Error('PROJECT_SUBAGENT_ANCESTRY_CYCLIC')
    seen.add(cursor)
    const root = resolveCarrierAddress(cursor)
    if (root !== undefined) return { rootProof: root, hints, unchangedCatalogs }
    const parents = Object.entries(snapshots).flatMap(([parentId, snapshot]) =>
      (snapshot.values.subagentCatalog ?? []).filter(row => row.id === cursor).map(() => SessionId(parentId)))
    const [parentId] = parents
    if (parents.length !== 1 || parentId === undefined) throw new Error('PROJECT_SUBAGENT_ANCESTRY_UNCONFIRMED')
    cursor = hint(parentId, cursor).address.parentSessionId
  }
}

/** Verify that the host subagent catalog proves a unique acyclic ancestry chain back to the root carrier. */
export function verifySubagentCatalogAncestry(
  catalog: readonly ProjectUiSubagentInfo[],
  address: SubagentAddress,
  rootHostSessionId: string,
  hints: readonly ProjectUiSubagentInfo[],
): ProjectUiSubagentInfo {
  const info = catalog.find(row => sameSubagentAddress(row.address, address))
  if (info === undefined) throw new Error('PROJECT_SUBAGENT_ADDRESS_NOT_CONFIRMED')
  let cursor = address.childSessionId
  const ancestors = new Set<string>()
  while (cursor !== rootHostSessionId) {
    if (ancestors.has(cursor)) throw new Error('PROJECT_SUBAGENT_ANCESTRY_CYCLIC')
    ancestors.add(cursor)
    const rows = catalog.filter(row => row.address.childSessionId === cursor)
    const edge = rows[0]
    const expected = hints.find(row => row.address.childSessionId === cursor)
    if (rows.length !== 1 || edge === undefined || !Number.isFinite(edge.sessionCreatedAt)
      || expected !== undefined && (!sameSubagentAddress(edge.address, expected.address) || edge.sessionCreatedAt !== expected.sessionCreatedAt)) {
      throw new Error('PROJECT_SUBAGENT_ANCESTRY_UNCONFIRMED')
    }
    cursor = edge.address.parentSessionId
  }
  return info
}

/** Verify that the child's resolved carrier still matches the root owner and catalog creation timestamp. */
export function verifySubagentCarrierOwner(
  carrier: ProjectUiCarrierAddress,
  address: SubagentAddress,
  rootProof: CarrierAddress,
  info: ProjectUiSubagentInfo,
  existing: ProjectChildAside | undefined,
): void {
  if (carrier.hostSessionId !== address.childSessionId || carrier.projectId !== rootProof.projectId
    || carrier.logicalSessionId !== rootProof.logicalSessionId || carrier.sessionCreatedAt !== info.sessionCreatedAt
    || carrier.carrierEpoch !== rootProof.carrierEpoch
    || existing !== undefined && existing.childSource.sessionCreatedAt !== info.sessionCreatedAt) {
    throw new Error('PROJECT_SUBAGENT_OWNER_CHANGED')
  }
}
