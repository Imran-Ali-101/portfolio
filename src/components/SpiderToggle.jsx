/**
 * Presentational toggle for the ambient spider overlay.
 * Mirrors ThemeToggle's chrome (32px round, glass border, amber focus ring).
 */
export default function SpiderToggle({ enabled, onToggle }) {
  const label = enabled ? 'Hide spiders' : 'Show spiders'

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={enabled}
      title={label}
      onClick={onToggle}
      className={
        'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-glass text-paper/70 ' +
        'transition-colors duration-200 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber ' +
        (enabled ? '' : 'opacity-50')
      }
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {/* Body + head */}
        <ellipse cx="12" cy="14" rx="3.2" ry="4" />
        <circle cx="12" cy="8.5" r="1.8" />
        {/* Legs (4 per side), bent outward from the body */}
        <path d="M9.2 10.8 L5.8 9 L3.5 7.2" />
        <path d="M8.8 12.8 L5 12.2 L2.8 11.6" />
        <path d="M8.8 14.8 L5 15.6 L2.8 16.8" />
        <path d="M9.4 16.8 L6.4 18.8 L4.4 20.8" />
        <path d="M14.8 10.8 L18.2 9 L20.5 7.2" />
        <path d="M15.2 12.8 L19 12.2 L21.2 11.6" />
        <path d="M15.2 14.8 L19 15.6 L21.2 16.8" />
        <path d="M14.6 16.8 L17.6 18.8 L19.6 20.8" />
      </svg>
    </button>
  )
}
