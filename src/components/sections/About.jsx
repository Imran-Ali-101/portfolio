import { useState } from 'react'
import content from '../../data/content'
import CvDownloadButton from '../CvDownloadButton'

function Avatar({ src, alt, fallback, size = 112, className = '' }) {
  const [broken, setBroken] = useState(false)
  const sizeStyle = { width: size, height: size }
  if (broken || !src) {
    return (
      <div
        aria-label={alt}
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-line bg-glass text-paper/70 ${className}`}
        style={sizeStyle}
      >
        <span className="text-[28px] font-semibold tracking-[0.04em]">{fallback}</span>
      </div>
    )
  }
  return (
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      onError={() => setBroken(true)}
      className={`shrink-0 rounded-full border border-line object-cover ${className}`}
      style={{ ...sizeStyle, objectPosition: '50% 30%' }}
    />
  )
}

export default function About({ onSelect }) {
  const { about, avatar } = content

  return (
    <div className="space-y-10">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
        <Avatar
          src={avatar.src}
          alt={avatar.alt}
          fallback={avatar.fallback}
          size={112}
          className="sm:mt-1"
        />
        <div className="space-y-4 max-w-[560px]">
          <p data-readable className="text-[15px] leading-7 text-paper/70">
            {about.p1}
          </p>
          <p data-readable className="text-[15px] leading-7 text-paper/70">
            {about.p2}
          </p>
        </div>
      </div>

      <div className="grid gap-8 border-t border-line-soft pt-6 md:grid-cols-2">
        <div data-readable>
          <p className="mb-4 text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
            Education
          </p>
          <ul className="space-y-4">
            {(about.education || []).map((item) => (
              <li key={`${item.title}-${item.place}-${item.period}`}>
                <p className="text-[14px] font-medium text-paper/90">{item.title}</p>
                <p className="mt-1 text-[13px] leading-6 text-paper/60">{item.place}</p>
                <p className="mt-1 text-[12px] text-paper/40">
                  {item.period}
                  {item.note ? <span className="text-paper/35"> · {item.note}</span> : null}
                </p>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-6">
          <div data-readable>
            <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
              Languages
            </p>
            <ul className="flex flex-wrap gap-2">
              {(about.languages || []).map((lang) => (
                <li
                  key={lang}
                  className="rounded-md border border-line bg-glass px-2.5 py-1.5 text-[12px] leading-none text-paper/60"
                >
                  {lang}
                </li>
              ))}
            </ul>
          </div>

          <div data-readable>
            <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
              Typing
            </p>
            <p className="text-[13px] leading-6 text-paper/65">{about.typing}</p>
          </div>
        </div>
      </div>

      <div data-readable className="border-t border-line-soft pt-6">
        <p className="mb-5 text-[11px] font-medium uppercase tracking-[0.18em] text-paper/35">
          Experience
        </p>
        <ol className="space-y-5">
          {(about.experience || []).map((entry) => (
            <li
              key={`${entry.role}-${entry.org}-${entry.period}`}
              className="grid gap-1 md:grid-cols-[140px_1fr] md:gap-4"
            >
              <p className="text-[12px] font-medium text-accent">{entry.period}</p>
              <div>
                <p className="text-[14px] font-medium text-paper/90">
                  {entry.role}
                  {entry.org ? <span className="text-paper/50"> · {entry.org}</span> : null}
                </p>
                {entry.description ? (
                  <p className="mt-1 text-[13px] leading-6 text-paper/50">{entry.description}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div data-readable className="flex flex-wrap items-center gap-4 border-t border-line-soft pt-6">
        <p className="text-[13px] leading-6 text-paper/55">{about.contactLine}</p>
        <button
          type="button"
          onClick={() => onSelect?.('contact')}
          className="inline-flex items-center justify-center rounded-lg border border-line bg-glass px-4 py-2 text-[13px] font-medium text-paper/80 transition-colors duration-150 hover:border-accent/40 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
        >
          {about.contactCta || 'Contact me'}
        </button>
        <CvDownloadButton
          label={content.home?.secondaryCta || 'Download CV'}
          className="inline-flex items-center text-[13px] font-medium text-paper/55 underline decoration-paper/25 underline-offset-4 transition-colors duration-150 hover:text-paper/90 hover:decoration-accent/60"
        />
      </div>
    </div>
  )
}
