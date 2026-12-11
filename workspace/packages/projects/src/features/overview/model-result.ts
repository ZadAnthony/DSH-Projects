import { isDeepStrictEqual } from 'node:util'
import type { OverviewSourceView, OverviewView } from './contract.ts'
import { sourceIdentity } from './sources.ts'

export interface OverviewModelSourceLink { readonly sourceViewId: string }
export interface OverviewModelView extends Omit<OverviewView, 'blocks'> {
  readonly blocks: readonly {
    readonly block: OverviewView['blocks'][number]['block']
    readonly sources: readonly (OverviewSourceView | OverviewModelSourceLink)[]
  }[]
  readonly sourceViews?: readonly { readonly id: string; readonly view: OverviewSourceView }[]
  readonly sourceViewsNote?: string
}

export const OVERVIEW_MODEL_SOURCE_VIEW_GUIDANCE = 'sourceViewId is local to this result and refers to sourceViews; it grants no access. Use the view\'s original reference/links.'

/** Deduplicate identical available source cards across blocks when the resulting payload is strictly shorter. */
export function projectOverviewModelResult(value: OverviewView): OverviewModelView {
  if (Object.hasOwn(value, 'sourceViews') || Object.hasOwn(value, 'sourceViewsNote')) return value
  const groups = new Map<string, { view: OverviewSourceView; positions: [number, number][] }[]>()
  for (const [blockIndex, block] of value.blocks.entries()) {
    for (const [sourceIndex, view] of block.sources.entries()) {
      if (view.projectId !== value.projectId || view.status !== 'available' || !view.readAt || view.rows.length === 0) continue
      const key = sourceIdentity(view.reference), candidates = groups.get(key) ?? []
      let group = candidates.find(candidate => isDeepStrictEqual(candidate.view, view))
      if (group === undefined) { group = { view, positions: [] }; candidates.push(group); groups.set(key, candidates) }
      group.positions.push([blockIndex, sourceIndex])
    }
  }
  const sourceViews: { id: string; view: OverviewSourceView }[] = []
  const links = new Map<number, Map<number, string>>()
  for (const candidates of groups.values()) for (const group of candidates) {
    if (group.positions.length < 2) continue
    const id = `overview-source-${sourceViews.length + 1}`
    sourceViews.push({ id, view: group.view })
    for (const [blockIndex, sourceIndex] of group.positions) {
      const sources = links.get(blockIndex) ?? new Map<number, string>()
      sources.set(sourceIndex, id); links.set(blockIndex, sources)
    }
  }
  if (sourceViews.length === 0) return value
  const candidate: OverviewModelView = {
    ...value, sourceViews, sourceViewsNote: OVERVIEW_MODEL_SOURCE_VIEW_GUIDANCE,
    blocks: value.blocks.map((block, index) => {
      const sources = links.get(index)
      return sources === undefined ? block : { ...block, sources: block.sources.map((view, sourceIndex) => {
        const sourceViewId = sources.get(sourceIndex)
        return sourceViewId === undefined ? view : { sourceViewId }
      }) }
    }),
  }
  return JSON.stringify(candidate).length < JSON.stringify(value).length ? candidate : value
}
