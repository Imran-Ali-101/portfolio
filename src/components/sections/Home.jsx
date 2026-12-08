import { useState } from 'react'
import content from '../../data/content'
import CvDownloadButton from '../CvDownloadButton'

function Avatar({ src, alt, fallback, size = 40, className = '' }) {
  const [broken, setBroken] = useState(false)
  const sizeStyle = { width: size, height: size }
  if (broken || !src) {
    return (
      <div
        aria-label={alt}
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-line bg-glass text-paper/70 ${className}`}
        style={sizeStyle}
      >
        <span className="text-[11px] font-semibold tracking-[0.04em]">{fallback}</span>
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

export default function Home({ onSelect }) {
  const { home, avatar } = content

  return (
    <div className="space-y-8">
      <div data-readable className="flex flex-wrap items-center gap-3">
        <Avatar
          src={avatar.src}
          alt={avatar.alt}
          fallback={avatar.fallback}
          size={44}
        />
        <div className="inline-flex items-center gap-2 rounded-full border border-line bg-glass px-3 py-1.5 text-[12px] text-paper/60">
          <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full rounded-full bg-amber/60" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-amber" />
          </span>
          {home.availability}
        </div>
      </div>

      <div className="space-y-4">
        <h2
          data-readable
          className="max-w-[640px] text-3xl font-semibold leading-[1.08] tracking-[-0.03em] text-paper md:text-[2.6rem]"
        >
          {home.headline}
        </h2>
        <p data-readable className="max-w-[560px] text-[15px] leading-7 text-paper/60">
          {home.sub}
        </p>
      </div>

      <p data-readable className="max-w-[560px] min-w-0 text-[15px] leading-7 text-paper/70">
        {home.intro}
      </p>

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => onSelect?.(home.primaryCta?.tab || 'contact')}
          className="inline-flex w-full items-center justify-center rounded-lg bg-amber px-5 py-2.5 text-[13px] font-semibold text-[#1a1207] transition-colors duration-150 hover:bg-[#ffb04d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber md:w-auto"
        >
          {home.primaryCta?.label || 'Start a project'}
        </button>
        <CvDownloadButton
          label={home.secondaryCta}
          className="inline-flex items-center text-[13px] font-medium text-paper/55 underline decoration-paper/25 underline-offset-4 transition-colors duration-150 hover:text-paper/90 hover:decoration-accent/60"
        />
      </div>
    </div>
  )
}
