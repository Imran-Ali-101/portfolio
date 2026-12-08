import { useEffect, useRef, useState } from 'react'
import content from "../../data/content"

const TOAST_DURATION_MS = 1500

function Icon({ name, className = '' }) {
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
    case 'mail':
      return (
        <svg {...common} className={className}>
          <rect x="3.25" y="5.5" width="17.5" height="13" rx="2" />
          <path d="m4.25 7.5 7.75 5.5 7.75-5.5" />
        </svg>
      )
    case 'whatsapp':
      return (
        <svg {...common} className={className}>
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.8a2 2 0 0 1-.45 2.1L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.84.57 2.8.7A2 2 0 0 1 22 16.92z" />
        </svg>
      )
    case 'linkedin':
      return (
        <svg {...common} className={className}>
          <circle cx="12" cy="8.5" r="5.5" />
          <path d="M4.5 21c1.2-3.4 4.4-5.2 7.5-5.2s6.3 1.8 7.5 5.2" />
        </svg>
      )
    case 'github':
      return (
        <svg {...common} className={className}>
          <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a4.03 4.03 0 0 0-1.63-2.03c3.26-.36 6.45-1.92 6.45-8.59a5.59 5.59 0 0 0-1.5-4.03 5.59 5.59 0 0 0-5.5-3.5c-1.5 0-2.9.59-4.1 1.52A2.74 2.74 0 0 0 4.98 2.98C4.03 4.1 4 5.63 4 7.63c0 6.88 3.13 8.44 6.44 8.59A4.82 4.82 0 0 0 9.57 22c7.96 0 11.6-7.37 11.6-11.59 0-.17 0-.33-.01-.52A8.72 8.72 0 0 0 22 16.92z" />
        </svg>
      )
    case 'upwork':
      return (
        <svg {...common} className={className}>
          <rect x="2.5" y="7.5" width="19" height="13" rx="2" />
          <path d="M8 7.5V5.5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M12 13.5v4" />
        </svg>
      )
    case 'fiverr':
      return (
        <svg {...common} className={className}>
          <path d="M12 19l7-7 3 3-7 7-3-3z" />
          <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
          <path d="M2 2l7.586 7.586" />
          <circle cx="11" cy="11" r="2" />
        </svg>
      )
    case 'freelancer':
      return (
        <svg {...common} className={className}>
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      )
    default:
      return null
  }
}

const SOCIALS = [
  { id: 'linkedin', label: 'LinkedIn', icon: 'linkedin', href: content.links.linkedin, handle: 'linkedin.com' },
  { id: 'github', label: 'GitHub', icon: 'github', href: content.links.github, handle: 'github.com' },
  { id: 'upwork', label: 'Upwork', icon: 'upwork', href: content.links.upwork, handle: 'upwork.com' },
  { id: 'fiverr', label: 'Fiverr', icon: 'fiverr', href: content.links.fiverr, handle: 'fiverr.com' },
  { id: 'freelancer', label: 'Freelancer', icon: 'freelancer', href: content.links.freelancer, handle: 'freelancer.com' },
]

export default function Contact() {
  const [copied, setCopied] = useState(false)
  const toastTimerRef = useRef(null)

  useEffect(
    () => () => {
      window.clearTimeout(toastTimerRef.current)
    },
    [],
  )

  function handleCopy() {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(content.email).catch(() => {})
    }
    setCopied(true)
    window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setCopied(false)
      toastTimerRef.current = null
    }, TOAST_DURATION_MS)
  }

  const handleLinkClass =
    'block text-[14px] text-paper/70 underline decoration-paper/25 underline-offset-4 transition-colors duration-150 hover:text-accent hover:decoration-accent/60 break-all'

  return (
    <div>
      <p data-readable className="mb-6 max-w-[440px] text-[14px] leading-7 text-paper/60">
        {content.contact.intro}
      </p>

      <ul data-readable className="grid gap-3">
        {/* Email */}
        <li className="min-h-[48px] rounded-lg border border-line bg-glass">
          <div className="flex min-h-[48px] items-center gap-3 px-4 py-3">
            <Icon name="mail" className="shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
                Email
              </p>
              <a href={`mailto:${content.email}`} className={`${handleLinkClass} min-h-[48px]`}>
                {content.email}
              </a>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex min-h-[48px] shrink-0 items-center justify-center rounded-md border border-line bg-glass px-4 text-[12px] font-medium text-paper/70 transition-colors duration-150 hover:border-rail hover:text-paper"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </li>

        {/* WhatsApp */}
        <li>
          <a
            href={content.whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-[48px] items-center gap-3 rounded-lg border border-line bg-glass px-4 py-3 transition-colors duration-150"
          >
            <Icon name="whatsapp" className="shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
                WhatsApp
              </p>
              <p className={handleLinkClass}>Message me</p>
            </div>
          </a>
        </li>

        {SOCIALS.map((social) => (
          <li key={social.id}>
            <a
              href={social.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[48px] items-center gap-3 rounded-lg border border-line bg-glass px-4 py-3 transition-colors duration-150"
            >
              <Icon name={social.icon} className="shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
                  {social.label}
                </p>
                <p className={handleLinkClass}>{social.handle}</p>
              </div>
            </a>
          </li>
        ))}
      </ul>

      {copied ? (
        <p role="status" aria-live="polite" className="mt-4 text-[13px] text-accent">
          Copied
        </p>
      ) : null}
    </div>
  )
}
