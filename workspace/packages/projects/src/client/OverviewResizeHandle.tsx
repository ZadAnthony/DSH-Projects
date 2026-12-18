import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

export interface OverviewResizeHandleProps {
  readonly width: number
  readonly min: number
  readonly max: number
  readonly onResize: (width: number) => void
  /**
   * Optional direct DOM preview callback invoked at most once per animation frame
   * while dragging; when supplied, React state is committed once on drag end via `onResize`.
   */
  readonly onLiveResize?: (width: number) => void
  readonly label: string
  readonly controls?: string
  readonly formatValue?: (width: number) => string
  readonly disabled?: boolean
}

interface Drag {
  readonly pointerId: number
  readonly startX: number
  readonly startWidth: number
  readonly target: HTMLDivElement
  lastLiveWidth: number | undefined
  flushedLiveWidth: number | undefined
  rafId: number | undefined
}

const keyboardStep = 16
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** 右侧概览的物理分隔线；布局、有效边界和宽度保存由调用方负责。 */
export function OverviewResizeHandle({ width, min, max, onResize, onLiveResize, label, controls, formatValue, disabled = false }: OverviewResizeHandleProps): ReactNode {
  const drag = useRef<Drag | null>(null)
  const [dragging, setDragging] = useState(false)
  const enabled = !disabled && max > min
  const value = clamp(width, min, max)
  const latestCallbacks = useRef({ onResize, onLiveResize, value })
  latestCallbacks.current = { onResize, onLiveResize, value }

  const endDrag = useCallback((pointerId?: number, updateState = true) => {
    const active = drag.current
    if (!active || (pointerId !== undefined && pointerId !== active.pointerId)) return
    drag.current = null
    if (active.rafId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(active.rafId)
      active.rafId = undefined
    }
    if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
    if (updateState) {
      const { onResize: commitResize, onLiveResize: liveResize, value: currentValue } = latestCallbacks.current
      if (active.lastLiveWidth !== undefined) {
        if (active.flushedLiveWidth !== active.lastLiveWidth) {
          liveResize?.(active.lastLiveWidth)
          active.flushedLiveWidth = active.lastLiveWidth
        }
        if (active.lastLiveWidth !== currentValue) {
          commitResize(active.lastLiveWidth)
        }
      }
      setDragging(false)
    }
  }, [])

  useEffect(() => { if (!enabled) endDrag() }, [enabled, endDrag])
  useEffect(() => () => endDrag(undefined, false), [endDrag])

  return <div className="dsh-projects__overview-resizer" data-dragging={dragging ? 'true' : 'false'}
    role="separator" aria-orientation="vertical" aria-label={label} aria-controls={controls}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={formatValue?.(value)}
    aria-disabled={!enabled || undefined} tabIndex={enabled ? 0 : -1}
    onPointerDown={event => {
      if (!enabled || drag.current || event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: value,
        target: event.currentTarget,
        lastLiveWidth: undefined,
        flushedLiveWidth: undefined,
        rafId: undefined,
      }
      setDragging(true)
    }}
    onPointerMove={event => {
      const active = drag.current
      if (!enabled || !active || event.pointerId !== active.pointerId) return
      event.preventDefault()
      const next = clamp(active.startWidth + active.startX - event.clientX, min, max)
      if (onLiveResize === undefined) {
        if (next !== value) onResize(next)
        return
      }
      const previousLive = active.lastLiveWidth ?? active.startWidth
      if (next === previousLive) return
      active.lastLiveWidth = next
      active.target.setAttribute('aria-valuenow', String(next))
      if (formatValue !== undefined) active.target.setAttribute('aria-valuetext', formatValue(next))
      if (typeof requestAnimationFrame === 'function') {
        if (active.rafId === undefined) {
          active.rafId = requestAnimationFrame(() => {
            if (drag.current !== active) return
            active.rafId = undefined
            const targetWidth = active.lastLiveWidth
            if (targetWidth !== undefined && active.flushedLiveWidth !== targetWidth) {
              active.flushedLiveWidth = targetWidth
              latestCallbacks.current.onLiveResize?.(targetWidth)
            }
          })
        }
      } else {
        active.flushedLiveWidth = next
        onLiveResize(next)
      }
    }}
    onPointerUp={event => endDrag(event.pointerId)}
    onPointerCancel={event => endDrag(event.pointerId)}
    onLostPointerCapture={event => endDrag(event.pointerId)}
    onKeyDown={event => {
      if (!enabled) return
      let next: number
      switch (event.key) {
        case 'ArrowLeft': next = value + keyboardStep; break
        case 'ArrowRight': next = value - keyboardStep; break
        case 'Home': next = min; break
        case 'End': next = max; break
        default: return
      }
      event.preventDefault()
      next = clamp(next, min, max)
      if (next !== value) onResize(next)
    }} />
}
