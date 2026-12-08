import { useEffect, useRef } from 'react'
import { Spider } from '../lib/spider'
import SpiderScene from './SpiderScene'

/*
 * SpiderLayer
 * ---------------------------------------------------------------------------
 * Decorative spiders that crawl *above* the page content. The shell agent owns
 * the CSS (.spider-layer: position fixed, inset 0, z-index 50, pointer-events
 * none) and decides when this component is mounted, so this component takes no
 * props and renders only the scene canvas.
 *
 * The simulation lives in src/lib/spider.js (class Spider). This file is the
 * simulation host: viewport tracking, the animation loop, pointer
 * hit-testing, "web" custom events and reduced-motion handling. Rendering is
 * delegated to SpiderScene (lazy Three.js / GLB): this file updates the
 * spiders and pushes them to the scene each frame via sync(spiders, dtMs);
 * it never draws the old Canvas 2D stick-leg spiders.
 */

const MOBILE_BREAKPOINT = 768
const MOBILE_COUNT = 4
const DESKTOP_COUNT = 5

// Small/bold mix: shuffled, then sliced down to the colony size.
const SIZE_CHOICES = [12, 17, 23, 30, 35]
const EDGE_MARGIN = 40

const MAX_DT = 0.033 // clamp dt so tab stalls never teleport a spider
const VIBRATION_MS = 600

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function shuffle(values) {
  const out = values.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

function randomBetween(min, max) {
  if (!(max > min)) return min
  return min + Math.random() * (max - min)
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(value, min), max)
}

// Position isn't part of the public contract beyond construction, so read the
// common shapes defensively. Returns null when it can't be located.
function spiderPosition(spider) {
  if (!spider) return null
  if (Number.isFinite(spider.x) && Number.isFinite(spider.y)) {
    return { x: spider.x, y: spider.y }
  }
  let holder = null
  if (spider.pos && typeof spider.pos === 'object') holder = spider.pos
  else if (spider.position && typeof spider.position === 'object') holder = spider.position
  if (holder && Number.isFinite(holder.x) && Number.isFinite(holder.y)) {
    return { x: holder.x, y: holder.y }
  }
  return null
}

function setSpiderPosition(spider, x, y) {
  if (!spider) return
  try {
    if (Number.isFinite(spider.x) && Number.isFinite(spider.y)) {
      spider.x = x
      spider.y = y
      return
    }
    let holder = null
    if (spider.pos && typeof spider.pos === 'object') holder = spider.pos
    else if (spider.position && typeof spider.position === 'object') holder = spider.position
    if (holder && Number.isFinite(holder.x) && Number.isFinite(holder.y)) {
      holder.x = x
      holder.y = y
    }
  } catch {
    // Some builds expose position read-only; leave the spider where it is.
  }
}

// Touch a spider. Prefer the contracted method; if an older Spider build lacks
// it, only poke state fields that already exist (never invent new ones).
function startleSpider(spider, x, y, at) {
  if (!spider) return false
  if (typeof spider.startleTouch === 'function') {
    try {
      return spider.startleTouch(x, y, at) === true
    } catch {
      return false
    }
  }
  if ('startled' in spider) spider.startled = true
  if ('startleAt' in spider) spider.startleAt = at
  if ('touchX' in spider) spider.touchX = x
  if ('touchY' in spider) spider.touchY = y
  return false
}

function hitSpider(spider, x, y, at) {
  const pos = spiderPosition(spider)
  if (!pos) return false
  const radius = typeof spider.hitRadius === 'function' ? Number(spider.hitRadius()) : 0
  if (!Number.isFinite(radius) || radius <= 0) return false
  const dx = pos.x - x
  const dy = pos.y - y
  if (dx * dx + dy * dy > radius * radius) return false
  return startleSpider(spider, x, y, at)
}

function createSpiders(width, height, count) {
  const sizes = shuffle(SIZE_CHOICES).slice(0, count)
  const minX = Math.min(EDGE_MARGIN, width / 2)
  const maxX = Math.max(minX, width - EDGE_MARGIN)
  const minY = Math.min(EDGE_MARGIN, height / 2)
  const maxY = Math.max(minY, height - EDGE_MARGIN)
  return sizes.map(
    (size) =>
      new Spider(randomBetween(minX, maxX), randomBetween(minY, maxY), size, {
        width,
        height,
      }),
  )
}

