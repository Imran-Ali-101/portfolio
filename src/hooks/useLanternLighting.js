import { useEffect } from 'react'

/**
 * Lantern proximity lighting for responsive navigation.
 *
 * Consumes the lantern physics frame stream and paints each row directly in the
 * DOM (no React state per frame). The flame's position along the configured axis
 * is mapped to a per-row intensity, which drives label color, a text glow,
 * and an icon glow.
 *
 * Axis behavior:
 *   - axis='y' (desktop): flameY vs vertical row centers. RANGE = 150px.
 *   - axis='x' (mobile): flameY vs horizontal tab centers. RANGE = 110px.
 *     Centers are measured as rect.left - containerLeft + w/2.
 *
 * Intensity mapping (per item, per frame):
 *   dist      = |flameCoord - center|          (px, container coordinate space)
 *   raw       = clamp(1 - dist / RANGE, 0, 1)  (linear falloff, RANGE axis-dependent)
 *   intensity = smoothstep(raw) = raw*raw*(3-2*raw)
 *
 * The smoothstep eases the edges so rows brighten/decay gently rather than
 * snapping at the range boundary. intensity is in [0, 1].
 *
 * DOM-write strategy:
 * - Centers are measured relative to the container and cached. They are
 *   recomputed on resize (ResizeObserver + window resize), after document.fonts.ready,
 *   and when this effect re-runs. getBoundingClientRect is never called per frame.
 * - The last applied intensity (rounded to 2 decimals) and data-state are cached
 *   per item; style/attribute writes are skipped when nothing changed.
 * - The active row is marked data-state="hooked" only at peak intensity (>=0.98),
 *   which is what the CSS uses to reveal the accent dot and lock the label color.
 *   All other rows are forced to "idle".
 *
 * Colour palettes:
 * - Dark (default): base rgb(75,85,99) (#4b5563), lit rgb(255,255,255) (#ffffff).
 *   Text shadow: `0 0 ${14*i}px rgba(255,158,44,${0.55*i})` (amber).
 *   Icon filter: `drop-shadow(0 0 ${6*i}px rgba(255,158,44,${0.5*i}))` (amber).
 * - Light: base rgb(156,163,175) (#9ca3af), lit rgb(11,13,16) (#0b0d10).
 *   Text shadow: `0 0 ${12*i}px rgba(255,190,60,${0.35*i})` (faint warm-yellow).
 *   Icon filter: `drop-shadow(0 0 ${5*i}px rgba(255,190,60,${0.3*i}))` (faint warm-yellow).
 */

const HOOKED_THRESHOLD = 0.98

// Base (dim) and lit label colors as RGB tuples for a cheap linear mix.
const DIM = [75, 85, 99] // #4b5563 (--color-nav-dim)
const LIT = [255, 255, 255] // #ffffff

function clamp01(n) {
  return n < 0 ? 0 : n > 1 ? 1 : n
}

function smoothstep(t) {
  // Hermite smoothstep: ease-in/out with zero slope at both ends.
  return t * t * (3 - 2 * t)
}

function mixChannel(a, b, t) {
  return Math.round(a + (b - a) * t)
}

function dimColor() {
  return `rgb(${DIM[0]}, ${DIM[1]}, ${DIM[2]})`
}

function litColor(t) {
  return `rgb(${mixChannel(DIM[0], LIT[0], t)}, ${mixChannel(DIM[1], LIT[1], t)}, ${mixChannel(DIM[2], LIT[2], t)})`
}

