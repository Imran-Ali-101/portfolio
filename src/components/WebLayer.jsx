import { useEffect, useRef } from 'react'
import {
  addWebToSimulation,
  buildPublicWebs,
  clearBrokenRegistry,
  commitCachePositions,
  createWebSimulation,
  generateWebSpecs,
  grabAt,
  HIT_RADIUS,
  isEdgeBroken,
  moveGrab,
  pluckAt,
  releaseGrab,
  repairNearestTear,
  resetSimulationToRest,
  stepSimulation,
  syncBrokenRegistry,
  wakePointAtDepth,
} from '../lib/webPhysics'

// WebLayer — decorative webs drawn behind the app window (z-index 0).
//
// Physics lives in src/lib/webPhysics.js (pure Verlet, no DOM). This
// component owns the canvases, pointer listeners and two-pass rendering.
//
// Event contract with SpiderLayer (unchanged):
//   window 'web:structure' -> detail: { webs: Array }
//     Each web: { hub: { x, y }, radius, threads: [{ points: [{ x, y }, ...],
//     broken?: boolean[] }] }. broken[i] is the segment between points i and
//     i+1; threads with no tears omit `broken`. Structure is dispatched on
//     rebuild and re-dispatched (throttled) after tears. The matching pure
//     registry query is isEdgeBroken(webIndex, threadIndex, segmentIndex)
//     exported from webPhysics.js; this layer syncs it whenever a step tears.
//   window 'web:excite' -> detail: { x, y, strength }
//
// New events handled by this layer (dispatched by spider.js):
//   window 'web:weave' -> detail: { x, y, radius } -> add a small new web patch
//   window 'web:repair' -> detail: { x, y } -> restore nearest torn constraint
//
// Rendering: the settled web is baked into an offscreen canvas (at each
// point's cache position cx/cy). While points are awake the frame loop blits
// that cache, erases the cached geometry of dirty threads, and redraws only
// those threads live (shadow/glow pass, then main pass). When the last point
// sleeps, current positions are committed to the cache, the offscreen is
// re-rendered (torn ends stay hanging where they settled), and the loop stops.
//
// Interaction (window pointer listeners, all passive — never preventDefault,
// so scroll and tab swipes keep working): pointerdown near a thread grabs the
// nearest point; moving drags it on a soft spring and stretching past ~1.7x
// rest length tears constraints. Hover plucks still excite the spiders.
//
// Readability: threads fade to ~40% alpha where they pass behind elements
// marked `[data-readable]` (cache their bounding rects; refresh on resize/theme change).
//
// prefers-reduced-motion: reset to the intact rest web, no simulation.

const TAU = Math.PI * 2
const MAX_DPR = 1.5
const MOBILE_BREAKPOINT = 768
const RESIZE_DEBOUNCE_MS = 100
const FIXED_DT_MS = 1000 / 60
const MAX_SUBSTEPS = 3
const STRUCTURE_THROTTLE_MS = 200
const EXCITE_COOLDOWN_MS = 90
const EXCITE_MOVE_PX = 10
const HOVER_HIT_RADIUS = 28
const DIRTY_EPSILON_SQ = 0.6 * 0.6
const READABLE_FADE_ALPHA = 0.4 // fade to 40% behind readable content
const READABLE_REFRESH_MS = 200 // debounce for readable rect updates

const RADIAL_WIDTH = 0.75
const SPIRAL_WIDTH = 0.55
const DARK_RADIAL_WIDTH = 0.9
const DARK_SPIRAL_WIDTH = 0.6

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function parseRgbTriplet(raw, fallback) {
  const parts = String(raw || '')
    .split(',')
    .map((part) => Number(part.trim()))
  if (
    parts.length >= 3 &&
    parts.slice(0, 3).every((n) => Number.isFinite(n) && n >= 0 && n <= 255)
  ) {
    return parts.slice(0, 3)
  }
  return fallback
}

