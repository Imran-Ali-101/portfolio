import { useEffect, useRef, useState } from 'react'
import { NAV_ITEMS } from '../data/nav'
import Lantern from './Lantern'
import ThemeToggle from './ThemeToggle'
import useLanternPhysics from '../hooks/useLanternPhysics'
import useLanternLighting from '../hooks/useLanternLighting'
import { useTheme } from '../theme/ThemeProvider'

/**
 * Tracks the md breakpoint so lantern physics/lighting only run for the
 * navigation that is actually visible (desktop aside vs mobile bottom nav).
 */
function useDesktopEnabled() {
  const [enabled, setEnabled] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches,
  )

  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const onChange = (event) => setEnabled(event.matches)
    setEnabled(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return enabled
}

export default function Sidebar({ activeId, onSelect }) {
  // Desktop (vertical) refs.
  const asideRef = useRef(null)
  const desktopLanternRef = useRef(null)
  const desktopGlowRef = useRef(null)
  const desktopItemRefs = useRef([])

  // Mobile (horizontal) refs.
  const bottomNavRef = useRef(null)
  const mobileLanternRef = useRef(null)
  const mobileGlowRef = useRef(null)
  const mobileItemRefs = useRef([])

  const isDesktop = useDesktopEnabled()
  const { theme } = useTheme()

  const activeIndex = Math.max(
    0,
    NAV_ITEMS.findIndex((item) => item.id === activeId),
  )

  // Physics owns motion and writes transforms directly; lighting consumes its
  // per-frame stream to tint the rows. No React state updates per frame.
  const desktopPhysics = useLanternPhysics({
    containerRef: asideRef,
    lanternRef: desktopLanternRef,
    glowRef: desktopGlowRef,
    itemRefs: desktopItemRefs,
    activeIndex,
    enabled: isDesktop,
    axis: 'y',
  })

  const mobilePhysics = useLanternPhysics({
    containerRef: bottomNavRef,
    lanternRef: mobileLanternRef,
    glowRef: mobileGlowRef,
    itemRefs: mobileItemRefs,
    activeIndex,
    enabled: !isDesktop,
    axis: 'x',
  })

  useLanternLighting({
    subscribe: desktopPhysics.subscribe,
    itemRefs: desktopItemRefs,
    activeIndex,
    axis: 'y',
    containerRef: asideRef,
    enabled: isDesktop,
    theme,
  })

  useLanternLighting({
    subscribe: mobilePhysics.subscribe,
    itemRefs: mobileItemRefs,
    activeIndex,
    axis: 'x',
    containerRef: bottomNavRef,
    enabled: !isDesktop,
    theme,
  })

  return (
    <>
      {/* Desktop sidebar: vertical cord + hanging lantern. */}
      <aside
        ref={asideRef}
        className="relative order-2 hidden w-[288px] shrink-0 flex-col overflow-hidden rounded-xl border border-line-soft network-panel md:order-1 md:flex"
      >
        <div className="absolute right-3 top-3 z-20">
          <ThemeToggle />
        </div>

        <div className="cord" aria-hidden="true" />

        <Lantern ref={desktopLanternRef} theme={theme} />

        <div ref={desktopGlowRef} className="lantern-glow" aria-hidden="true" />
        <div className="lantern-glow lantern-glow--soft" aria-hidden="true" />

        <nav
          aria-label="Main"
          className="relative z-10 flex flex-1 flex-col justify-center px-3 py-8"
        >
          <ul className="flex flex-col gap-3">
            {NAV_ITEMS.map((item, index) => {
              const isActive = activeId === item.id
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="nav-item"
                    data-nav-id={item.id}
                    data-active={isActive}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onSelect(item.id)}
                    ref={(el) => {
                      desktopItemRefs.current[index] = el
                    }}
                  >
                    <span className="nav-icon">
                      <Icon name={item.icon} />
                    </span>
                    <span data-readable className="nav-label">{item.label}</span>
                    <span className="nav-dot" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
      </aside>

      {/* Mobile bottom nav: horizontal rail + sliding lantern. */}
      <div className="mobile-nav-fade order-2 md:order-1 md:hidden" aria-hidden="true" />
      <nav
        ref={bottomNavRef}
        aria-label="Primary"
        className="mobile-bottom-nav order-2 md:order-1 md:hidden"
      >
        <div className="mobile-rail" aria-hidden="true" />
        <Lantern ref={mobileLanternRef} orientation="horizontal" theme={theme} />
        <div ref={mobileGlowRef} className="mobile-lantern-glow" aria-hidden="true" />

        <ul className="relative z-10 grid grid-cols-6 pt-[34px]">
          {NAV_ITEMS.map((item, index) => {
            const isActive = activeId === item.id
            return (
              <li key={item.id} className="min-w-0">
                <button
                  type="button"
                  className="mobile-nav-item"
                  data-nav-id={item.id}
                  data-active={isActive}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onSelect(item.id)}
                  ref={(el) => {
                    mobileItemRefs.current[index] = el
                  }}
                >
                  <span className="nav-icon">
                    <Icon name={item.icon} />
                  </span>
                  <span className="nav-label mt-0.5 text-[10px]">{item.label}</span>
                  <span className="nav-dot" aria-hidden="true" />
                </button>
              </li>
            )
          })}
        </ul>
      </nav>
    </>
  )
}

/**
 * Line icons drawn for this interface. 18px, 1.5px stroke, no fills.
 */
function Icon({ name }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }

  switch (name) {
    case 'home':
      return (
        <svg {...common}>
          <path d="M3.25 10.4 12 3.25l8.75 7.15" />
          <path d="M5.5 9.4v11.35h13V9.4" />
          <path d="M9.75 20.75v-5.5h4.5v5.5" />
        </svg>
      )
    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="8.25" r="3.5" />
          <path d="M5.25 20.25c0-3.45 3.02-5.75 6.75-5.75s6.75 2.3 6.75 5.75" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3.5 7.75A1.75 1.75 0 0 1 5.25 6h3.9c.46 0 .9.18 1.24.5l1.06 1.06c.33.33.78.51 1.24.51h5.06a1.75 1.75 0 0 1 1.75 1.75v7.43a1.75 1.75 0 0 1-1.75 1.75H5.25a1.75 1.75 0 0 1-1.75-1.75z" />
        </svg>
      )
    case 'layers':
      return (
        <svg {...common}>
          <path d="m12 3.25 8.5 4.6-8.5 4.6-8.5-4.6z" />
          <path d="m3.5 12.15 8.5 4.6 8.5-4.6" />
          <path d="m3.5 16.35 8.5 4.6 8.5-4.6" />
        </svg>
      )
    case 'briefcase':
      return (
        <svg {...common}>
          <rect x="3.25" y="7.25" width="17.5" height="12.5" rx="2" />
          <path d="M9 7.25V5.9a1.65 1.65 0 0 1 1.65-1.65h2.7A1.65 1.65 0 0 1 15 5.9v1.35" />
          <path d="M3.25 12.5h17.5" />
        </svg>
      )
    case 'mail':
      return (
        <svg {...common}>
          <rect x="3.25" y="5.5" width="17.5" height="13" rx="2" />
          <path d="m4.25 7.5 7.75 5.5 7.75-5.5" />
        </svg>
      )
    default:
      return null
  }
}
