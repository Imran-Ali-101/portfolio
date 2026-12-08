import { useCallback, useEffect, useRef } from 'react'

/*
 * Physics for the sidebar lantern (desktop vertical cord / mobile horizontal rail).
 * Everything is written straight to the DOM: React never re-renders because of a frame.
 *
 * Motion is an ANALYTIC damped spring rather than a stepped simulation:
 *
 *   y(t) = target + (start - target) * e^(-6.5 t) * cos(14 t)
 *   v(t) = (start - target) * e^(-6.5 t) *
 *          (-6.5 * cos(14 t) - 14 * sin(14 t))
 *
 * The e^(-6.5 t) envelope decays the amplitude while cos(14 t) crosses the
 * target roughly every 0.11s, giving 2-3 visible swings. The envelope drops
 * below 0.004 at t > ~0.85s, which is our settle point (hard cap at 1.6s).
 *
 * Axis generalization (coordinate space = containerRef element):
 *   'y' (desktop): the lantern hangs down the cord. The measured item center is
 *       mapped to a "hang" (top offset) so the flame (62% down the lantern body)
 *       sits on the item center. Glow is offset vertically below the flame.
 *   'x' (mobile): the small lantern slides along the top rail. "hang" is the
 *       horizontal center position on the rail (the lantern is centered via CSS
 *       margin-left). The glow is centered by its own CSS margin-left, so it
 *       translates by the same hang value.
 * Both axes share the same spring, tilt, settle, and subscriber plumbing; only
 * measurement, transform composition, and CSS custom-property names differ.
 *
 * DRAG HANDOFF (mobile horizontal rail, axis 'x'):
 * The content-area swipe handler (ContentPanel) dispatches window CustomEvents:
 *   - 'lantern:drag'    detail: { clientX }                (pointer move)
 *   - 'lantern:dragend' detail: { clientX, velocity, direction } (release/cancel)
 *     direction: -1 | 0 | 1  (0 = cancelled / rubber-band back, no tab commit)
 *
 * On 'lantern:drag' the running spring is cancelled (generation token bumped so
 * any stale rAF frame cannot paint) and the lantern follows the finger live in
 * container space. The rail edge uses a rubber band (RUBBER_BAND = 0.35) so the
 * lantern tracks past the clamp but resists the edge. Subscribers (lighting)
 * receive every drag paint so the glow follows the finger.
 *
 * On 'lantern:dragend' we recompute the active item's target and start the SAME
 * analytic spring from the current painted position to that target. Handoff has
 * no jump because startSpring() always begins at state.pos (the live position).
 * If the swipe committed, the content handler calls onSelect() -> activeIndex
 * changes -> the activeIndex effect cancels this spring and starts a new one
 * from the same state.pos to the new target. If it did not commit, this spring
 * simply returns to the current target. Both paths share startSpring().
 *
 * Reduced motion: during drag the lantern still follows the finger but tilt is
 * forced to 0; on release startSpring() snaps (no spring overshoot).
 */
const DECAY = 6.5
const FREQUENCY = 14
const SETTLE_ENVELOPE = 0.004
const MAX_FLIGHT_SECONDS = 1.6

// A velocity of ~1200px/s maps to the 14deg clamp: enough swing to read as a
// pendulum, never enough to tip the lantern into the nav rows.
const TILT_PER_VELOCITY = -0.012
const MAX_TILT = 14
const TILT_LERP = 0.22

// Drag tilt (horizontal finger-follow): small, responsive, lerped to avoid jitter.
const DRAG_TILT_PER_PX = 0.6
const DRAG_TILT_MAX = 10
const DRAG_TILT_LERP = 0.3
// Rubber band factor for dragging past the rail edges (0 = hard clamp, 1 = free).
const RUBBER_BAND = 0.35

// Vertical lantern: the flame sits ~62% down the 96px body.
const FLAME_RATIO = 0.62
const EDGE_PADDING = 8
const FALLBACK_LANTERN_HEIGHT = 96
const FALLBACK_LANTERN_WIDTH = 38
// Horizontal clamp keeps the lantern's center at least half-width + 4px from edges.
const X_EDGE_GAP = 4
// The glow is a 420px radial div anchored at top:0; lifting it by 160px puts
// the warm centre just below the flame instead of 210px underneath it.
const GLOW_Y_OFFSET = -160

