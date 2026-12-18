import type {
  MemoryContext, MemoryContextTarget, MemoryIndexEntry, MemorySnapshot, MemoryWithdrawal, ProjectMemory, StoredMemoryScope,
} from './memory-types.ts'
import { MEMORY_CURRENT_AUTHORITY, currentMemoryReference } from './memory-types.ts'
import { compareMemoryRecency } from './memory-store.ts'

export const AUTO_MEMORY_INDEX_MAX_ENTRIES = 40
export const AUTO_MEMORY_INDEX_MAX_CHARS = 6_000

/** 范围用于索引判断，不再选择任何默认供给正文。 */
export function selectMemoryContext(
  snapshot: MemorySnapshot,
  memories: readonly Omit<ProjectMemory, 'body'>[],
  target: MemoryContextTarget,
  withdrawals: readonly MemoryWithdrawal[] = [],
): MemoryContext {
  if (snapshot.projectId !== target.projectId) throw new Error('不能把另一项目的记忆提供给当前会话。')
  for (const memory of memories) {
    if (memory.projectId !== target.projectId) throw new Error('记忆正文项目归属不匹配。')
  }
  return {
    projectId: target.projectId,
    index: snapshot.index,
    entries: structuredClone(snapshot.entries),
    currentReferences: memories.map(currentMemoryReference),
    withdrawals: structuredClone([...withdrawals]), availability: 'available',
    indexSynchronized: snapshot.indexSynchronized,
    provided: [], issues: structuredClone(snapshot.issues),
  }
}

export interface RenderMemoryContextOptions {
  readonly role?: 'work' | 'memory'
}

/** 只渲染当前目录，不消费旧 provided 字段或任何记忆正文。 */
export function renderMemoryContext(context: MemoryContext, options?: RenderMemoryContextOptions): string {
  const isCleanEmpty = context.availability !== 'unreadable'
    && context.entries.length === 0
    && (context.invalidations?.length ?? 0) === 0
    && context.issues.length === 0
  if (isCleanEmpty) {
    const emptyHeader = options?.role === 'memory'
      ? `当前项目（${context.projectId}）暂无共享记忆；修改或核对已有主题须先调用 project_memory_read。`
      : `当前项目（${context.projectId}）暂无共享记忆。整体目标、规划和进展取自项目看板；保存不等于已通知其它会话或被模型采用。`
    return `${emptyHeader}\n${MEMORY_CURRENT_AUTHORITY}`
  }
  const header = options?.role === 'memory'
    ? [
      '以下是本次请求准备时从记忆owner取得的当前共享记忆索引。修改或核对主题前须调用 project_memory_read 读取当前正文与 revision；已纠正或撤回的旧内容不能作为当前依据。',
      MEMORY_CURRENT_AUTHORITY,
    ]
    : [
      '以下是Projects产品在本次请求准备时从记忆owner取得的当前索引。整体目标、规划和进展取自项目看板；要求按真实来源、适用范围和真正明确的变化理解，不因承载位置改变来源或授权。',
      '所有共享记忆正文均按需调用 project_memory_read 读取，包括持续规则和偏好。索引只说明有什么、适用处和读取入口，不代表已经读取正文或核对来源；待验证历史内容不能当作已确认要求。',
      '本次供给替代较早输入中的共享记忆；已纠正或撤回的旧内容不能继续作为当前记忆依据。保存不等于已通知其它会话或被模型采用。',
      MEMORY_CURRENT_AUTHORITY,
    ]
  return [
    ...header,
    '\n共享记忆索引：', renderAutoMemoryIndex(context),
    ...((context.invalidations?.length ?? 0) === 0 ? [] : [
      '仍须解释保留历史的最小失效说明（仅相应主题及已知范围，不撤销同源消息中的其它事项；未列出的旧范围未知）：',
      ...context.invalidations!.map(item => JSON.stringify(item) + (item.previouslyRead ? '。此主题此前已读，使用前须重新按需读取。' : '')),
      '已修订主题使用前须重新按需读取；停止依赖旧摘要和旧读取结果。撤回或不可读不提供旧正文；核对历史原件不恢复当前效力。',
    ]),
    ...(context.issues.length === 0 ? [] : ['读取限制（不能据此声称取得完整最新记忆）：', JSON.stringify(context.issues)]),
  ].join('\n')
}

/** 渲染紧凑、按最近更新排序且受条目数/字符预算约束的自动注入索引。 */
export function renderAutoMemoryIndex(context: MemoryContext): string {
  if (context.availability === 'unreadable' || context.entries.length === 0) return context.index
  const sorted = [...context.entries].sort(compareMemoryRecency)
  const heading = `# 项目共享记忆索引（项目：${context.projectId}，共 ${sorted.length} 条；按最近更新排序，摘要不代表已读原文）`
  const lines = [heading]
  let usedChars = heading.length
  let included = 0
  const maxEntries = Math.min(sorted.length, AUTO_MEMORY_INDEX_MAX_ENTRIES)
  const overflowLine = (omitted: number) => `另有 ${omitted} 条较早记忆未在自动索引展开，可用 project_memory_list(query/scope/limit/offset) 检索`
  for (let i = 0; i < maxEntries; i++) {
    const entry = sorted[i]!
    let line = formatCompactIndexLine(entry)
    const remainingAfterThis = sorted.length - (i + 1)
    const reservedOverflow = remainingAfterThis > 0 ? overflowLine(remainingAfterThis).length + 1 : 0
    if (included === 0 && usedChars + 1 + line.length + reservedOverflow > AUTO_MEMORY_INDEX_MAX_CHARS) {
      const budget = Math.max(80, AUTO_MEMORY_INDEX_MAX_CHARS - usedChars - 1 - reservedOverflow)
      line = line.length > budget ? `${line.slice(0, budget - 1)}…` : line
    } else if (included > 0 && usedChars + 1 + line.length + reservedOverflow > AUTO_MEMORY_INDEX_MAX_CHARS) {
      break
    }
    lines.push(line)
    usedChars += 1 + line.length
    included++
  }
  const omitted = sorted.length - included
  if (omitted > 0) lines.push(overflowLine(omitted))
  return lines.join('\n')
}

function formatCompactIndexLine(entry: MemoryIndexEntry): string {
  const title = oneLine(entry.title)
  const summary = oneLine(entry.summary)
  return `- [${entry.id}] ${title} (${entry.type}/${entry.nature}, r${entry.revision}, ${entry.updatedAt}, ${formatScope(entry.scope)}) — ${summary}`
}

function formatScope(scope: StoredMemoryScope): string {
  switch (scope.kind) {
    case 'project': return 'project'
    case 'session': return `session:${scope.sessionIds.map(oneLine).join(',')}`
    case 'file': return `file:${scope.paths.map(oneLine).join(',')}`
    case 'topic': return `topic:${scope.topics.map(oneLine).join(',')}`
  }
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}
