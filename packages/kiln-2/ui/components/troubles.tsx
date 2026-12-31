import type { Setback } from '../../src/setbacks.js'

/** What exactly was wrong, one below the other. */
export const Troubles = ({ troubles }: Pick<Setback, 'troubles'>) => (
  <ul className="flex flex-col gap-3 pt-3 pl-6">
    {troubles.map(({ text, place, isLog }, index) => (
      <li key={index} className="flex min-w-0 flex-col gap-1">
        {place && <span className="font-mono text-xs wrap-anywhere text-muted-foreground">{place}</span>}
        {isLog ? <pre className="max-h-72 overflow-auto rounded-sm bg-background p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{text}</pre> : <p className="max-w-[80ch] whitespace-pre-line wrap-anywhere">{text}</p>}
      </li>
    ))}
  </ul>
)
