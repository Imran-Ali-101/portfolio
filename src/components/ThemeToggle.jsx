import { useId } from 'react'
import { useTheme } from '../theme/ThemeProvider'

/**
 * Theme toggle (sun/moon) with a morphing icon.
 * Calls toggleTheme(originEl) so the ThemeProvider can anchor the circular reveal.
 */
export default function ThemeToggle({ className = '' }) {
  const { theme, toggleTheme } = useTheme()
  const isDark = theme === 'dark'
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme'
  const maskId = useId()

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={!isDark}
      title={label}
      onClick={(e) => toggleTheme(e.currentTarget)}
      className={
        'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-glass text-paper/70 ' +
        'transition-colors duration-200 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber ' +
        className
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
        className="theme-toggle-icon"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="24" height="24" fill="white" />
            {/* Cut-out that turns the sun disk into a crescent moon. */}
            <circle
              cx="12"
              cy="12"
              r="3.8"
              fill="black"
              style={{
                transform: isDark ? 'translate(3.8px, -3.2px)' : 'translate(8px, -7px)',
                transition: 'transform 320ms ease',
              }}
            />
          </mask>
        </defs>

        {/* Sun rays (fade/scale out in dark mode). */}
        <g
          style={{
            opacity: isDark ? 0 : 1,
            transform: isDark ? 'scale(0.45) rotate(-45deg)' : 'scale(1) rotate(0deg)',
            transformOrigin: '12px 12px',
            transition: 'opacity 220ms ease, transform 320ms ease',
          }}
        >
          <line x1="12" y1="2.5" x2="12" y2="5" />
          <line x1="12" y1="19" x2="12" y2="21.5" />
          <line x1="4.22" y1="4.22" x2="5.99" y2="5.99" />
          <line x1="18.01" y1="18.01" x2="19.78" y2="19.78" />
          <line x1="2.5" y1="12" x2="5" y2="12" />
          <line x1="19" y1="12" x2="21.5" y2="12" />
          <line x1="4.22" y1="19.78" x2="5.99" y2="18.01" />
          <line x1="18.01" y1="5.99" x2="19.78" y2="4.22" />
        </g>

        {/* Disk: full sun in light mode, crescent moon in dark mode (via mask). */}
        <circle
          cx="12"
          cy="12"
          r="4.25"
          fill="currentColor"
          stroke="currentColor"
          mask={`url(#${maskId})`}
          style={{
            transform: isDark ? 'scale(0.92)' : 'scale(1)',
            transformOrigin: '12px 12px',
            transition: 'transform 320ms ease',
          }}
        />
      </svg>
    </button>
  )
}