function readColors() {
  const root = document.documentElement
  const isLight = root.getAttribute('data-theme') === 'light'
  const fallbackWeb = isLight ? [60, 60, 70] : [220, 225, 235]
  const fallbackDew = isLight ? [180, 95, 0] : [255, 190, 60]
  let web = fallbackWeb
  let dew = fallbackDew
  try {
    const style = window.getComputedStyle(root)
    web = parseRgbTriplet(style.getPropertyValue('--web-rgb'), fallbackWeb)
    dew = parseRgbTriplet(style.getPropertyValue('--dew-rgb'), fallbackDew)
  } catch {
    // Fall back to the theme defaults above.
  }
  return { web, dew, isLight }
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}

// Two-pass thread styles per theme (subtle, readable behind content).
// LIGHT: faint shadow pass + main thread alpha ~0.24.
// DARK: faint cool outer glow pass + main thread alpha ~0.36.
// Light widths 0.75/0.55; dark widths 0.9/0.6.
function makeStyles(palette) {
  if (palette.isLight) {
    return {
      isLight: true,
      underStroke: 'rgba(0,0,0,0.05)',
      underExtra: 0.6,
      mainStroke: 'rgba(55,62,80,0.24)',
      mainAlpha: 0.24,
    }
  }
  return {
    isLight: false,
    underStroke: 'rgba(225,232,248,0.08)',
    underExtra: 1.5,
    mainStroke: 'rgba(225,232,248,0.36)',
    mainAlpha: 0.36,
  }
}

// Check if a line segment intersects a rectangle
function segmentIntersectsRect(x1, y1, x2, y2, rect) {
  // Quick reject: both endpoints outside on same side
  if (x1 < rect.left && x2 < rect.left) return false
  if (x1 > rect.right && x2 > rect.right) return false
  if (y1 < rect.top && y2 < rect.top) return false
  if (y1 > rect.bottom && y2 > rect.bottom) return false

  // Check if either endpoint is inside
  if (x1 >= rect.left && x1 <= rect.right && y1 >= rect.top && y1 <= rect.bottom) return true
  if (x2 >= rect.left && x2 <= rect.right && y2 >= rect.top && y2 <= rect.bottom) return true

  // Check intersection with each edge
  const edges = [
    { x1: rect.left, y1: rect.top, x2: rect.right, y2: rect.top }, // top
    { x1: rect.right, y1: rect.top, x2: rect.right, y2: rect.bottom }, // right
    { x1: rect.right, y1: rect.bottom, x2: rect.left, y2: rect.bottom }, // bottom
    { x1: rect.left, y1: rect.bottom, x2: rect.left, y2: rect.top }, // left
  ]

  for (const edge of edges) {
    if (segmentsIntersect(x1, y1, x2, y2, edge.x1, edge.y1, edge.x2, edge.y2)) {
      return true
    }
  }
  return false
}

function segmentsIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
  if (Math.abs(denom) < 1e-9) return false
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom
  return t >= 0 && t <= 1 && u >= 0 && u <= 1
}

// Check if any segment of a thread (defined by pointIds) intersects any readable rect
function threadIntersectsReadable(thread, sim, readableRects) {
  if (!readableRects.length) return false
  const points = sim.points
  for (let i = 0; i < thread.pointIds.length - 1; i++) {
    const a = points[thread.pointIds[i]]
    const b = points[thread.pointIds[i + 1]]
    if (!a || !b) continue
    for (const rect of readableRects) {
      if (segmentIntersectsRect(a.x, a.y, b.x, b.y, rect)) {
        return true
      }
    }
  }
  return false
}

