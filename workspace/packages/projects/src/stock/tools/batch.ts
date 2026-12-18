/*!
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Adapted from DeepSeek DSH 38a6a5c965aa99ab525161efb7cc5cf1fe62fced
packages/core/tools/src/batch.ts
*/
// MIT; adapted from DeepSeek DSH 38a6a5c965aa99ab525161efb7cc5cf1fe62fced packages/core/tools/src/batch.ts
/**
 * Schedules one assistant step's tool calls. Exclusive calls form barriers;
 * parallel calls use a bounded rolling pool and are reclassified before start.
 * Dispatch may overlap, while policy, results, and result context remain
 * model-ordered. Abort or an internal scheduler failure stops replenishment
 * and drains started calls.
 *
 * Abort records synthetic error results for skipped calls so replay stays
 * valid. A terminal scheduler failure rejects after draining; the owning step
 * records conservative recovery results before closing.
 * @module projects/tools/batch
 */

import { withProjectToolCall, bindProjectToolToken, releaseProjectToolToken, acquireProjectCommitReservation } from './runtime.ts'
import { isProjectStreamingToolBatch, PROJECT_STREAM_TOOL_BATCH, type ProjectToolBatchObservability } from './protocol.ts'
import type { ProjectDriverPersistence } from '../request/dispatch.ts'
import { createToolResultMessage, type ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import { TOOL_ABORTED_BEFORE_DISPATCH, type ToolBatchInput, type ToolExecutionInput, type ToolExecutionMode, type ToolExecutionResult, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** One tool call after argument parsing, ready to schedule. */
interface PlannedCall {
  block: ToolCallBlock
  parsedArguments: unknown
  exec: ToolExecutionInput
}

/** Settled dispatch awaiting model-order finalization. */
type Slot =
  | {
    kind: 'prepared'
    exec: ToolRunContext
    result: ToolExecutionResult
    needsPost: boolean
  }
  | { kind: 'skipped' }

/** One scheduler group outcome, including a drained cancellation. */
interface GroupOutcome {
  consumed: number
  aborted: boolean
  /** Whether any committed result carried {@link ToolExecutionResult.concludesTurn}. */
  concluded: boolean
}

/**
 * Schedule one assistant step's tool calls by their live concurrency mode.
 * Ordinary completion and abort commit started-call results in order. Abort
 * drains them, records synthetic results for unstarted calls, and returns with
 * the signal still aborted after accepting started-call context through the
 * caller-supplied acceptor (the machine stages it in its next-step inbox for the
 * step boundary). An internal scheduler failure stops new dispatches, drains
 * already-started dispatches, and rejects with the first failure. The owning
 * step supplies error results for requests without a committed outcome.
 * The committed step's AgentLoop driver boundary supplies the initiating Agent
 * that becomes each explicit {@link ToolExecutionInput.agent}.
 *
 * @param input - actual model batch, step admission, Agent, logging step and cancellation.
 * @param pipeline - selected executor's public invocation pipeline.
 * @param persistence - actual Projects writer for this Agent.
 * @param acceptContext - delivers ordered context after the corresponding result is committed.
 * @param maxParallel - selected executor's default root concurrency.
 */
export async function executeProjectToolBatch(
  input: ToolBatchInput,
  pipeline: ToolExecutionPipeline,
  persistence: ProjectDriverPersistence,
  acceptContext: (context: UserMessage) => void,
  maxParallel: () => number,
): Promise<{ concluded: boolean }> {
  const { calls: toolCalls, signal, agent, toolStep, log } = input
  if (agent === undefined || log === undefined) throw new Error('Projects durable tool batches require an Agent and committed model step')
  const { turn, step } = log
  const { session } = agent
  const maxParallelToolCalls = input.maxParallelToolCalls ?? maxParallel()
  if (!Number.isInteger(maxParallelToolCalls) || maxParallelToolCalls < 1) throw new RangeError('maxParallelToolCalls must be a positive integer')

  // Inputs are distinct because tools/execute wrappers may replace `exec.signal`.
  const planned: PlannedCall[] = toolCalls.map(block => {
    const parsedArguments = parseArguments(block.arguments)
    return {
      block,
      parsedArguments,
      exec: {
        callId: block.id,
        name: block.name,
        arguments: parsedArguments,
        agent,
        signal,
        ...toolStep === undefined ? {} : { toolStep },
      },
    }
  })

  const observability = isProjectStreamingToolBatch(input) ? input[PROJECT_STREAM_TOOL_BATCH].observability : undefined
  let next = 0
  let concluded = false
  while (next < planned.length) {
    // Commit before classifying again so registry changes affect unstarted calls.
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const first = planned[next]!
    const mode = pipeline.executionMode(first.exec).kind
    const group = mode === 'parallel' ? planned.slice(next) : [first]
    const outcome = await runGroup(
      pipeline, agent, turn, step, group, mode, signal, acceptContext, maxParallelToolCalls, persistence, observability,
    )
    next += outcome.consumed
    concluded ||= outcome.concluded
    if (outcome.aborted) {
      for (const call of planned.slice(next)) appendSkippedToolCall(session, turn, step, call.block, call.parsedArguments)
      return { concluded }
    }
  }
  return { concluded }
}

/** Parse model arguments, preserving invalid JSON as text and mapping empty input to `{}`. */
function parseArguments(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return raw
  }
}

/**
 * Run one exclusive barrier or parallel pool. Later calls are reclassified
 * before start; an exclusive reclassification waits for the current pool to
 * drain and remains for the caller's next barrier. Results and contexts commit
 * in model order. Abort stops starts, drains and commits started calls, accepts
 * their contexts into the owning batch, records results for skipped calls, and
 * returns an aborted outcome. Scheduler failure drains dispatches and rejects
 * for the owning step to record recovery results.
 */
async function runGroup(
  pipeline: ToolExecutionPipeline,
  agent: NonNullable<ToolBatchInput['agent']>,
  turn: number,
  step: number,
  group: PlannedCall[],
  mode: ToolExecutionMode['kind'],
  signal: AbortSignal,
  acceptContext: (context: UserMessage) => void,
  maxParallelToolCalls: number,
  persistence: ProjectDriverPersistence,
  observability?: ProjectToolBatchObservability,
): Promise<GroupOutcome> {
  const { session } = agent
  const slots: (Slot | undefined)[] = group.map(() => undefined)
  // Started slots retain their `tool/call` seq so the result can cite it.
  const callSeqs: Array<SessionSeq | undefined> = group.map(() => undefined)
  let nextToStart = 0
  let committed = 0
  let released = 0
  let started = 0
  let aborted: boolean = signal.aborted
  let concluded = false
  let schedulerFailure: { error: unknown } | undefined
  const throwSchedulerFailure = (): void => {
    if (schedulerFailure !== undefined) throw schedulerFailure.error
  }

  // `committed` advances only across contiguous model-order slots.
  const commitReady = async (): Promise<void> => {
    while (committed < group.length) {
      const slot = slots[committed]
      if (slot === undefined) break
      const call = group[committed]
      if (slot.kind === 'skipped') {
        persistence.assertHealthy()
        // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
        appendToolResult(session, turn, step, call!.block, skippedToolResult(), callSeqs[committed]!)
        committed++
        continue
      }
      const releaseCommitReservation = await acquireProjectCommitReservation(agent, slot.exec, async () => {
        if (committed > released) await flushCommitted()
        else await persistence.flush()
      })
      let result: ToolExecutionResult
      try {
        result = slot.needsPost
          ? await pipeline.complete(slot.exec, { kind: 'post-result', result: slot.result })
          : await pipeline.complete(slot.exec, { kind: 'final-result', result: slot.result })
      } finally {
        releaseCommitReservation()
      }
      // Native result observers contain their exceptions. The Projects writer's
      // sticky failure must nevertheless stop this carrier before another call.
      persistence.assertHealthy()
      // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
      appendToolResult(session, turn, step, call!.block, result, callSeqs[committed]!)
      for (const context of result.additionalContexts ?? []) acceptContext(context)
      concluded ||= result.concludesTurn === true
      committed++
    }
  }
  const flushCommitted = async (): Promise<void> => {
    if (released === committed) return
    await persistence.flush()
    // Original values are already recorded and the ordered results/contexts
    // are durable. Keep only outcomes still awaiting their own commit; a slow
    // later call must not hold every completed raw result in this group.
    while (released < committed) slots[released++] = undefined
  }

  const inFlight = new Map<number, Promise<number>>()
  const executions = new Set<import('@deepseek-ai/dsh-tools').ToolExecutionToken>()

  const startCall = async (index: number): Promise<void> => {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
    const call = group[index]!
    persistence.assertHealthy()
    const binding = { agent, callSeq: callSeqs[index]!, persistence, turn, step, ...observability }
    const prepared = await withProjectToolCall(binding, () => pipeline.prepare(call.exec))
    executions.add(prepared.exec.token)
    withProjectToolCall(binding, () => bindProjectToolToken(prepared.exec))
    throwSchedulerFailure()
    switch (prepared.kind) {
      case 'dispatch': {
        const promise = pipeline.dispatch(prepared.exec).then(
          (outcome) => {
            slots[index] = { kind: 'prepared', exec: prepared.exec, result: outcome.result, needsPost: outcome.kind === 'post-result' }
            return index
          },
          (error: unknown) => {
            schedulerFailure ??= { error }
            return index
          },
        )
        inFlight.set(index, promise)
        break
      }
      case 'post-result':
        slots[index] = { kind: 'prepared', exec: prepared.exec, result: prepared.result, needsPost: true }
        break
      case 'final-result':
        slots[index] = { kind: 'prepared', exec: prepared.exec, result: prepared.result, needsPost: false }
        break
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(prepared, 'tool-call scheduler prepare result')
    }
  }

  const fillPool = async (): Promise<void> => {
    while (!aborted && nextToStart < group.length && inFlight.size < maxParallelToolCalls) {
      // Re-read later modes after ordered commits so registry changes can create a barrier.
      const wave: number[] = []
      const capacity = maxParallelToolCalls - inFlight.size
      while (wave.length < capacity && nextToStart + wave.length < group.length) {
        const index = nextToStart + wave.length
        // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
        const nextCall = group[index]!
        if (index > 0 && mode === 'parallel'
          && pipeline.executionMode(nextCall.exec).kind !== 'parallel') break
        wave.push(index)
      }
      if (wave.length === 0) break

      // Append call/proposal events for the whole wave before one shared flush so
      // sibling launches never serialize behind per-call flushes.
      persistence.assertHealthy()
      for (const index of wave) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
        const call = group[index]!
        persistence.assertHealthy()
        callSeqs[index] = appendToolCall(session, turn, step, call.block, call.parsedArguments)
        started++
        nextToStart++
      }
      await persistence.flush()
      throwSchedulerFailure()
      if (signal.aborted) aborted = true

      for (const index of wave) {
        if (aborted) {
          slots[index] = { kind: 'skipped' }
          continue
        }
        await startCall(index)
        throwSchedulerFailure()
        // Abort may arrive while pre-execute awaits.
        if (signal.aborted) aborted = true
      }

      await commitReady()
      await flushCommitted()
      throwSchedulerFailure()
      if (signal.aborted) aborted = true
    }
  }

  // Ordered pre-execute may await; only dispatch/body overlaps. A scheduler
  // failure stops new dispatches and reaches the turn boundary after every
  // already-started dispatch settles.
  try {
    await fillPool()
    while (inFlight.size > 0) {
      const settledIndex = await Promise.race(inFlight.values())
      inFlight.delete(settledIndex)
      throwSchedulerFailure()
      await commitReady()
      await flushCommitted()
      throwSchedulerFailure()
      // Abort may arrive while a tool or ordered commit awaits.

      if (signal.aborted) aborted = true
      await fillPool()
    }
  } catch (error: unknown) {
    schedulerFailure ??= { error }
    await Promise.allSettled(inFlight.values())
    throw schedulerFailure.error
  } finally {
    for (const token of executions) releaseProjectToolToken(token)
  }

  if (aborted) {
    // Started calls and accepted context settle first; every remaining model
    // call then receives an ordered synthetic result before the turn aborts.
    for (const call of group.slice(started)) appendSkippedToolCall(session, turn, step, call.block, call.parsedArguments)
    return { consumed: group.length, aborted: true, concluded }
  }
  /* v8 ignore next -- unreachable: a non-aborted group commits every started call */
  if (committed !== started) throw new Error('tool-call scheduler: uncommitted settled calls')
  return { consumed: started, aborted: false, concluded }
}

