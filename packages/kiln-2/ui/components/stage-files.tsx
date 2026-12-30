import type { HistoryEntry } from '../../src/task.js'
import { useShown } from '@/lib/api'
import { filesOf, isPicture, sizeLabel, visitLabel } from '@/lib/task-view'

interface StageFilesProps {
  taskId: number
  history: HistoryEntry[]
  /** Only what this visit handed over. */
  visit?: string
}

/** Screenshots and other files that stages handed over. */
export function StageFiles({ taskId, history, visit }: StageFilesProps) {
  const { fileUrl } = useShown()
  return filesOf(history, visit).map(({ visit: from, files }) => (
    <section key={from} className="flex flex-col gap-2">
      <h3 className="text-sm text-muted-foreground">Files from {visitLabel(from)}</h3>
      <ul className="grid gap-3 sm:grid-cols-2">
        {files.map(({ name, size }) => (
          <li key={name} className="min-w-0">
            <a href={fileUrl(taskId, from, name)} target="_blank" rel="noreferrer" className="flex flex-col gap-1 text-sm underline-offset-4 hover:underline">
              {isPicture(name) && (
                <img src={fileUrl(taskId, from, name)} alt="" loading="lazy" className="max-h-64 w-full rounded-md border bg-muted object-contain" />
              )}
              <span className="wrap-anywhere">{name}</span>
            </a>
            <span className="text-xs text-muted-foreground">{sizeLabel(size)}</span>
          </li>
        ))}
      </ul>
    </section>
  ))
}
