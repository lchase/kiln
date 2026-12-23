import type { ReactNode } from 'react'

export function PageHeader({ title, above, children, actions }: { title: string; above?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        {above}
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{title}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">{children}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </header>
  )
}
