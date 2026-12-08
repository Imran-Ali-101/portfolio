import content from '../../data/content'

export default function Services({ onSelect }) {
  const services = content.services || []

  return (
    <div className="space-y-8">
      <div className="divide-y divide-line-soft border-y border-line-soft">
        {services.map((service, index) => (
          <div
            key={service.title}
            className="grid gap-4 py-6 md:grid-cols-[200px_1fr] md:gap-6"
          >
            <div data-readable className="flex items-start gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-accent">
                0{index + 1}
              </span>
              <h2 className="text-[14px] font-medium text-paper/90">
                {service.title}
              </h2>
            </div>

            <div>
              <p data-readable className="max-w-[440px] min-w-0 text-[13px] leading-6 text-paper/55">
                {service.description}
              </p>
            </div>
          </div>
        ))}
      </div>

      <p data-readable className="text-[13px] leading-6 text-paper/45">
        Have something in mind?{' '}
        <button
          type="button"
          onClick={() => onSelect?.('contact')}
          className="text-paper/70 underline decoration-paper/25 underline-offset-4 transition-colors duration-150 hover:text-accent hover:decoration-accent/60"
        >
          Get in touch
        </button>
        .
      </p>
    </div>
  )
}