export default function useLanternLighting({
  subscribe,
  itemRefs,
  activeIndex,
  axis = 'y',
  containerRef,
  enabled = true,
  theme = 'dark',
}) {
  // Resolve the item refs list.
  const items = () => (Array.isArray(itemRefs?.current) ? itemRefs.current : [])

  useEffect(() => {
    // If disabled or no subscriber, reset everything and return a no-op cleanup.
    if (!enabled || typeof subscribe !== 'function') {
      const list = items()
      for (let i = 0; i < list.length; i += 1) {
        const el = list[i]
        if (!el || !el.style) continue
        const label = el.querySelector('.nav-label')
        const icon = el.querySelector('.nav-icon')
        el.style.removeProperty('--lit')
        if (label && label.style) {
          label.style.color = ''
          label.style.textShadow = ''
        }
        if (icon && icon.style) {
          icon.style.filter = ''
        }
        el.dataset.state = 'idle'
      }
      return () => {}
    }

    // Theme-aware colour palettes.
    // Dark: #4b5563 (#758599) -> #ffffff with amber glow.
    // Light: #9ca3af (#156163175) -> #0b0d16 (#0b0d10) with faint warm-yellow glow.
    const isLight = theme === 'light'
    const textBlurFactor = isLight ? 12 : 14
    const iconBlurFactor = isLight ? 5 : 6
    const textAlphaFactor = isLight ? 0.35 : 0.55
    const iconAlphaFactor = isLight ? 0.3 : 0.5
    const textGlowRgb = isLight ? [255, 190, 60] : [255, 158, 44]
    const iconGlowRgb = isLight ? [255, 190, 60] : [255, 158, 44]
    const baseRgb = isLight ? [156, 163, 175] : [75, 85, 99]
    const litRgb = isLight ? [11, 13, 16] : [255, 255, 255]

    // Resolve the container that defines the shared coordinate space.
    const getContainer = () => {
      if (containerRef && containerRef.current) return containerRef.current
      // Fallback: look at the first item's closest nav/aside or offsetParent.
      const first = items().find((el) => el && el.nodeType === 1)
      if (!first) return null
      return first.closest('nav, aside') || first.offsetParent || null
    }

    // Cached measurement state.
    let centers = []
    let lastIntensity = [] // last rounded intensity per item
    let lastState = [] // last data-state per item
    let itemCount = 0

    // Measure item centers in the container's coordinate space along the axis.
    const measure = () => {
      const container = getContainer()
      const list = items()
      if (!container || list.length === 0) {
        centers = []
        itemCount = 0
        return
      }
      const containerRect = container.getBoundingClientRect()
      const isX = axis === 'x'
      centers = list.map((el, i) => {
        if (!el || typeof el.getBoundingClientRect !== 'function') return null
        const rect = el.getBoundingClientRect()
        if (isX) {
          // Horizontal center: left edge of container minus container left, + half width.
          return rect.left - containerRect.left + rect.width / 2
        } else {
          // Vertical center: top edge of container minus container top, + half height.
          return rect.top - containerRect.top + rect.height / 2
        }
      })
      itemCount = list.length
    }

    const resetItem = (el) => {
      if (!el || !el.style) return
      const label = el.querySelector('.nav-label')
      const icon = el.querySelector('.nav-icon')
      el.style.removeProperty('--lit')
      if (label && label.style) {
        label.style.color = ''
        label.style.textShadow = ''
      }
      if (icon && icon.style) {
        icon.style.filter = ''
      }
      el.dataset.state = 'idle'
    }

    const resetAll = () => {
      const list = items()
      for (let i = 0; i < list.length; i += 1) {
        resetItem(list[i])
        lastIntensity[i] = -1
        lastState[i] = 'idle'
      }
    }

    // Apply an intensity to a single row. Writes only when the rounded value or
    // the state actually changes, to avoid needless style/layout work.
    const applyIntensity = (el, i, intensity) => {
      if (!el) return

      // Round to 2 decimals for the change-detection cache (and stable output).
      const rounded = Math.round(intensity * 100) / 100
      const isActive = i === activeIndex
      const nextState = isActive && intensity >= HOOKED_THRESHOLD ? 'hooked' : 'idle'

      const intensityChanged = lastIntensity[i] !== rounded
      const stateChanged = lastState[i] !== nextState

      if (intensityChanged) {
        const label = el.querySelector('.nav-label')
        const icon = el.querySelector('.nav-icon')

        el.style.setProperty('--lit', rounded.toFixed(3))

        if (label && label.style) {
          if (rounded <= 0) {
            label.style.color = `rgb(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]})`
          } else {
            label.style.color = `rgb(${mixChannel(baseRgb[0], litRgb[0], rounded)}, ${mixChannel(baseRgb[1], litRgb[1], rounded)}, ${mixChannel(baseRgb[2], litRgb[2], rounded)})`
          }
          label.style.textShadow =
            rounded > 0
              ? `0 0 ${(textBlurFactor * rounded).toFixed(1)}px rgba(${textGlowRgb.join(',')}, ${(textAlphaFactor * rounded).toFixed(2)})`
              : 'none'
        }

        if (icon && icon.style) {
          icon.style.filter =
            rounded > 0
              ? `drop-shadow(0 0 ${(iconBlurFactor * rounded).toFixed(1)}px rgba(${iconGlowRgb.join(',')}, ${(iconAlphaFactor * rounded).toFixed(2)})`
              : 'none'
        }

        lastIntensity[i] = rounded
      }

      if (stateChanged) {
        el.dataset.state = nextState
        lastState[i] = nextState
      }
    }

    // Per-frame subscriber: map flame proximity to intensity and paint rows.
    const onFrame = (flameCoord) => {
      const list = items()
      if (!list.length || !centers.length) return

      const range = axis === 'x' ? 110 : 150

      for (let i = 0; i < list.length; i += 1) {
        const el = list[i]
        const center = centers[i]
        if (!el || typeof center !== 'number') continue

        const dist = Math.abs(flameCoord - center)
        const raw = clamp01(1 - dist / range)
        const intensity = smoothstep(raw)
        applyIntensity(el, i, intensity)
      }
    }

    // Initial measure + an immediate neutral paint so state is consistent before
    // the first physics frame (and so a click clears stale hooked states now).
    measure()
    resetAll()
    // Re-apply the dim baseline after reset so rows don't flash unstyled; the next
    // frame will lift the row nearest the flame.
    const initialList = items()
    for (let i = 0; i < initialList.length; i += 1) {
      if (initialList[i]) applyIntensity(initialList[i], i, 0)
    }

    // Re-measure when layout or font metrics change (no per-frame layout reads).
    const handleResize = () => {
      measure()
    }

    window.addEventListener('resize', handleResize)

    let resizeObserver = null
    const container = getContainer()
    if (container && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measure()
      })
      resizeObserver.observe(container)
    }

    // Fonts can shift row positions after first paint; re-measure when ready.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        measure()
      }).catch(() => {
        // Font readiness is best-effort; ignore failures.
      })
    }

    const unsubscribe = subscribe(onFrame)

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe()
      } else if (unsubscribe && typeof unsubscribe.unsubscribe === 'function') {
        unsubscribe.unsubscribe()
      }
      window.removeEventListener('resize', handleResize)
      if (resizeObserver) {
        resizeObserver.disconnect()
      }
      // Restore the DOM to its declarative baseline.
      resetAll()
    }
  }, [enabled, axis, activeIndex, containerRef, subscribe, theme])
}