import type { ReactNode } from 'react'
import { ArrowLeftIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Link } from '@/lib/router'

export function PageHeader({ title, above, children, actions }: { title: string; above?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        {above}
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{title}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">{children}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </header>
  )
}

/** To the tasks, or to the page that this one belongs to. */
export function BackLink({ href = '/', label = 'Tasks' }: { href?: string; label?: string }) {
  return (
    <Button asChild variant="ghost" size="sm" className="-ml-2.5 self-start">
      <Link href={href}>
        <ArrowLeftIcon aria-hidden /> {label}
      </Link>
    </Button>
  )
}
