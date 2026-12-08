import content from '../../data/content'

export default function Skills() {
  const groups = content.skills || []

  return (
    <div className="divide-y divide-line-soft border-y border-line-soft">
      {groups.map((group) => (
        <div
          key={group.group}
          className="grid gap-4 py-5 md:grid-cols-[200px_1fr] md:items-start md:gap-6"
        >
          <h2 data-readable className="text-[13px] font-medium text-paper/80">
            {group.group}
          </h2>
          <ul data-readable className="flex flex-wrap gap-2" aria-label={group.group}>
            {(group.items || []).map((item) => (
              <li
                key={item}
                className="rounded-md border border-line bg-glass px-2.5 py-1.5 text-[12px] leading-none text-paper/60"
              >
                {item}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