export default function SpiderLayer() {
  const sceneRef = useRef(null)
  const spidersRef = useRef([])
  const pointerRef = useRef({ x: 0, y: 0, active: false, down: false, type: 'mouse' })
  const websRef = useRef([])
  const vibrationRef = useRef(null)
  const reducedRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    // SpiderScene owns the .spider-layer canvas and its backing store;
    // this host only tracks the simulation viewport in CSS pixels.

    let cancelled = false // StrictMode double-mount guard
    let rafId = 0
    let running = false
    let width = 0
    let height = 0
    let lastTime = nowMs()
    let lastWidth = 0

    const pointer = pointerRef.current
    reducedRef.current = prefersReducedMotion()

    const reducedQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null

    const buildEnv = (now) => {
      const vibration = vibrationRef.current
      return {
        width,
        height,
        now,
        pointer,
        // Vibration is look/investigate only; Spider reacts through env.
        // Expired excitements are passed as null so it settles again.
        vibration: vibration && now < vibration.until ? vibration : null,
        webs: websRef.current,
      }
    }

    // ---- reduced motion: one static pose, no loop, no reactions ----------
    const renderStatic = () => {
      if (cancelled || width < 2 || height < 2) return
      const now = nowMs()
      const env = buildEnv(now)
      const spiders = spidersRef.current
      // Settle once, then hand the frozen colony to the GLB scene.
      for (let i = 0; i < spiders.length; i++) {
        if (typeof spiders[i].update === 'function') spiders[i].update(0, env)
      }
      if (sceneRef.current && typeof sceneRef.current.sync === 'function') {
        sceneRef.current.sync(spiders, 0)
      }
    }

    // ---- animated frame ---------------------------------------------------
    const renderFrame = (dt, now) => {
      if (cancelled) return
      const env = buildEnv(now)
      const spiders = spidersRef.current
      for (let i = 0; i < spiders.length; i++) {
        const spider = spiders[i]
        // Held pointer crossing a spider (drag-over): the immediate pointermove
        // check catches it, and this per-frame check covers slow pointers.
        // Spider.startleTouch owns the cooldown, so repeats are harmless.
        if (pointer.down) hitSpider(spider, pointer.x, pointer.y, now)
        if (typeof spider.update === 'function') spider.update(dt, env)
      }
      if (sceneRef.current && typeof sceneRef.current.sync === 'function') {
        sceneRef.current.sync(spiders, dt * 1000)
      }
    }

    // ---- loop: rAF with clamped dt; paused while the tab is hidden --------
    const loop = (timestamp) => {
      if (cancelled) return
      if (reducedRef.current || (typeof document !== 'undefined' && document.hidden)) {
        stop()
        return
      }
      const now = typeof timestamp === 'number' ? timestamp : nowMs()
      let dt = (now - lastTime) / 1000
      if (!Number.isFinite(dt) || dt < 0) dt = 0
      if (dt > MAX_DT) dt = MAX_DT
      lastTime = now
      renderFrame(dt, now)
      if (!cancelled) rafId = requestAnimationFrame(loop)
    }

    const stop = () => {
      running = false
      if (rafId) cancelAnimationFrame(rafId)
      rafId = 0
    }

    const start = () => {
      if (running || cancelled || reducedRef.current) return
      if (typeof document !== 'undefined' && document.hidden) return
      running = true
      lastTime = nowMs()
      rafId = requestAnimationFrame(loop)
    }

    // Keep the colony stable across ordinary resizes: only recreate when the
    // mobile/desktop breakpoint is crossed, otherwise update bounds and clamp
    // any spider that fell outside the viewport back toward the edge margin.
    const ensureSpiders = (w, h) => {
      const count = w < MOBILE_BREAKPOINT ? MOBILE_COUNT : DESKTOP_COUNT
      const mobileNow = w < MOBILE_BREAKPOINT
      const mobileBefore = lastWidth > 0 && lastWidth < MOBILE_BREAKPOINT
      const crossed = lastWidth > 0 && mobileBefore !== mobileNow
      const spiders = spidersRef.current
      if (spiders.length !== count || crossed) {
        spidersRef.current = createSpiders(w, h, count)
        return
      }
      const minX = Math.min(EDGE_MARGIN, w / 2)
      const maxX = Math.max(minX, w - EDGE_MARGIN)
      const minY = Math.min(EDGE_MARGIN, h / 2)
      const maxY = Math.max(minY, h - EDGE_MARGIN)
      for (let i = 0; i < spiders.length; i++) {
        const spider = spiders[i]
        if (!spider) continue
        // Keep the bounds object the spider was constructed with current.
        if (typeof spider.setBounds === 'function') {
          try {
            spider.setBounds({ width: w, height: h })
          } catch {
            // Optional method; ignore if a build doesn't accept this shape.
          }
        } else if (spider.bounds && typeof spider.bounds === 'object') {
          try {
            spider.bounds.width = w
            spider.bounds.height = h
          } catch {
            // Bounds may be read-only in some builds; ignore.
          }
        }
        const pos = spiderPosition(spider)
        if (!pos) continue
        if (pos.x < minX || pos.x > maxX || pos.y < minY || pos.y > maxY) {
          setSpiderPosition(spider, clamp(pos.x, minX, maxX), clamp(pos.y, minY, maxY))
        }
      }
    }

    const resize = () => {
      if (cancelled) return
      const w = Math.max(1, Math.round(window.innerWidth || 1))
      const h = Math.max(1, Math.round(window.innerHeight || 1))
      width = w
      height = h
      // No canvas backing-store work here any more: SpiderScene sizes its
      // own renderer from the same CSS-pixel viewport on the next sync.
      ensureSpiders(w, h)
      lastWidth = w
      // Reduced motion has no loop, so repaint the static pose on resize.
      if (reducedRef.current) renderStatic()
    }

    // ---- pointer: touch/hover hit-testing (passive, never preventDefault) --
    const hitTestAll = (x, y, at) => {
      const spiders = spidersRef.current
      for (let i = 0; i < spiders.length; i++) hitSpider(spiders[i], x, y, at)
    }

    const onPointerMove = (event) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
      pointer.type = event.pointerType || pointer.type || 'mouse'
      // Mouse/pen hover keeps the spiders interested; touch only while down.
      pointer.active = pointer.type === 'mouse' || pointer.type === 'pen' || pointer.down
      // Drag across a spider while down also startles it immediately.
      if (pointer.down && !reducedRef.current) {
        hitTestAll(pointer.x, pointer.y, nowMs())
      }
    }

    const onPointerDown = (event) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
      pointer.down = true
      pointer.active = true
      pointer.type = event.pointerType || pointer.type || 'mouse'
      // Direct touch: startle every spider within its own hit radius.
      if (!reducedRef.current) hitTestAll(pointer.x, pointer.y, nowMs())
    }

    const onPointerUp = (event) => {
      const type = event && event.pointerType ? event.pointerType : pointer.type
      pointer.down = false
      // Touch keeps its last coordinates but stops reacting once lifted;
      // mouse/pen hover simply stays active until the pointer leaves.
      if (type === 'touch') pointer.active = false
    }

    const clearPointer = () => {
      pointer.active = false
      pointer.down = false
    }

    // ---- web events: structure provides webs, excite provides a vibration --
    const onWebStructure = (event) => {
      const detail = event && event.detail ? event.detail : null
      const webs = detail ? detail.webs : null
      websRef.current = Array.isArray(webs) ? webs : []
    }

    const onWebExcite = (event) => {
      const detail = event && event.detail ? event.detail : null
      if (!detail) return
      // Look/investigate only: no startleTouch here, Spider handles env.vibration.
      vibrationRef.current = {
        x: Number(detail.x) || 0,
        y: Number(detail.y) || 0,
        strength: detail.strength || 0.6,
        until: nowMs() + VIBRATION_MS,
      }
    }

    // ---- visibility + motion preference ----------------------------------
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) stop()
      else if (!reducedRef.current) start()
    }

    const onReducedChange = (event) => {
      reducedRef.current = event.matches
      if (sceneRef.current && typeof sceneRef.current.setReducedMotion === 'function') {
        sceneRef.current.setReducedMotion(event.matches)
      }
      if (event.matches) {
        stop()
        renderStatic()
      } else {
        start()
      }
    }

    // ---- wiring -----------------------------------------------------------
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onPointerUp, { passive: true })
    window.addEventListener('mouseleave', clearPointer, { passive: true })
    document.addEventListener('pointerleave', clearPointer, { passive: true })
    document.addEventListener('mouseleave', clearPointer, { passive: true })
    window.addEventListener('resize', resize, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('web:structure', onWebStructure)
    window.addEventListener('web:excite', onWebExcite)
    if (reducedQuery) {
      if (typeof reducedQuery.addEventListener === 'function') {
        reducedQuery.addEventListener('change', onReducedChange)
      } else if (typeof reducedQuery.addListener === 'function') {
        reducedQuery.addListener(onReducedChange)
      }
    }

    let resizeObserver = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(resize)
      resizeObserver.observe(document.documentElement)
    }

    if (sceneRef.current && typeof sceneRef.current.setReducedMotion === 'function') {
      sceneRef.current.setReducedMotion(reducedRef.current)
    }
    resize()
    if (!reducedRef.current) start()

    // ---- cleanup: all listeners, rAF and observers ------------------------
    return () => {
      cancelled = true
      stop()
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      window.removeEventListener('mouseleave', clearPointer)
      document.removeEventListener('pointerleave', clearPointer)
      document.removeEventListener('mouseleave', clearPointer)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('web:structure', onWebStructure)
      window.removeEventListener('web:excite', onWebExcite)
      if (reducedQuery) {
        if (typeof reducedQuery.removeEventListener === 'function') {
          reducedQuery.removeEventListener('change', onReducedChange)
        } else if (typeof reducedQuery.removeListener === 'function') {
          reducedQuery.removeListener(onReducedChange)
        }
      }
      if (resizeObserver) resizeObserver.disconnect()
      pointer.active = false
      pointer.down = false
    }
  }, [])

  return <SpiderScene ref={sceneRef} />
}
