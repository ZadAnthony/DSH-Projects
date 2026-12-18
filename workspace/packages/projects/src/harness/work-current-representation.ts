/** Request-only references to complete, verified current or warm-prefix supplies. Canonical tool results stay intact. */
import { isDeepStrictEqual } from 'node:util'
import type { RequestCandidateMessage, RequestCurrentBlock } from '../stock/request/harness.ts'
import type { ProjectInstructions, SessionInstructions } from '../features/settings/types.ts'
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'

type Value = Record<string, unknown>
export interface WorkInstructionSupply {
  readonly sectionName: string
  readonly sectionText: string
  readonly value: ProjectInstructions | SessionInstructions
}
export interface WorkCurrentSupply {
  readonly sessionId?: string
  readonly instructions: readonly WorkInstructionSupply[]
  /** All non-empty rendered project/session instruction sections for this turn (including unreadable notices). */
  readonly instructionSections?: readonly string[]
  /** Previously supplied available instructions on this agent (warm turns). */
  readonly historicalInstructions?: readonly WorkInstructionSupply[]
  readonly currentBlocks: readonly RequestCurrentBlock[]
  readonly invocationInputs?: { readonly key: string; readonly value: readonly unknown[] }
}
export type WorkCurrentSupplyReader = () => WorkCurrentSupply | undefined

const AVAILABLE_INSTRUCTION_SOURCE = '以下为用户补充的保存原文，用于本项目要求与具体分工，不覆盖开发者内置职责、边界和工作标准；承载位置不产生新授权'
const UNAVAILABLE_INSTRUCTION_SOURCE = '以下为系统读取状态，来源为当前指令设置读取；不是用户保存原文，也不表示指令已清空'

function instructionHeaderPrefix(
  scope: { readonly projectId: string; readonly sessionId?: string },
  local: boolean,
): string {
  return `${local ? '当前单会话用户补充指令' : '当前项目用户补充指令/共享约定'}（适用对象：${JSON.stringify(scope)}；`
}

/** Shared canonical rendering for available project/session user-supplement instructions. */
export function formatAvailableInstructionSection(
  scope: { readonly projectId: string; readonly sessionId?: string },
  body: string,
  local: boolean,
  revision?: number,
): string {
  const rev = revision !== undefined && Number.isSafeInteger(revision) ? `revision：${revision}；` : ''
  return `${instructionHeaderPrefix(scope, local)}${rev}${AVAILABLE_INSTRUCTION_SOURCE}）：\n${body}`
}

function findSectionAtBoundary(text: string, needle: string): number {
  let from = 0
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from)
    if (idx < 0) return -1
    const startOk = idx === 0 || text.slice(idx - 2, idx) === '\n\n'
    const end = idx + needle.length
    const endOk = end === text.length || text.slice(end, end + 2) === '\n\n'
    if (startOk && endOk) return idx
    from = idx + 1
  }
  return -1
}

function findHeaderAtBoundary(text: string, prefix: string): number {
  let from = 0
  while (from <= text.length - prefix.length) {
    const idx = text.indexOf(prefix, from)
    if (idx < 0) return -1
    if (idx === 0 || text.slice(idx - 2, idx) === '\n\n') return idx
    from = idx + 1
  }
  return -1
}

