import { memo, useCallback, useMemo } from 'react'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChatNodeViewProps, PresentationInjected, TurnTailOwnerProps } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'
import type { ProjectReplyLinkSource } from '../../../../../../client/ProjectReplySessionLinks.tsx'

type AssistantNodeViewProps = ChatNodeViewProps<'assistant-step'> & InjectFace<PresentationInjected> & {
  readonly replySessionLinkSource?: ProjectReplyLinkSource | undefined
}

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, groupPart, useDisclosure, useTurnData, turnProcess, openFile, loadImage, renderFactorySlot, fileMentions, usePresentation, t, replySessionLinkSource,
}: AssistantNodeViewProps) {
  const data = node.data
  const renderMessageImages = useCallback<import('../contract/slots.ts').RenderMessageImages>(
    owner => renderFactorySlot('conversation.images.content', { ...owner, loadImage }), [renderFactorySlot, loadImage])
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions?.(owner),
    [fileMentions, owner],
  )
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && turnProcess.spec.answerStep === data.step
    && turnProcess.spec.inlineReasoning
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  return (
    <AssistantMarkdown
      blocks={data.blocks}
      groupPart={groupPart}
      useDisclosure={useDisclosure}
      streaming={data.status === 'running'}
      replyLinksSettled={data.status === 'settled' && data.finalNode?.messageId !== undefined}
      replySessionLinkSource={replySessionLinkSource}
      interrupted={data.status === 'interrupted'}
      renderMessageImages={renderMessageImages}
      reasoningHidden={reasoningHidden}
      usePresentation={usePresentation}
      revealProcess={revealProcess}
      mentions={mentions}
      t={t}
    />
  )
})
