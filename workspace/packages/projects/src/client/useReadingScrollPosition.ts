import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ReadingScrollPosition, TextReadingView } from './workflow-reading.ts'

export interface PageReadingPosition extends ReadingScrollPosition {
  readonly newPage?: true
}

export interface UseReadingScrollPositionOptions<TId, TPageKey, TContent> {
  readonly identity: TId
  /** Optional extra key that resets view state when changed (for example, a requested line). */
  readonly viewResetKey?: unknown
  readonly initialPageKey: TPageKey
  readonly pageKey: TPageKey | undefined
  readonly readyContent: TContent | undefined
  readonly markdown: boolean
  readonly canChangeView: boolean
  readonly initialScrollTop?: number | undefined
  readonly initialOuterScrollTop?: number | undefined
  readonly initialPresentation?: ReadingScrollPosition['presentation']
  readonly readerRef: RefObject<HTMLElement | null>
  readonly bodyRef: RefObject<HTMLDivElement | null>
  readonly onRestored?: (pageKey: TPageKey, position: ReadingScrollPosition) => void
  readonly onPositionChange?: (pageKey: TPageKey, position: ReadingScrollPosition, bodyScrolled: boolean) => void
}

export interface ReadingScrollPositionController<TPageKey> {
  readonly view: TextReadingView
  readonly rememberPosition: (bodyScrolled?: boolean) => void
  readonly changeView: (next: TextReadingView) => void
  readonly preparePage: (nextPageKey: TPageKey) => void
}

/**
 * Shared dual-container (outer reader + inner body) scroll restoration and reading/raw view switching
 * used by both ConversationFileReader and LibraryReader.
 */
export function useReadingScrollPosition<TId, TPageKey, TContent>({
  identity,
  viewResetKey,
  initialPageKey,
  pageKey,
  readyContent,
  markdown,
  canChangeView,
  initialScrollTop = 0,
  initialOuterScrollTop = 0,
  initialPresentation,
  readerRef,
  bodyRef,
  onRestored,
  onPositionChange,
}: UseReadingScrollPositionOptions<TId, TPageKey, TContent>): ReadingScrollPositionController<TPageKey> {
  const initialPosition = (): PageReadingPosition => ({
    scrollTop: initialScrollTop,
    outerScrollTop: initialOuterScrollTop,
    ...(initialPresentation === undefined ? {} : { presentation: initialPresentation }),
  })

  const [viewState, setViewState] = useState<{ readonly identity: TId; readonly view: TextReadingView }>({
    identity,
    view: initialPresentation?.view ?? 'reading',
  })

  const positionsRef = useRef<{ identity: TId; positions: Map<TPageKey, PageReadingPosition> }>({
    identity,
    positions: new Map([[initialPageKey, initialPosition()]]),
  })
  const restoredContentRef = useRef<TContent | undefined>(undefined)
  const restoredViewRef = useRef<TextReadingView | undefined>(undefined)

  if (positionsRef.current.identity !== identity) {
    positionsRef.current = {
      identity,
      positions: new Map([[initialPageKey, initialPosition()]]),
    }
    restoredContentRef.current = undefined
  }
  if (readyContent === undefined) {
    restoredContentRef.current = undefined
  }

  useEffect(() => {
    setViewState({ identity, view: initialPresentation?.view ?? 'reading' })
  }, [identity, viewResetKey])

  const view: TextReadingView = markdown
    ? (viewState.identity === identity ? viewState.view : (initialPresentation?.view ?? 'reading'))
    : 'raw'

  const callbacksRef = useRef({ onRestored, onPositionChange })
  callbacksRef.current = { onRestored, onPositionChange }

  useEffect(() => {
    if (
      readyContent === undefined ||
      pageKey === undefined ||
      bodyRef.current === null ||
      readerRef.current === null ||
      (restoredContentRef.current === readyContent && restoredViewRef.current === view)
    ) {
      return
    }
    const saved = positionsRef.current.positions.get(pageKey)
    const paired = saved?.presentation === undefined ? saved : saved.presentation.positions[view]
    bodyRef.current.scrollTop = paired?.scrollTop ?? 0
    if (saved?.newPage) {
      const bodyStart =
        bodyRef.current.getBoundingClientRect().top -
        readerRef.current.getBoundingClientRect().top +
        readerRef.current.scrollTop -
        readerRef.current.clientTop
      // 新页首行必须可见；已访问页与续读仍恢复各自原位置，不机械对齐到标题。
      readerRef.current.scrollTop = Math.min(paired?.outerScrollTop ?? 0, Math.max(0, bodyStart))
    } else {
      readerRef.current.scrollTop = paired?.outerScrollTop ?? 0
    }
    const scrollTop = bodyRef.current.scrollTop
    const outerScrollTop = readerRef.current.scrollTop
    const presentation =
      saved?.presentation === undefined
        ? undefined
        : { view, positions: { ...saved.presentation.positions, [view]: { scrollTop, outerScrollTop } } }
    const position: ReadingScrollPosition = {
      scrollTop,
      outerScrollTop,
      ...(presentation === undefined ? {} : { presentation }),
    }
    positionsRef.current.positions.set(pageKey, position)
    restoredContentRef.current = readyContent
    restoredViewRef.current = view
    callbacksRef.current.onRestored?.(pageKey, position)
  }, [identity, pageKey, readyContent, view, bodyRef, readerRef])

  const rememberPosition = (bodyScrolled = false): void => {
    // 等待／失败造成的尺寸收缩不能覆盖上次已读页；保存浏览器实际接受的成对位置。
    if (
      readyContent === undefined ||
      pageKey === undefined ||
      restoredContentRef.current !== readyContent ||
      restoredViewRef.current !== view ||
      bodyRef.current === null ||
      readerRef.current === null
    ) {
      return
    }
    const scrollTop = bodyRef.current.scrollTop
    const outerScrollTop = readerRef.current.scrollTop
    const saved = positionsRef.current.positions.get(pageKey)
    const presentation =
      saved?.presentation === undefined
        ? undefined
        : { view, positions: { ...saved.presentation.positions, [view]: { scrollTop, outerScrollTop } } }
    const position: ReadingScrollPosition = {
      scrollTop,
      outerScrollTop,
      ...(presentation === undefined ? {} : { presentation }),
    }
    positionsRef.current.positions.set(pageKey, position)
    callbacksRef.current.onPositionChange?.(pageKey, position, bodyScrolled)
  }

  const changeView = (next: TextReadingView): void => {
    if (next === view || !canChangeView || pageKey === undefined) return
    rememberPosition()
    const saved = positionsRef.current.positions.get(pageKey) ?? {
      scrollTop: bodyRef.current?.scrollTop ?? 0,
      outerScrollTop: readerRef.current?.scrollTop ?? 0,
    }
    positionsRef.current.positions.set(pageKey, {
      ...saved,
      presentation: {
        view: next,
        positions: {
          ...saved.presentation?.positions,
          [view]: { scrollTop: saved.scrollTop, outerScrollTop: saved.outerScrollTop ?? 0 },
        },
      },
    })
    setViewState({ identity, view: next })
  }

  const preparePage = (nextPageKey: TPageKey): void => {
    rememberPosition()
    if (!positionsRef.current.positions.has(nextPageKey)) {
      positionsRef.current.positions.set(nextPageKey, {
        scrollTop: 0,
        outerScrollTop: readerRef.current?.scrollTop ?? 0,
        newPage: true,
      })
    }
  }

  return { view, rememberPosition, changeView, preparePage }
}
