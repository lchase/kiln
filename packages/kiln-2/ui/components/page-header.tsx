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

export function BackLink() {
  return (
    <Button asChild variant="ghost" size="sm" className="-ml-2.5 self-start">
      <Link href="/">
        <ArrowLeftIcon aria-hidden /> Tasks
      </Link>
    </Button>
  )
}
