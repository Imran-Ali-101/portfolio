import { useEffect, useState } from 'react'
import { NAV_ITEMS } from './data/nav'
import TitleBar from './components/TitleBar'
import Sidebar from './components/Sidebar'
import ContentPanel from './components/ContentPanel'
import ThemeToggle from './components/ThemeToggle'
import SpiderToggle from './components/SpiderToggle'
import WebLayer from './components/WebLayer'
import SpiderLayer from './components/SpiderLayer'

/**
 * Single-window portfolio shell.
 * Desktop: a centered, rounded app window with macOS chrome.
 * Mobile: a full-viewport app surface with a slim wordmark bar and an in-flow bottom nav.
 */
export default function App() {
  const [activeId, setActiveId] = useState('home')
  // Ambient spiders default on; persisted so the choice survives reloads.
  const [spidersEnabled, setSpidersEnabled] = useState(() => {
    try {
      const v = localStorage.getItem('spiders-enabled')
      return !(v === '0' || v === 'false')
    } catch {
      return true
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem('spiders-enabled', String(spidersEnabled))
    } catch {
      // Ignore storage failures (private mode / quota).
    }
  }, [spidersEnabled])

  const activeItem = NAV_ITEMS.find((item) => item.id === activeId) ?? NAV_ITEMS[0]

  return (
    <div className="relative h-[100dvh] w-full md:flex md:justify-center md:p-6">
      <WebLayer />
      <div className="window-in network-window relative z-10 flex h-[100dvh] w-full flex-col overflow-hidden md:h-[min(100dvh-48px,820px)] md:max-w-[1200px] md:rounded-2xl md:border md:border-line md:shadow-[0_36px_90px_-28px_rgba(0,0,0,0.35),0_0_0_1px_color-mix(in_srgb,var(--color-paper)_4%,transparent)]">
        <TitleBar
          spiderEnabled={spidersEnabled}
          onSpiderToggle={() => setSpidersEnabled((v) => !v)}
        />

        {/* Mobile-only top wordmark bar (replaces macOS chrome). */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 md:hidden">
          <div data-readable className="flex items-center">
            <span className="text-[13px] font-bold tracking-[0.18em] text-paper/90">
              IMRAN
            </span>
            <span className="ml-2 h-1 w-1 rounded-full bg-amber shadow-[0_0_7px_1px_rgba(255,158,44,0.6)]" />
          </div>
          <div className="flex items-center gap-2">
            <SpiderToggle
              enabled={spidersEnabled}
              onToggle={() => setSpidersEnabled((v) => !v)}
            />
            <ThemeToggle />
          </div>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row md:gap-3 md:p-3">
          <ContentPanel item={activeItem} activeId={activeId} onSelect={setActiveId} />
          <Sidebar activeId={activeId} onSelect={setActiveId} />
        </div>
      </div>
      {spidersEnabled ? <SpiderLayer /> : null}
    </div>
  )
}