/** Canonical synthetic result for a call skipped after cancellation before dispatch. */
function skippedToolResult(): ToolExecutionResult {
  return {
    content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
    isError: true,
    error: {
      message: 'tool call aborted before dispatch',
      info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
    },
  }
}

/** Append the durable call/result pair for a model call skipped after cancellation. */
function appendSkippedToolCall(session: Session, turn: number, step: number, block: ToolCallBlock, parsedArguments: unknown): void {
  const callSeq = appendToolCall(session, turn, step, block, parsedArguments)
  appendToolResult(session, turn, step, block, skippedToolResult(), callSeq)
}

/** Append a requested call and return the event seq that its result must cite. */
function appendToolCall(session: Session, turn: number, step: number, block: ToolCallBlock, parsedArguments: unknown): SessionSeq {
  const event = session.append('tool/call', { turn, step, callId: block.id, name: block.name, arguments: block.arguments })
  // Keep the actual parser output separate from the model's original string,
  // including invalid JSON and calls later skipped before body dispatch.
  session.append('projects/tool-proposal', {
    turn, step, startEventSeq: event.seq, callId: String(block.id), name: block.name,
    rawArguments: block.arguments, parsedArguments: parsedArguments as import('@deepseek-ai/dsh-util-values').JsonValue,
  })
  return event.seq
}

/** Append a model-ordered result linked to its call event. */
function appendToolResult(
  session: Session,
  turn: number,
  step: number,
  block: ToolCallBlock,
  result: ToolExecutionResult,
  callSeq: SessionSeq,
): void {
  const message = createToolResultMessage({
    callId: block.id,
    content: result.content,
    isError: result.isError,
  })
  session.append('tool/result', {
    turn, step,
    message,
    ...result.error?.info ? { error: result.error.info } : {},
    // The tool's private presentation payload (e.g. a result-time diff),
    // persisted so a UI bridge reproduces the card on replay.
    ...result.meta !== undefined ? { meta: result.meta } : {},
  }, { surfaceOp: 'append', sourceEventSeqs: [callSeq] })
}
