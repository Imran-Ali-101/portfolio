import { useEffect, useRef } from 'react'
import Home from './sections/Home'
import About from './sections/About'
import Projects from './sections/Projects'
import Skills from './sections/Skills'
import Services from './sections/Services'
import Contact from './sections/Contact'
import { NAV_ITEMS } from '../data/nav'
import './content.css'

const SECTIONS = {
  home: Home,
  about: About,
  projects: Projects,
  skills: Skills,
  services: Services,
  contact: Contact,
}

/*
 * Swipe navigation tuning (mobile). All gesture state lives in refs so pointer
 * moves never trigger a React render; only the committed section change does.
 *
 *   EDGE_GUARD     px from the left/right screen edge where a gesture is ignored
 *   AXIS_LOCK      px of travel before the gesture axis is decided
 *   COMMIT_DISTANCE / COMMIT_VELOCITY  a swipe commits on 50px of travel OR a
 *                                      0.4 px/ms flick (whichever comes first)
 *   PARALLAX       content follow factor while dragging
 *   RUBBER / RUBBER_MAX  rubber-band follow (x0.15, capped at 40px) past the
 *                        first/last item so the content resists instead of leaving
 */
const EDGE_GUARD = 24
const AXIS_LOCK = 8
const COMMIT_DISTANCE = 50
const COMMIT_VELOCITY = 0.4
const PARALLAX = 0.35
const RUBBER = 0.15
const RUBBER_MAX = 40
const SPRING_MS = 260
const CLICK_GUARD_MS = 400
const INTERACTIVE = 'input, textarea, select, button, a, [contenteditable]'

/**
 * Right-hand content surface. Swaps the active section based on the selected
 * nav item. The keyed wrapper remounts on every change so content.css can play
 * a single, calm entrance animation without any JS timing.
 *
 * On mobile it also accepts horizontal swipes: they drive the bottom-nav
 * lantern through `lantern:drag` / `lantern:dragend` window events and commit
 * the neighbouring section through onSelect().
 */