function extractEarlierInstructionSlot(
  earlierSystem: string,
  latestSystem: string | undefined,
  currentSections: readonly string[],
  projectId: string,
  sessionId?: string,
): string | undefined {
  if (latestSystem === undefined) return undefined
  if (currentSections.length > 0) {
    const curSlot = currentSections.join('\n\n')
    const slotStart = findSectionAtBoundary(latestSystem, curSlot)
    if (slotStart < 0) return undefined
    const preSlot = latestSystem.slice(0, slotStart)
    const tailAfterSlot = latestSystem.slice(slotStart + curSlot.length)
    if (earlierSystem.length < preSlot.length + tailAfterSlot.length) return undefined
    if (!earlierSystem.startsWith(preSlot) || !earlierSystem.endsWith(tailAfterSlot)) return undefined
    return earlierSystem.slice(preSlot.length, earlierSystem.length - tailAfterSlot.length)
  }
  const projectPrefix = instructionHeaderPrefix({ projectId }, false)
  const sessionPrefix = sessionId === undefined
    ? `当前单会话用户补充指令（适用对象：{"projectId":${JSON.stringify(projectId)},"sessionId":`
    : instructionHeaderPrefix({ projectId, sessionId }, true)
  const pIdx = findHeaderAtBoundary(earlierSystem, projectPrefix)
  const sIdx = findHeaderAtBoundary(earlierSystem, sessionPrefix)
  const slotStart = pIdx >= 0 && (sIdx < 0 || pIdx < sIdx) ? pIdx : sIdx
  if (slotStart < 0) return undefined
  const pre = slotStart === 0 ? '' : earlierSystem.slice(0, slotStart - 2)
  let preSlot: string
  let tailAfterSlot: string
  if (pre === '') {
    preSlot = ''
    tailAfterSlot = latestSystem === '' ? '' : `\n\n${latestSystem}`
  } else if (latestSystem === pre) {
    preSlot = `${pre}\n\n`
    tailAfterSlot = ''
  } else if (latestSystem.startsWith(`${pre}\n\n`)) {
    preSlot = `${pre}\n\n`
    tailAfterSlot = latestSystem.slice(pre.length)
  } else {
    return undefined
  }
  if (earlierSystem.length < preSlot.length + tailAfterSlot.length) return undefined
  if (!earlierSystem.startsWith(preSlot) || !earlierSystem.endsWith(tailAfterSlot)) return undefined
  return earlierSystem.slice(preSlot.length, earlierSystem.length - tailAfterSlot.length)
}

function slotContainsExactInstructionSection(
  slot: string,
  sectionText: string,
  local: boolean,
  projectId: string,
  sessionId?: string,
): boolean {
  if (slot === sectionText) return true
  if (!local) {
    const rest = slot.startsWith(`${sectionText}\n\n`) ? slot.slice(sectionText.length + 2) : undefined
    if (rest === undefined) return false
    const sessionPrefix = sessionId === undefined
      ? `当前单会话用户补充指令（适用对象：{"projectId":${JSON.stringify(projectId)},"sessionId":`
      : instructionHeaderPrefix({ projectId, sessionId }, true)
    if (!rest.startsWith(sessionPrefix)) return false
    const lineEnd = rest.indexOf('\n')
    if (lineEnd < 0) return false
    const headerLine = rest.slice(0, lineEnd)
    return headerLine.endsWith(`；${AVAILABLE_INSTRUCTION_SOURCE}）：`)
      || headerLine.endsWith(`；${UNAVAILABLE_INSTRUCTION_SOURCE}）：`)
  }
  const projectPrefix = instructionHeaderPrefix({ projectId }, false)
  return slot.startsWith(projectPrefix) && slot.endsWith(`\n\n${sectionText}`)
}

