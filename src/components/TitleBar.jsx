import SpiderToggle from './SpiderToggle'

/**
 * macOS-style window chrome: traffic lights on the left, a centred wordmark,
 * and the spider toggle + location path on the right. The centre block is
 * absolutely positioned so it stays optically centred regardless of the side
 * contents. Hidden on mobile; the mobile top bar lives in App.jsx.
 */
export default function TitleBar({ spiderEnabled = true, onSpiderToggle }) {
  return (
    <header className="relative hidden h-11 shrink-0 select-none items-center justify-between border-b border-line-soft px-4 md:flex">
      <div
        className="hidden items-center gap-2 min-[380px]:flex"
        aria-hidden="true"
      >
        <span className="h-3 w-3 rounded-full bg-[#ff5f57] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.22)]" />
        <span className="h-3 w-3 rounded-full bg-[#febc2e] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.22)]" />
        <span className="h-3 w-3 rounded-full bg-[#28c840] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.22)]" />
      </div>

      <div data-readable className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 items-center gap-2">
        <span className="text-[13px] font-bold tracking-[0.18em] text-paper/90">
          IMRAN
        </span>
        <span className="h-1 w-1 rounded-full bg-amber shadow-[0_0_7px_1px_rgba(255,158,44,0.6)]" />
      </div>

      <div className="flex items-center gap-3">
        <SpiderToggle enabled={spiderEnabled} onToggle={onSpiderToggle} />
        <p data-readable className="hidden font-mono text-[11px] tracking-[0.01em] text-paper/35 lg:block">
          localhost / portfolio
        </p>
      </div>
    </header>
  )
}