export default function ContentPanel({ item, activeId, onSelect }) {
  const Section = SECTIONS[item.id] ?? Home

  const mainRef = useRef(null)
  const parallaxRef = useRef(null)
  const gestureRef = useRef({
    pointerId: -1,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    axis: 'cancelled', // 'cancelled' | 'undecided' | 'x' | 'y'
  })
  // Set to 'next' | 'prev' immediately before a swipe commits so the render
  // that follows can pick the directional entrance class (see below).
  const swipeDirRef = useRef(null)
  const skipClickRef = useRef(false)
  const springTimerRef = useRef(0)
  const clickTimerRef = useRef(0)

  const index = Math.max(
    0,
    NAV_ITEMS.findIndex((nav) => nav.id === activeId),
  )

  // Clear the swipe direction once the new section has rendered, so the next
  // (non-swipe) navigation falls back to the regular fade-up entrance.
  useEffect(() => {
    swipeDirRef.current = null
  }, [activeId])

  useEffect(
    () => () => {
      window.clearTimeout(springTimerRef.current)
      window.clearTimeout(clickTimerRef.current)
    },
    [],
  )

  /** Spring the parallax wrapper back to rest (also used after a commit). */
  function springBack() {
    const el = parallaxRef.current
    if (!el) return
    window.clearTimeout(springTimerRef.current)
    el.style.transition = `transform ${SPRING_MS}ms ease-out`
    el.style.transform = ''
    springTimerRef.current = window.setTimeout(() => {
      const node = parallaxRef.current
      if (node) node.style.transition = ''
      springTimerRef.current = 0
    }, SPRING_MS + 60)
  }

  /** Rubber-banded parallax follow; direct style writes, no React state. */
  function applyParallax(dx) {
    const el = parallaxRef.current
    if (!el) return
    const atEdge =
      (index === 0 && dx > 0) || (index === NAV_ITEMS.length - 1 && dx < 0)
    let offset = dx * PARALLAX
    if (atEdge) {
      offset = Math.max(-RUBBER_MAX, Math.min(RUBBER_MAX, dx * RUBBER))
    }
    el.style.transition = 'none'
    el.style.transform = `translate3d(${offset.toFixed(2)}px, 0, 0)`
  }

  function handlePointerDown(event) {
    // Ignore secondary touches, mouse drags (desktop keeps text selection) ...
    if (event.isPrimary === false) return
    if (event.pointerType === 'mouse') return
    // ... gestures that start within 24px of a screen edge ...
    const x = event.clientX
    if (x <= EDGE_GUARD || x >= window.innerWidth - EDGE_GUARD) return
    // ... and gestures that start on something interactive.
    const target = event.target
    if (target && typeof target.closest === 'function' && target.closest(INTERACTIVE)) {
      return
    }

    window.clearTimeout(springTimerRef.current)
    springTimerRef.current = 0

    const g = gestureRef.current
    g.pointerId = event.pointerId
    g.startX = x
    g.startY = event.clientY
    g.startTime = performance.now()
    g.lastX = x
    g.axis = 'undecided'
  }

  function handlePointerMove(event) {
    const g = gestureRef.current
    if (g.axis === 'cancelled' || event.pointerId !== g.pointerId) return

    const dx = event.clientX - g.startX
    const dy = event.clientY - g.startY

    if (g.axis === 'undecided') {
      const ax = Math.abs(dx)
      const ay = Math.abs(dy)
      if (ay > ax && ay > AXIS_LOCK) {
        // Vertical intent: never preventDefault, let the page scroll natively.
        g.axis = 'y'
        return
      }
      if (ax > ay && ax > AXIS_LOCK) {
        g.axis = 'x'
        try {
          mainRef.current?.setPointerCapture(event.pointerId)
        } catch {
          // Pointer may already be gone; the gesture still works without capture.
        }
      } else {
        return
      }
    }

    if (g.axis !== 'x') return

    g.lastX = event.clientX
    window.dispatchEvent(
      new CustomEvent('lantern:drag', { detail: { clientX: event.clientX } }),
    )
    applyParallax(dx)
  }

  function handlePointerFinish(event) {
    const g = gestureRef.current
    if (g.axis === 'cancelled' || event.pointerId !== g.pointerId) return

    const wasHorizontal = g.axis === 'x'
    // pointercancel can report a stale clientX; fall back to the last move.
    const endX = event.type === 'pointercancel' ? g.lastX : event.clientX
    const dx = endX - g.startX
    const dt = Math.max(1, performance.now() - g.startTime)
    const velocity = Math.abs(dx) / dt
    g.axis = 'cancelled'
    g.pointerId = -1

    if (!wasHorizontal) return

    // Swallow the synthetic click that follows a horizontal drag (once).
    skipClickRef.current = true
    window.clearTimeout(clickTimerRef.current)
    clickTimerRef.current = window.setTimeout(() => {
      skipClickRef.current = false
      clickTimerRef.current = 0
    }, CLICK_GUARD_MS)

    const goingNext = dx < 0 // swipe left -> next section
    const targetIndex = goingNext ? index + 1 : index - 1
    const hasTarget = targetIndex >= 0 && targetIndex < NAV_ITEMS.length
    const commit =
      (Math.abs(dx) >= COMMIT_DISTANCE || velocity >= COMMIT_VELOCITY) && hasTarget
    // Lantern direction: -1 next (swipe left), 1 prev, 0 not committed.
    const direction = commit ? (goingNext ? -1 : 1) : 0

    if (commit) {
      swipeDirRef.current = goingNext ? 'next' : 'prev'
      onSelect(NAV_ITEMS[targetIndex].id)
    }
    springBack()

    window.dispatchEvent(
      new CustomEvent('lantern:dragend', {
        detail: { clientX: endX, velocity, direction },
      }),
    )
  }

  function handleClickCapture(event) {
    if (!skipClickRef.current) return
    skipClickRef.current = false
    window.clearTimeout(clickTimerRef.current)
    event.stopPropagation()
    event.preventDefault()
  }

  // Directional entrance for swipes; nav clicks keep the regular fade-up.
  const enterClass =
    swipeDirRef.current === 'next'
      ? ' content-in-next'
      : swipeDirRef.current === 'prev'
        ? ' content-in-prev'
        : ''

  return (
    <main
      ref={mainRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerFinish}
      onPointerCancel={handlePointerFinish}
      onClickCapture={handleClickCapture}
      className="content-scroll block md:flex min-h-0 min-w-0 flex-1 touch-pan-y overflow-y-auto bg-transparent md:pb-0 md:rounded-r-xl"
    >
      <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col px-5 py-6 md:px-10 md:py-12 justify-start md:justify-center">
        {/* Parallax target for the swipe drag (kept outside the keyed block so
            the entrance animation's own transform never fights it). */}
        <div ref={parallaxRef} className="w-full">
          {/* key={activeId} remounts this block so the CSS entrance replays on nav */}
          <div key={activeId} className={`content-enter${enterClass}`}>
            <header data-readable className="mb-8 md:mb-10">
              <p data-readable className="mb-3 text-[11px] font-medium uppercase tracking-[0.22em] text-accent">
                {item.label}
              </p>
              <h1 data-readable className="text-4xl md:text-[clamp(2rem,4.5vw,3rem)] font-semibold leading-[1.08] tracking-[-0.03em] text-paper">
                {item.title}
              </h1>
              <p data-readable className="mt-4 max-w-[560px] text-base md:text-[15px] leading-7 text-paper/45">
                {item.subtitle}
              </p>
            </header>

            <Section onSelect={onSelect} activeId={activeId} />
          </div>
        </div>
      </div>
    </main>
  )
}