/** Each invocation closes over one prepare's snapshots and verifies keepers present in this candidate. */
export function prepareWorkCurrentRepresentation(projectId: string, history: readonly RequestCandidateMessage[], supply?: WorkCurrentSupply): (tool: string | undefined, input: unknown) => unknown {
  if (supply === undefined) return (_tool, input) => input
  const systemMessages = history.flatMap(({ message }) => {
    if (message.role !== 'system') return []
    const texts = message.content.flatMap(block => block.type === 'text' && block.text.length > 0 ? [block.text] : [])
    return texts.length > 0 ? [texts.join('')] : []
  })
  const latestSystem = systemMessages.at(-1)
  const earlierSystems = systemMessages.slice(0, -1)
  const currentSections = (supply.instructionSections ?? supply.instructions.map(item => item.sectionText))
    .filter(text => text.length > 0)
  const earlierSlots = earlierSystems.flatMap(sysText => {
    const slot = extractEarlierInstructionSlot(sysText, latestSystem, currentSections, projectId, supply.sessionId)
    return slot !== undefined && slot.length > 0 ? [slot] : []
  })
  const instructions = supply.instructions.filter(item => item.value.projectId === projectId
    && item.value.instructions.length > 0 && item.sectionText.length > 0
    && Number.isSafeInteger(item.value.revision)
    && latestSystem !== undefined && latestSystem.includes(item.sectionText))
  const historicalInstructions = (supply.historicalInstructions ?? []).filter(item => item.value.projectId === projectId
    && item.value.instructions.length > 0 && item.sectionText.length > 0
    && Number.isSafeInteger(item.value.revision)
    && earlierSlots.some(slot => slotContainsExactInstructionSection(slot, item.sectionText, 'sessionId' in item.value, projectId, supply.sessionId)))
  // Collect all verified projects currentBlock messages present in this candidate (both
  // warm-prefix historical copies and the latest copy) so earlier tool results never
  // flip back and forth between shortened refs and full JSON when blocks evolve.
  const blocks = history.flatMap(({ message, origin }) => {
    if (message.role !== 'user' || !('currentBlock' in message) || message.currentBlock?.producer !== 'projects') return []
    if (message.id === undefined || origin.kind === 'literal' && origin.history !== undefined) return []
    const source = record(message.source)
    if (source?.kind !== 'project-request-context' || source.producer !== 'projects'
      || source.projectId !== projectId || source.status !== 'available') return []
    if (message.content.length !== 1 || message.content[0]?.type !== 'text') return []
    const object = record(source.object)
    if (object?.key !== message.currentBlock.key) return []
    const text = message.content[0].text
    const parsed = parse(text) ?? parse(text.slice(text.lastIndexOf('\n') + 1))
    if (object.kind === 'overview') {
      if (parsed?.projectId !== projectId || record(parsed.block) === undefined) return []
      return [{ key: message.currentBlock.key, object, value: parsed, messageId: message.id }]
    }
    if (object.kind === 'runtime' && supply.invocationInputs?.key === message.currentBlock.key) {
      const invocationInputs = Array.isArray(parsed?.invocationInputs) ? parsed.invocationInputs : undefined
      if (invocationInputs === undefined) return []
      return [{ key: message.currentBlock.key, object, value: { invocationInputs }, messageId: message.id }]
    }
    return []
  })
  const instruction = (raw: unknown, target: Value): unknown => {
    const value = record(raw)
    if (value === undefined || partial(value)) return raw
    const matchTarget = (item: WorkInstructionSupply) => isDeepStrictEqual(item.value, value)
      && (target.kind === 'project' ? !('sessionId' in item.value)
        : target.kind === 'session' && 'sessionId' in item.value && item.value.sessionId === target.session_id)
    const keeper = instructions.find(matchTarget) ?? historicalInstructions.find(matchTarget)
    if (keeper !== undefined) {
      const { instructions: _body, ...metadata } = value
      return shorter(value, { ...metadata, instructions_ref: {
        keeper: 'sessionId' in keeper.value ? '本请求当前单会话用户补充指令' : '本请求当前项目用户补充指令/共享约定', range: '完整原文',
      } })
    }
    if (earlierSlots.length > 0 && value.projectId === projectId
      && typeof value.instructions === 'string' && value.instructions.length > 0
      && Number.isSafeInteger(value.revision)) {
      const local = target.kind === 'session'
      if (target.kind === 'project' && !('sessionId' in value)
        || local && typeof value.sessionId === 'string' && value.sessionId === target.session_id) {
        const scope = local ? { projectId, sessionId: value.sessionId as string } : { projectId }
        const withRevision = formatAvailableInstructionSection(scope, value.instructions, local, value.revision as number)
        const withoutRevision = formatAvailableInstructionSection(scope, value.instructions, local)
        if (earlierSlots.some(slot =>
          slotContainsExactInstructionSection(slot, withRevision, local, projectId, supply.sessionId)
          || slotContainsExactInstructionSection(slot, withoutRevision, local, projectId, supply.sessionId))) {
          const { instructions: _body, ...metadata } = value
          return shorter(value, { ...metadata, instructions_ref: {
            keeper: local ? '本请求当前单会话用户补充指令' : '本请求当前项目用户补充指令/共享约定', range: '完整原文',
          } })
        }
      }
    }
    return raw
  }
  const overviewBlock = (raw: unknown): unknown => {
    const value = record(raw)
    if (value === undefined || partial(value) || typeof value.id !== 'string' || typeof value.title !== 'string'
      || !Array.isArray(value.sources) || record(value.content) === undefined
      || typeof value.updatedAt !== 'string' || typeof value.updatedBySessionId !== 'string') return raw
    const keeper = blocks.find(block => block.object?.kind === 'overview'
      && block.key === `overview:${projectId}:block:${value.id}` && isDeepStrictEqual(block.value?.block, value))
    if (keeper === undefined) return raw
    const { content: _body, ...metadata } = value
    return shorter(value, { ...metadata, content_ref: { keeper: '本请求当前看板区块', projectId, blockId: value.id, range: '完整content' } })
  }
  const document = (raw: unknown): unknown => {
    const value = record(raw)
    if (value === undefined || partial(value) || value.projectId !== projectId || value.schemaVersion !== 2 || !Array.isArray(value.blocks)) return raw
    const original = value.blocks, projected = original.map(overviewBlock)
    return projected.every((block, index) => block === original[index]) ? raw : { ...value, blocks: projected }
  }
  return (tool, input) => {
    const value = record(input)
    if (value === undefined || partial(value)) return input
    if (tool === 'project_instructions_read' || tool === 'project_instructions_save') {
      if (value.projectId !== projectId || !Array.isArray(value.results)) return input
      const original = value.results, results = original.map(raw => {
        const row = record(raw), target = record(row?.target)
        if (row === undefined || target === undefined || partial(row)) return raw
        const field = row.kind === 'read' || row.kind === 'saved' ? 'value' : row.kind === 'conflict' ? 'current' : undefined
        if (field === undefined) return raw
        const projected = instruction(row[field], target)
        return projected === row[field] ? raw : { ...row, [field]: projected }
      })
      return results.every((row, index) => row === original[index]) ? input : { ...value, results }
    }
    if (tool === 'project_overview_put_block' || tool === 'project_overview_remove_block' || tool === 'project_overview_reorder') return document(input)
    if (tool === 'project_overview_read') {
      if (value.projectId !== projectId || value.documentStatus !== 'available') return input
      const projected = document(value.document)
      return projected === value.document ? input : { ...value, document: projected }
    }
    if (tool !== 'project_read' || record(value.project)?.id !== projectId) return input
    const overview = record(value.overview)
    const projectedDocument = overview?.status === 'available' && overview.projectId === projectId && !partial(overview) ? document(overview.document) : overview?.document
    const inputs = blocks.find(block => block.object?.kind === 'runtime' && block.key === supply?.invocationInputs?.key
      && Array.isArray(value.invocationInputs) && isDeepStrictEqual(block.value?.invocationInputs, value.invocationInputs))
    const originalInputs = { invocationInputs: value.invocationInputs }
    const projectedInputs = inputs === undefined ? originalInputs : shorter(originalInputs, { invocationInputs_ref: { keeper: '本请求系统提供的本处理轮真实输入来源', range: '完整invocationInputs' } })
    if (projectedDocument === overview?.document && projectedInputs === originalInputs) return input
    const { invocationInputs, ...rest } = value
    return { ...rest, ...(overview === undefined ? {} : { overview: projectedDocument === overview.document ? overview : { ...overview, document: projectedDocument } }),
      ...(Object.hasOwn(value, 'invocationInputs') ? projectedInputs : {}) }
  }
}

function partial(value: Value): boolean {
  return value.partial === true || value.status === 'partial' || value.complete === false || value.page_complete === true
    || value.format === 'projects-tool-read-page/v1' || value.kind === 'unknown' || value.kind === 'failed'
}
function record(value: unknown): Value | undefined { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Value : undefined }
function parse(value: string): Value | undefined { try { return record(JSON.parse(value)) } catch { return undefined } }
/** References must reduce the actual serialized content, never merely reduce marker counts. */
function shorter(original: Value, projected: Value): Value {
  const before = JSON.stringify(original), after = JSON.stringify(projected)
  if (after.length >= before.length || Buffer.byteLength(after) >= Buffer.byteLength(before)) return original
  return estimateContent([{ type: 'text', text: after }]) <= estimateContent([{ type: 'text', text: before }]) ? projected : original
}