export default function WebLayer() {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const offscreen = document.createElement('canvas')
    const offCtx = offscreen.getContext('2d')
    if (!offCtx) return

    let disposed = false
    let width = 0
    let height = 0
    let dpr = 1
    let palette = readColors()
    let styles = makeStyles(palette)
    let sim = null
    let reduced = prefersReducedMotion()

    let rafId = 0
    let running = false
    let lastFrameTime = 0
    let accumulatorMs = 0
    let resizeTimer = 0
    let structureTimer = 0
    let tearsSinceDispatch = false
    let lastExcite = { x: 0, y: 0, time: 0 }
    let lastPointer = { x: 0, y: 0, seen: false }
    let pointerIsDown = false
    const dirtyThreads = []

    // Readable content rects for fade effect
    let readableRects = []
    let readableTimer = 0

    const isSimAwake = () => Boolean(sim && (sim.awakeCount > 0 || sim.grab))

    // ---- drawing ---------------------------------------------------------

    function threadWidth(thread, extra) {
      const radial = styles.isLight ? RADIAL_WIDTH : DARK_RADIAL_WIDTH
      const spiral = styles.isLight ? SPIRAL_WIDTH : DARK_SPIRAL_WIDTH
      return (thread.kind === 'radial' ? radial : spiral) + (extra || 0)
    }

    // Polyline through a thread's physics points. useCache reads the baked
    // cx/cy positions; respectBroken skips torn segments (the erase pass
    // passes false so it wipes the whole cached thread, tear included).
    function threadPath(targetCtx, thread, useCache, respectBroken) {
      const points = sim.points
      const ids = thread.pointIds
      const cids = thread.constraintIds
      targetCtx.beginPath()
      let penDown = false
      for (let i = 0; i < cids.length; i++) {
        if (respectBroken) {
          const c = sim.constraints[cids[i]]
          if (c && c.broken) {
            penDown = false
            continue
          }
        }
        const a = points[ids[i]]
        const b = points[ids[i + 1]]
        if (!a || !b) continue
        const ax = useCache ? a.cx : a.x
        const ay = useCache ? a.cy : a.y
        const bx = useCache ? b.cx : b.x
        const by = useCache ? b.cy : b.y
        if (!penDown) {
          targetCtx.moveTo(ax, ay)
          penDown = true
        }
        targetCtx.lineTo(bx, by)
      }
    }

    function drawDewAt(targetCtx, x, y, r) {
      if (!(r > 0)) return
      if (styles.isLight) {
        // Dark rim, white water core, bright highlight.
        targetCtx.fillStyle = 'rgba(55,62,80,0.40)'
        targetCtx.beginPath()
        targetCtx.arc(x, y, r, 0, TAU)
        targetCtx.fill()
        targetCtx.fillStyle = 'rgba(255,255,255,0.72)'
        targetCtx.beginPath()
        targetCtx.arc(x, y, r * 0.72, 0, TAU)
        targetCtx.fill()
      } else {
        // Faint dew-colour halo behind a bright white highlight.
        targetCtx.fillStyle = rgba(palette.dew, 0.18)
        targetCtx.beginPath()
        targetCtx.arc(x, y, r * 1.35, 0, TAU)
        targetCtx.fill()
        targetCtx.fillStyle = 'rgba(255,255,255,0.9)'
        targetCtx.beginPath()
        targetCtx.arc(x, y, r * 0.78, 0, TAU)
        targetCtx.fill()
      }
      targetCtx.fillStyle = 'rgba(255,255,255,0.9)'
      targetCtx.beginPath()
      targetCtx.arc(x - r * 0.28, y - r * 0.28, Math.max(0.35, r * 0.28), 0, TAU)
      targetCtx.fill()
    }

    function drawHubs(targetCtx) {
      targetCtx.fillStyle = styles.mainStroke
      for (const web of sim.webs) {
        const hub = sim.points[web.hubId]
        if (!hub) continue
        targetCtx.beginPath()
        targetCtx.arc(hub.cx, hub.cy, 1.5, 0, TAU)
        targetCtx.fill()
      }
    }

    function drawHaze(targetCtx) {
      if (!sim.webs.length) return
      const web = sim.webs[0]
      const hub = sim.points[web.hubId]
      if (!hub) return
      const radius = Math.min(web.radius * 0.45, 560)
      if (!(radius > 0)) return
      const gradient = targetCtx.createRadialGradient(
        hub.cx,
        hub.cy,
        0,
        hub.cx,
        hub.cy,
        radius,
      )
      const inner = styles.isLight ? 0.055 : 0.07
      gradient.addColorStop(0, rgba(palette.web, inner))
      gradient.addColorStop(0.55, rgba(palette.web, inner * 0.4))
      gradient.addColorStop(1, rgba(palette.web, 0))
      targetCtx.fillStyle = gradient
      targetCtx.fillRect(hub.cx - radius, hub.cy - radius, radius * 2, radius * 2)
    }

    // Bake the settled web (cache positions) into the offscreen canvas.
    function renderOffscreen() {
      if (!sim || width < 2 || height < 2) return
      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
      offCtx.clearRect(0, 0, width, height)
      offCtx.lineCap = 'round'
      offCtx.lineJoin = 'round'
      drawHaze(offCtx)
      const baseAlpha = styles.mainAlpha || (styles.isLight ? 0.24 : 0.22)
      const fadeAlpha = baseAlpha * READABLE_FADE_ALPHA
      // Pass 1: subtle underlay/glow for every thread.
      const underBase = styles.isLight ? 0.05 : 0.08
      const underFade = underBase * READABLE_FADE_ALPHA
      for (const web of sim.webs) {
        for (const thread of web.threads) {
          const isReadable = threadIntersectsReadable(thread, sim, readableRects)
          offCtx.strokeStyle = isReadable
            ? styles.underStroke.replace(/[\d.]+\)$/, `${underFade})`)
            : styles.underStroke
          offCtx.lineWidth = threadWidth(thread, styles.underExtra)
          threadPath(offCtx, thread, true, true)
          offCtx.stroke()
        }
      }
      // Pass 2: main thread colour (fade behind readable content).
      for (const web of sim.webs) {
        for (const thread of web.threads) {
          const isReadable = threadIntersectsReadable(thread, sim, readableRects)
          offCtx.strokeStyle = isReadable
            ? styles.mainStroke.replace(/[\d.]+\)$/, `${fadeAlpha})`)
            : styles.mainStroke
          offCtx.lineWidth = threadWidth(thread, 0)
          threadPath(offCtx, thread, true, true)
          offCtx.stroke()
        }
      }
      for (const point of sim.points) {
        if (point.dewR > 0) drawDewAt(offCtx, point.cx, point.cy, point.dewR)
      }
      drawHubs(offCtx)
    }

    function blitStatic() {
      if (!sim || width < 2 || height < 2) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      if (offscreen.width > 0 && offscreen.height > 0) {
        ctx.drawImage(offscreen, 0, 0, width, height)
      }
    }

    // Threads that must be drawn live: any thread with an awake point, or
    // whose points have moved away from their cached (baked) positions.
    // The second condition keeps a just-slept dangling end on screen at its
    // settled spot until the whole web re-caches, instead of snapping back.
    function collectDirtyThreads() {
      dirtyThreads.length = 0
      if (!sim) return dirtyThreads
      for (const web of sim.webs) {
        for (const thread of web.threads) {
          let dirty = false
          for (const id of thread.pointIds) {
            const p = sim.points[id]
            if (!p) continue
            if (p.awake) {
              dirty = true
              break
            }
            const dx = p.x - p.cx
            const dy = p.y - p.cy
            if (dx * dx + dy * dy > DIRTY_EPSILON_SQ) {
              dirty = true
              break
            }
          }
          if (dirty) dirtyThreads.push(thread)
        }
      }
      return dirtyThreads
    }

    // Wipe a dirty thread's cached geometry (and its cached dew) from the
    // frame being composed, so the live thread never ghosts over its rest
    // position. Crossings get a hairline gap until the next re-cache.
    function eraseCachedThread(thread) {
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      ctx.strokeStyle = 'rgba(0,0,0,1)'
      ctx.lineWidth = threadWidth(thread, styles.underExtra + 0.8)
      threadPath(ctx, thread, true, false)
      ctx.stroke()
      ctx.fillStyle = 'rgba(0,0,0,1)'
      for (const id of thread.pointIds) {
        const p = sim.points[id]
        if (p && p.dewR > 0) {
          ctx.beginPath()
          ctx.arc(p.cx, p.cy, p.dewR + 0.9, 0, TAU)
          ctx.fill()
        }
      }
      ctx.restore()
    }

    function renderFrame() {
      if (!sim) return
      blitStatic()
      const dirty = collectDirtyThreads()
      if (dirty.length === 0) return
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'

      // Precompute which dirty threads intersect readable content
      const threadReadable = new Set()
      for (const thread of dirty) {
        if (threadIntersectsReadable(thread, sim, readableRects)) {
          threadReadable.add(thread)
        }
      }

      for (const thread of dirty) eraseCachedThread(thread)

      // Live pass 1: underlay (shadow/glow).
      const underBase = styles.isLight ? 0.05 : 0.08
      const underFade = underBase * READABLE_FADE_ALPHA
      for (const thread of dirty) {
        const isReadable = threadReadable.has(thread)
        ctx.strokeStyle = isReadable
          ? styles.underStroke.replace(/[\d.]+\)$/, `${underFade})`)
          : styles.underStroke
        ctx.lineWidth = threadWidth(thread, styles.underExtra)
        threadPath(ctx, thread, false, true)
        ctx.stroke()
      }

      // Live pass 2: main colour with readability fade.
      for (const thread of dirty) {
        const isReadable = threadReadable.has(thread)
        const baseAlpha = styles.mainAlpha || (styles.isLight ? 0.24 : 0.22)
        const fadeAlpha = baseAlpha * READABLE_FADE_ALPHA
        if (isReadable) {
          ctx.strokeStyle = styles.mainStroke.replace(/[\d.]+\)$/, `${fadeAlpha})`)
        } else {
          ctx.strokeStyle = styles.mainStroke
        }
        ctx.lineWidth = threadWidth(thread, 0)
        threadPath(ctx, thread, false, true)
        ctx.stroke()
      }

      // Dew drops on live threads
      for (const thread of dirty) {
        for (const id of thread.pointIds) {
          const p = sim.points[id]
          if (p && p.dewR > 0) drawDewAt(ctx, p.x, p.y, p.dewR)
        }
      }
      drawHubs(ctx)
    }

    // ---- readable rects --------------------------------------------------

    function refreshReadableRects() {
      if (disposed) return
      const elements = document.querySelectorAll('[data-readable]')
      readableRects = []
      for (const el of elements) {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          readableRects.push({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          })
        }
      }
    }

    function scheduleReadableRefresh() {
      if (disposed) return
      window.clearTimeout(readableTimer)
      readableTimer = window.setTimeout(() => {
        readableTimer = 0
        if (!disposed) {
          refreshReadableRects()
          if (sim && !isSimAwake()) {
            renderOffscreen()
            blitStatic()
          }
        }
      }, READABLE_REFRESH_MS)
    }

    // ---- structure dispatch (throttled after tears) -----------------------

    function dispatchStructure() {
      if (disposed || !sim) return
      const webs = buildPublicWebs(sim)
      window.dispatchEvent(new CustomEvent('web:structure', { detail: { webs } }))
    }

    function scheduleStructureDispatch(delay) {
      if (disposed || structureTimer) return
      structureTimer = window.setTimeout(() => {
        structureTimer = 0
        if (disposed || !sim) return
        if (tearsSinceDispatch) {
          dispatchStructure()
          // Keep the flag set while the web is still moving, so settling
          // (recacheAndStop) queues one final dispatch with the rest
          // positions of the torn ends for SpiderLayer.
          if (sim.awakeCount === 0 && !sim.grab) tearsSinceDispatch = false
        }
      }, delay)
    }

    // Called after any step that tore constraints: sync the exported
    // isEdgeBroken registry from the live sim and queue a structure update.
    function handleTears(result) {
      if (!result || result.tornCount <= 0 || !sim) return
      syncBrokenRegistry(sim)
      tearsSinceDispatch = true
      scheduleStructureDispatch(STRUCTURE_THROTTLE_MS)
    }

    // ---- loop: fixed-step physics, live frames only while awake -----------

    function stopLoop() {
      running = false
      accumulatorMs = 0
      if (rafId) cancelAnimationFrame(rafId)
      rafId = 0
    }

    function recacheAndStop() {
      if (!sim) return
      // Everything asleep: bake current (possibly torn/dangling) positions,
      // repaint the offscreen, blit it, and let the loop end.
      commitCachePositions(sim)
      renderOffscreen()
      blitStatic()
      if (tearsSinceDispatch) scheduleStructureDispatch(STRUCTURE_THROTTLE_MS)
    }

    function advancePhysics(deltaMs) {
      let steps = 0
      accumulatorMs += deltaMs
      while (accumulatorMs >= FIXED_DT_MS && steps < MAX_SUBSTEPS) {
        accumulatorMs -= FIXED_DT_MS
        steps++
        const result = stepSimulation(sim)
        handleTears(result)
        if (sim.awakeCount === 0 && !sim.grab) {
          accumulatorMs = 0
          break
        }
      }
      if (steps >= MAX_SUBSTEPS && accumulatorMs >= FIXED_DT_MS) {
        accumulatorMs = 0 // drop backlog on a slow frame instead of spiralling
      }
      if (steps === 0) return
      if (sim.awakeCount === 0 && !sim.grab) recacheAndStop()
      else renderFrame()
    }

    function loop(timestamp) {
      running = false
      if (disposed || reduced || document.hidden || !sim) return
      const now = typeof timestamp === 'number' ? timestamp : nowMs()
      let delta = now - lastFrameTime
      lastFrameTime = now
      if (!Number.isFinite(delta) || delta < 0) delta = 0
      if (delta > 250) delta = 250
      advancePhysics(delta)
      if (!disposed && !reduced && !document.hidden && isSimAwake()) {
        running = true
        rafId = requestAnimationFrame(loop)
      }
    }

    function startLoop() {
      if (running || disposed || reduced || width < 2 || !sim) return
      if (typeof document !== 'undefined' && document.hidden) return
      if (!isSimAwake()) return
      running = true
      lastFrameTime = nowMs()
      accumulatorMs = 0
      rafId = requestAnimationFrame(loop)
    }

    // ---- pointer interaction (passive window listeners) -------------------

    function dispatchExcite(x, y, strength) {
      window.dispatchEvent(new CustomEvent('web:excite', { detail: { x, y, strength } }))
      lastExcite = { x, y, time: nowMs() }
    }

    function exciteThrottled(x, y, strength) {
      const now = nowMs()
      const moved = Math.hypot(x - lastExcite.x, y - lastExcite.y)
      if (moved < EXCITE_MOVE_PX && now - lastExcite.time < EXCITE_COOLDOWN_MS) return false
      dispatchExcite(x, y, strength)
      return true
    }

    function trackPointer(x, y) {
      const dx = lastPointer.seen ? x - lastPointer.x : 0
      const dy = lastPointer.seen ? y - lastPointer.y : 0
      lastPointer = { x, y, seen: true }
      return { dx, dy }
    }

    // Hover / drag-over pluck, throttled exactly like the static web's excite.
    function tryPluck(x, y, dx, dy, strength) {
      if (!sim || reduced) return false
      const now = nowMs()
      const moved = Math.hypot(x - lastExcite.x, y - lastExcite.y)
      if (moved < EXCITE_MOVE_PX && now - lastExcite.time < EXCITE_COOLDOWN_MS) return false
      const hit = pluckAt(sim, x, y, dx, dy, strength, HOVER_HIT_RADIUS)
      if (!hit) return false
      dispatchExcite(x, y, strength >= 1.4 ? 1 : 0.5)
      startLoop()
      return true
    }

    function onPointerDown(event) {
      const { dx, dy } = trackPointer(event.clientX, event.clientY)
      pointerIsDown = true
      if (disposed || reduced || !sim) return
      const hit = grabAt(sim, event.clientX, event.clientY, HIT_RADIUS)
      if (hit) {
        dispatchExcite(event.clientX, event.clientY, 1)
        startLoop()
        return
      }
      // Near miss: still pluck/excite like the static web did, but only
      // when a thread was actually within reach.
      const plucked = pluckAt(sim, event.clientX, event.clientY, dx, dy, 1.6, 30)
      if (plucked) {
        dispatchExcite(event.clientX, event.clientY, 1)
        startLoop()
      }
    }

    function onPointerMove(event) {
      const { dx, dy } = trackPointer(event.clientX, event.clientY)
      if (disposed || reduced || !sim) return
      const x = event.clientX
      const y = event.clientY
      if (sim.grab) {
        moveGrab(sim, x, y)
        exciteThrottled(x, y, 0.8)
        startLoop()
        return
      }
      if (pointerIsDown) {
        // A press that started off-thread grabs when the drag crosses one.
        // (Touch scroll still wins: the browser fires pointercancel, which
        // releases the grab — listeners stay passive throughout.)
        if (grabAt(sim, x, y, HIT_RADIUS)) {
          dispatchExcite(x, y, 1)
          startLoop()
          return
        }
        tryPluck(x, y, dx, dy, 1.4)
        return
      }
      if (event.pointerType === 'touch') return
      tryPluck(x, y, dx, dy, 1.1)
    }

    function onPointerRelease(event) {
      if (event && Number.isFinite(event.clientX)) trackPointer(event.clientX, event.clientY)
      pointerIsDown = false
      if (sim && sim.grab) releaseGrab(sim)
      if (sim && sim.awakeCount > 0) startLoop()
    }

    function onBlur() {
      pointerIsDown = false
      if (sim && sim.grab) releaseGrab(sim)
      if (sim && sim.awakeCount > 0) startLoop()
    }

    // ---- rebuild / resize ---------------------------------------------------

    function getContentRect() {
      // Main text column to avoid for large webs
      const main = document.querySelector('main.content-scroll, main[class*="content-scroll"]')
      if (main) return main.getBoundingClientRect()
      const content = document.querySelector('.content-scroll')
      if (content) return content.getBoundingClientRect()
      return null
    }

    function getWindowRect() {
      // .window-in shell rect for card corner anchoring
      const win = document.querySelector('.window-in')
      if (win) return win.getBoundingClientRect()
      return null
    }

    function rebuild(dispatchNow) {
      if (disposed) return
      stopLoop()
      width = Math.max(1, Math.round(window.innerWidth || 1))
      height = Math.max(1, Math.round(window.innerHeight || 1))
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
      const backingW = Math.max(1, Math.round(width * dpr))
      const backingH = Math.max(1, Math.round(height * dpr))
      canvas.width = backingW
      canvas.height = backingH
      offscreen.width = backingW
      offscreen.height = backingH
      palette = readColors()
      styles = makeStyles(palette)

      // Generate web specs with awareness of content and window rects
      const contentRect = getContentRect()
      const windowRect = getWindowRect()
      const seed = Date.now() ^ Math.random() * 0x7fffffff // random each mount
      const specs = generateWebSpecs(width, height, {
        contentRect,
        windowRect,
        seed,
        count: null, // random 8-12
      })

      // A full rebuild is an intact web: torn data/registry are cleared.
      clearBrokenRegistry()
      sim = createWebSimulation(width, height, {
        iterations: width < MOBILE_BREAKPOINT ? 2 : 3,
        specs,
      })
      pointerIsDown = false
      tearsSinceDispatch = false

      // Refresh readable rects after rebuild
      refreshReadableRects()

      renderOffscreen()
      blitStatic()
      if (dispatchNow) dispatchStructure()
    }

    function scheduleRebuild() {
      if (disposed) return
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0
        if (!disposed) rebuild(true)
      }, RESIZE_DEBOUNCE_MS)
    }

    // ---- visibility / reduced motion / theme --------------------------------

    function onVisibility() {
      if (document.hidden) {
        stopLoop()
      } else if (isSimAwake()) {
        startLoop()
      } else {
        blitStatic()
      }
    }

    function onReducedChange(event) {
      reduced = Boolean(event && event.matches)
      if (!reduced) return
      stopLoop()
      pointerIsDown = false
      if (sim) {
        releaseGrab(sim)
        resetSimulationToRest(sim)
      }
      palette = readColors()
      styles = makeStyles(palette)
      tearsSinceDispatch = false
      renderOffscreen()
      blitStatic()
      dispatchStructure()
    }

    let reducedQuery = null
    let reducedListening = false
    if (typeof window.matchMedia === 'function') {
      reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
      reduced = reducedQuery.matches
      if (typeof reducedQuery.addEventListener === 'function') {
        reducedQuery.addEventListener('change', onReducedChange)
        reducedListening = true
      } else if (typeof reducedQuery.addListener === 'function') {
        reducedQuery.addListener(onReducedChange)
        reducedListening = true
      }
    }

    let themeObserver = null
    if (typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver((mutations) => {
        if (disposed) return
        if (!mutations.some((m) => m.attributeName === 'data-theme')) return
        if (!sim) return
        palette = readColors()
        styles = makeStyles(palette)
        // Recolour the baked cache; live threads redraw over it next frame.
        renderOffscreen()
        if (isSimAwake()) renderFrame()
        else blitStatic()
        // Theme change may affect readable content layout
        scheduleReadableRefresh()
      })
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      })
    }

    // ---- web:weave and web:repair event handlers ---------------------------

    function onWebWeave(event) {
      if (disposed || !sim || reduced) return
      const detail = event && event.detail ? event.detail : null
      if (!detail || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return
      const { x, y, radius } = detail
      addWebToSimulation(sim, x, y, radius)
      // Wake the new web's hub and immediate neighbours
      const newWeb = sim.webs[sim.webs.length - 1]
      if (newWeb) {
        const hub = sim.points[newWeb.hubId]
        if (hub) wakePointAtDepth(sim, hub.id, 2)
      }
      // Update structure and re-render
      renderOffscreen()
      if (isSimAwake()) {
        startLoop()
      } else {
        blitStatic()
      }
      scheduleStructureDispatch(0)
      scheduleReadableRefresh()
    }

    function onWebRepair(event) {
      if (disposed || !sim || reduced) return
      const detail = event && event.detail ? event.detail : null
      if (!detail || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return
      const { x, y } = detail
      const repaired = repairNearestTear(sim, x, y, 120)
      if (repaired) {
        // repairNearestTear wakes endpoints; rebuild cache and update structure.
        renderOffscreen()
        if (isSimAwake()) {
          startLoop()
        } else {
          blitStatic()
        }
        scheduleStructureDispatch(0)
      }
    }

    // ---- wiring -----------------------------------------------------------

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerRelease, { passive: true })
    window.addEventListener('pointercancel', onPointerRelease, { passive: true })
    window.addEventListener('blur', onBlur, { passive: true })
    window.addEventListener('resize', scheduleRebuild, { passive: true })
    window.addEventListener('orientationchange', scheduleRebuild, { passive: true })
    window.addEventListener('scroll', scheduleReadableRefresh, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('web:weave', onWebWeave)
    window.addEventListener('web:repair', onWebRepair)

    rebuild(false)
    // Defer so SpiderLayer (mounted after this component in App) has attached
    // its listener before the structure event fires.
    structureTimer = window.setTimeout(() => {
      structureTimer = 0
      if (!disposed) {
        tearsSinceDispatch = false
        dispatchStructure()
      }
    }, 0)

    return () => {
      disposed = true
      stopLoop()
      window.clearTimeout(resizeTimer)
      window.clearTimeout(structureTimer)
      window.clearTimeout(readableTimer)
      if (sim) releaseGrab(sim)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerRelease)
      window.removeEventListener('pointercancel', onPointerRelease)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', scheduleRebuild)
      window.removeEventListener('orientationchange', scheduleRebuild)
      window.removeEventListener('scroll', scheduleReadableRefresh, { capture: true })
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('web:weave', onWebWeave)
      window.removeEventListener('web:repair', onWebRepair)
      if (reducedQuery && reducedListening) {
        if (typeof reducedQuery.removeEventListener === 'function') {
          reducedQuery.removeEventListener('change', onReducedChange)
        } else if (typeof reducedQuery.removeListener === 'function') {
          reducedQuery.removeListener(onReducedChange)
        }
      }
      if (themeObserver) themeObserver.disconnect()
      clearBrokenRegistry()
      sim = null
      // Release the offscreen backing store.
      offscreen.width = 0
      offscreen.height = 0
    }
  }, [])

  return <canvas ref={canvasRef} className="web-layer" aria-hidden="true" />
}

// Re-exported for callers that probe the registry through the component
// module; the canonical home is src/lib/webPhysics.js.
export { isEdgeBroken }