const clamp = (value, min, max) => Math.min(Math.max(value, min), max)

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Sample position, velocity and the decay envelope at t seconds after t0. */
function sampleSpring(state, now) {
  const t = Math.max(0, (now - state.t0) / 1000)
  const displacement = state.startPos - state.target
  const envelope = Math.exp(-DECAY * t)
  const cos = Math.cos(FREQUENCY * t)
  const sin = Math.sin(FREQUENCY * t)

  return {
    t,
    envelope,
    pos: state.target + displacement * envelope * cos,
    v: displacement * envelope * (-DECAY * cos - FREQUENCY * sin),
  }
}

export default function useLanternPhysics({
  containerRef,
  lanternRef,
  glowRef,
  itemRefs,
  activeIndex,
  enabled,
  axis = 'y',
}) {
  const subscribersRef = useRef(new Set())
  const generationRef = useRef(0)
  const mountedRef = useRef(false)
  const activeIndexRef = useRef(activeIndex)
  const enabledRef = useRef(enabled)
  const axisRef = useRef(axis)
  const startSpringRef = useRef(null)
  const stateRef = useRef({
    pos: 0,
    velocity: 0,
    tilt: 0,
    startPos: 0,
    target: 0,
    lanternHeight: FALLBACK_LANTERN_HEIGHT,
    lanternWidth: FALLBACK_LANTERN_WIDTH,
    t0: 0,
    running: false,
    rafId: 0,
    initialized: false,
    hasFrame: false,
    lastFlameCoord: 0,
    lastVelocity: 0,
    // Drag state (x-axis finger follow). hasDragPos gates the first delta so
    // a stale lastClientX cannot produce a tilt spike on drag start.
    dragging: false,
    hasDragPos: false,
    lastClientX: 0,
  })

  // Keep refs in sync for handlers installed once.
  activeIndexRef.current = activeIndex
  enabledRef.current = enabled
  axisRef.current = axis

  // Stable identity so lighting can subscribe once without churn.
  const subscribe = useCallback((fn) => {
    if (typeof fn !== 'function') return () => {}
    subscribersRef.current.add(fn)

    // Lighting may subscribe after our opening frame; replay the last sample
    // so the active row still initializes without waiting for the next click.
    const state = stateRef.current
    if (enabledRef.current && state.hasFrame) fn(state.lastFlameCoord, state.lastVelocity)

    return () => {
      subscribersRef.current.delete(fn)
    }
  }, [])

  /**
   * Measure the active item's center in container coordinates and convert it
   * into the lantern's hang position (the value we animate).
   * Returns null when refs are missing or the layout is hidden (zero-size).
   */
  const measureTarget = useCallback(() => {
    const container = containerRef.current
    const lantern = lanternRef.current
    if (!container || !lantern) return null

    const containerRect = container.getBoundingClientRect()
    const lanternRect = lantern.getBoundingClientRect()
    const lanternH = lantern.offsetHeight || lanternRect.height || FALLBACK_LANTERN_HEIGHT
    const lanternW = lantern.offsetWidth || lanternRect.width || FALLBACK_LANTERN_WIDTH

    const item = itemRefs.current[activeIndexRef.current]
    if (!item) return null
    const itemRect = item.getBoundingClientRect()

    const currentAxis = axisRef.current

    if (currentAxis === 'x') {
      // Guard zero-size rects (hidden layout) along the measured axis.
      if (containerRect.width === 0 || itemRect.width === 0 || lanternW === 0) return null

      const itemCenter = itemRect.left + itemRect.width / 2 - containerRect.left
      // Keep the lantern's center inside the rail with a small edge gap.
      const min = lanternW / 2 + X_EDGE_GAP
      const max = containerRect.width - lanternW / 2 - X_EDGE_GAP
      const target = clamp(itemCenter, min, Math.max(min, max))
      return { target, lanternH, lanternW }
    }

    // axis === 'y' (desktop vertical cord)
    if (containerRect.height === 0 || itemRect.height === 0 || lanternH === 0) return null

    const itemCenter = itemRect.top + itemRect.height / 2 - containerRect.top
    // Flame sits at 62% of the lantern height, so hang the root above it.
    const raw = itemCenter - lanternH * FLAME_RATIO
    const max = Math.max(EDGE_PADDING, containerRect.height - lanternH - EDGE_PADDING)
    const target = clamp(raw, EDGE_PADDING, max)
    return { target, lanternH, lanternW }
  }, [containerRef, itemRefs, lanternRef])

  /**
   * The single write path used by snaps, frames and resize corrections.
   * Writes transforms and CSS vars directly to the DOM (no React state).
   */
  const paint = useCallback(
    (hang, velocity, tilt, token) => {
      const state = stateRef.current
      if (token !== undefined && token !== generationRef.current) return

      const container = containerRef.current
      const lantern = lanternRef.current
      if (!container || !lantern) return

      const currentAxis = axisRef.current
      let flameCoord

      if (currentAxis === 'x') {
        // Horizontal rail: hang IS the lantern center (CSS margin-left centers it).
        flameCoord = hang
        lantern.style.transform = `translate3d(${hang}px, 0, 0) rotate(${tilt}deg)`

        const glow = glowRef.current
        // Glow is centered by its own CSS margin-left, so translate by hang only.
        if (glow) glow.style.transform = `translate3d(${hang}px, 0, 0)`

        container.style.setProperty('--lantern-x', `${flameCoord}px`)
      } else {
        // Vertical cord: hang is the top offset; flame is lower on the body.
        flameCoord = hang + state.lanternHeight * FLAME_RATIO
        lantern.style.transform = `translate3d(0, ${hang}px, 0) rotate(${tilt}deg)`

        const glow = glowRef.current
        if (glow) glow.style.transform = `translate3d(0, ${flameCoord + GLOW_Y_OFFSET}px, 0)`

        container.style.setProperty('--lantern-y', `${flameCoord}px`)
      }

      state.hasFrame = true
      state.lastFlameCoord = flameCoord
      state.lastVelocity = velocity
      subscribersRef.current.forEach((fn) => fn(flameCoord, velocity))
    },
    [containerRef, glowRef, lanternRef],
  )

  /**
   * Shared analytic spring loop (ref-based so the drag listeners, which are
   * installed once, can call the latest version without re-subscribing).
   *
   * - Cancels any in-flight rAF and bumps the generation token so a stale frame
   *   can never paint over this run.
   * - Starts from the CURRENT painted position (state.pos) toward `target`,
   *   which is what makes drag->spring and spring->spring handoffs jump-free.
   * - On settle writes the exact target and emits a final frame with v=0, tilt=0.
   * - Reduced motion: snaps to target immediately (no overshoot).
   */
  startSpringRef.current = (target) => {
    const state = stateRef.current
    const token = ++generationRef.current
    if (state.rafId) {
      cancelAnimationFrame(state.rafId)
      state.rafId = 0
    }
    state.running = false
    state.dragging = false

    state.target = target
    state.startPos = state.pos
    state.t0 = performance.now()

    // Reduced motion: no spring overshoot, snap to target on release/change.
    if (prefersReducedMotion()) {
      state.pos = target
      state.velocity = 0
      state.tilt = 0
      state.initialized = true
      paint(target, 0, 0, token)
      return
    }

    state.running = true
    state.initialized = true

    const frame = (now) => {
      if (token !== generationRef.current) return

      const { t, envelope, pos, v } = sampleSpring(state, now)
      const settled = envelope < SETTLE_ENVELOPE || t > MAX_FLIGHT_SECONDS

      state.pos = settled ? state.target : pos
      state.velocity = settled ? 0 : v

      // Tilt is proportional to speed, inverted so travel to the right/down
      // leans into the motion. Lerp 22% of the way each frame to remove jitter.
      const tiltTarget = settled ? 0 : clamp(-v * TILT_PER_VELOCITY, -MAX_TILT, MAX_TILT)
      state.tilt = settled ? 0 : state.tilt + (tiltTarget - state.tilt) * TILT_LERP

      paint(state.pos, state.velocity, state.tilt, token)

      if (settled) {
        // Write the exact target and emit a final still frame, then stop.
        state.pos = state.target
        state.velocity = 0
        state.tilt = 0
        paint(state.target, 0, 0, token)
        state.rafId = 0
        state.running = false
        return
      }
      state.rafId = requestAnimationFrame(frame)
    }

    state.rafId = requestAnimationFrame(frame)
  }

  // Resize/orientation/font handling is installed once; it reads the current
  // index/enabled/axis through refs so a layout change never restarts the spring
  // unnecessarily.
  useEffect(() => {
    mountedRef.current = true

    const handleResize = () => {
      const state = stateRef.current
      if (!mountedRef.current || !enabledRef.current) return

      const measured = measureTarget()
      if (!measured) return
      state.lanternHeight = measured.lanternH
      state.lanternWidth = measured.lanternW

      // A live drag owns position; only refresh the target for the eventual settle.
      if (state.dragging) {
        state.target = measured.target
        return
      }

      // Sample BEFORE retargeting: the old target is still needed to know
      // where the spring actually is right now.
      const currentPos = state.running ? sampleSpring(state, performance.now()).pos : state.pos
      state.target = measured.target

      if (!state.initialized || prefersReducedMotion()) {
        state.pos = measured.target
        state.velocity = 0
        state.tilt = 0
        state.startPos = measured.target
        state.t0 = performance.now()
        paint(measured.target, 0, 0)
        return
      }

      if (state.running) {
        // Mid-flight: continue from the exact sampled position, never jump.
        state.startPos = currentPos
        state.t0 = performance.now()
      } else {
        // Idle: a layout change can move the row, so snap to the new centre.
        state.pos = measured.target
        state.velocity = 0
        state.tilt = 0
        state.startPos = measured.target
        state.t0 = performance.now()
        paint(measured.target, 0, 0)
      }
    }

    window.addEventListener('resize', handleResize)
    // Orientation changes can update layout without a plain resize in some browsers.
    window.addEventListener('orientationchange', handleResize)

    let observer
    const container = containerRef.current
    if (typeof ResizeObserver !== 'undefined' && container) {
      observer = new ResizeObserver(handleResize)
      observer.observe(container)
    }

    // Inter/webfont swap changes row metrics after first paint.
    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
      document.fonts.ready
        .then(() => {
          if (mountedRef.current) handleResize()
        })
        .catch(() => {})
    }

    return () => {
      mountedRef.current = false
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('orientationchange', handleResize)
      if (observer) observer.disconnect()
    }
  }, [containerRef, measureTarget, paint])

  // One effect per navigation/axis/enabled change: snap on (re-)enable or axis
  // switch, glide on later in-layout changes.
  useEffect(() => {
    const state = stateRef.current
    const prevAxis = state._axis
    activeIndexRef.current = activeIndex
    enabledRef.current = enabled
    axisRef.current = axis

    const stop = () => {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId)
        state.rafId = 0
      }
      state.running = false
      // Invalidate any loop so a stale frame can never paint.
      generationRef.current += 1
    }

    // Axis switch: force a fresh snap on the next enabled measurement.
    if (prevAxis !== undefined && prevAxis !== axis) {
      state.initialized = false
      state.dragging = false
      state.hasDragPos = false
    }
    state._axis = axis

    // Cancel any in-flight motion (spring or pending frame).
    if (state.rafId) {
      cancelAnimationFrame(state.rafId)
      state.rafId = 0
    }
    state.running = false

    // When this layout is inactive, cancel motion and mark as uninitialized so
    // the next enable snaps (no animation) to the active item.
    if (!enabled) {
      state.initialized = false
      state.velocity = 0
      state.tilt = 0
      state.dragging = false
      state.hasDragPos = false
      return stop
    }

    const measured = measureTarget()
    if (!measured) {
      // Hidden/zero-size layout: skip measurement rather than targeting 0.
      // Stay uninitialized so a later resize/enable can snap correctly.
      state.initialized = false
      state.velocity = 0
      return stop
    }
    state.lanternHeight = measured.lanternH
    state.lanternWidth = measured.lanternW
    state.target = measured.target

    // A live drag owns the visual position; refresh target only so dragend or
    // the next index change can settle to the right place without a jump.
    if (state.dragging) {
      return stop
    }

    const snap = (target) => {
      const token = ++generationRef.current
      state.pos = target
      state.startPos = target
      state.velocity = 0
      state.tilt = 0
      state.t0 = performance.now()
      state.initialized = true
      state.dragging = false
      state.hasDragPos = false
      paint(target, 0, 0, token)
    }

    // First mount (and re-enable, axis switch, or reduced motion) lands without animation.
    if (!state.initialized || prefersReducedMotion()) {
      snap(measured.target)
      return stop
    }

    // Fast clicks restart from the painted pos; startSpring() owns the token,
    // cancels any stale loop, and runs the shared analytic spring.
    startSpringRef.current(measured.target)
    return stop
  }, [activeIndex, enabled, axis, measureTarget, paint])

  // Drag handoff (mobile horizontal rail only).
  // Listeners are installed once; they read refs so they never go stale and do
  // not re-subscribe on render. Only active when enabled + axis === 'x'.
  useEffect(() => {
    const onDrag = (event) => {
      if (!enabledRef.current || axisRef.current !== 'x') return
      const container = containerRef.current
      const lantern = lanternRef.current
      if (!container || !lantern) return

      const detail = event.detail || {}
      const clientX = detail.clientX
      if (typeof clientX !== 'number') return

      const state = stateRef.current

      // Cancel any running spring and invalidate its generation token so a stale
      // rAF frame cannot paint over the finger-driven position.
      if (state.rafId) {
        cancelAnimationFrame(state.rafId)
        state.rafId = 0
      }
      generationRef.current += 1
      state.running = false
      state.dragging = true

      // Convert pointer to container space (rail coordinate).
      const rect = container.getBoundingClientRect()
      const raw = clientX - rect.left

      // Clamp to the rail with a rubber band past the edges so the lantern
      // tracks the finger but resists going out of bounds.
      const lanternW = lantern.offsetWidth || state.lanternWidth || FALLBACK_LANTERN_WIDTH
      const min = lanternW / 2 + X_EDGE_GAP
      const max = rect.width - lanternW / 2 - X_EDGE_GAP
      const clampedMax = Math.max(min, max)
      let pos = raw
      if (raw < min) pos = min - (min - raw) * RUBBER_BAND
      else if (raw > clampedMax) pos = clampedMax + (raw - clampedMax) * RUBBER_BAND

      // Tilt follows horizontal movement delta, lerped for smoothness.
      // Respect reduced motion: follow the finger but keep tilt at 0.
      const deltaX = state.hasDragPos ? clientX - state.lastClientX : 0
      state.lastClientX = clientX
      state.hasDragPos = true
      if (prefersReducedMotion()) {
        state.tilt = 0
      } else {
        const tiltTarget = clamp(deltaX * DRAG_TILT_PER_PX, -DRAG_TILT_MAX, DRAG_TILT_MAX)
        state.tilt = state.tilt + (tiltTarget - state.tilt) * DRAG_TILT_LERP
      }

      state.pos = pos
      state.velocity = 0
      // Paint directly (no React state). Subscribers (lighting) follow the finger.
      paint(pos, 0, state.tilt)
    }

    const onDragEnd = () => {
      if (!enabledRef.current || axisRef.current !== 'x') return
      if (!containerRef.current) return

      const state = stateRef.current
      if (!state.dragging && !state.hasDragPos) return

      state.dragging = false
      state.hasDragPos = false

      // Recompute the target for the current activeIndex. The content handler may
      // call onSelect() (changing activeIndex) which triggers the activeIndex
      // effect to spring from the current pos to the NEW target — no jump because
      // startSpring() always begins at state.pos. If the swipe does not commit,
      // this spring simply returns the lantern to the current target. Both paths
      // share the same startSpring() helper (same analytic curve, tilt, settle).
      const measured = measureTarget()
      if (!measured) return
      state.lanternHeight = measured.lanternH
      state.lanternWidth = measured.lanternW
      startSpringRef.current(measured.target)
    }

    window.addEventListener('lantern:drag', onDrag)
    window.addEventListener('lantern:dragend', onDragEnd)
    return () => {
      window.removeEventListener('lantern:drag', onDrag)
      window.removeEventListener('lantern:dragend', onDragEnd)
    }
  }, [containerRef, lanternRef, measureTarget, paint])

  return { subscribe }
}
