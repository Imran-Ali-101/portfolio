import content from '../../data/content'

const REDUCED_MOTION =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Pure-CSS 3D tilt: pointer position becomes --rx/--ry (rotation) and
 * --mx/--my (shine origin) on the element. No React state, no per-frame render;
 * content.css owns the transform, transition and shine overlay.
 */
function handleTiltMove(event) {
  if (REDUCED_MOTION) return
  const el = event.currentTarget
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const px = (event.clientX - rect.left) / rect.width
  const py = (event.clientY - rect.top) / rect.height
  el.style.setProperty('--rx', `${(-(py - 0.5) * 8).toFixed(2)}deg`)
  el.style.setProperty('--ry', `${((px - 0.5) * 8).toFixed(2)}deg`)
  el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`)
  el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`)
}

function resetTilt(event) {
  const el = event.currentTarget
  el.style.setProperty('--rx', '0deg')
  el.style.setProperty('--ry', '0deg')
  el.style.setProperty('--mx', '50%')
  el.style.setProperty('--my', '50%')
}

export default function Projects() {
  const projects = content.projects || []

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {projects.map((project) => (
        <article
          key={project.name}
          onPointerMove={handleTiltMove}
          onPointerLeave={resetTilt}
          onPointerCancel={resetTilt}
          className="project-card group flex min-h-[168px] flex-col rounded-xl border border-line-soft bg-glass p-5 hover:border-accent/40"
        >
          <span className="project-card__shine" aria-hidden="true" />

          <div data-readable className="mb-4 flex items-start justify-between gap-4">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-paper/90">
              {project.name}
            </h2>
          </div>

          <p data-readable className="min-w-0 text-[13px] leading-6 text-paper/55">
            {project.description}
          </p>

          <div data-readable className="mt-4 flex flex-wrap gap-2">
            {(project.tech || []).map((tag) => (
              <span
                key={tag}
                className="rounded-md border border-line-soft px-2 py-1 text-[11px] text-paper/45"
              >
                {tag}
              </span>
            ))}
          </div>

          <div className="mt-auto flex flex-wrap items-center gap-3 pt-5">
            {project.github ? (
              <a
                href={project.github}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-md border border-line bg-transparent px-3 py-1.5 text-[12px] font-medium text-paper/70 transition-colors duration-150 hover:border-accent/40 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
              >
                GitHub
              </a>
            ) : null}
            {project.live ? (
              <a
                href={project.live}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-md border border-line bg-transparent px-3 py-1.5 text-[12px] font-medium text-paper/70 transition-colors duration-150 hover:border-accent/40 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
              >
                Live
              </a>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  )
}
