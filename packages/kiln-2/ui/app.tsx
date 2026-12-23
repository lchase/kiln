import { ThemePicker } from '@/components/theme-picker'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'

export function App() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b px-6 py-3">
        <h1 className="text-lg font-semibold">Kiln 2.0</h1>
        <ThemePicker />
      </header>
      <main className="flex flex-1 p-6">
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tasks yet</EmptyTitle>
            <EmptyDescription>Tasks will appear here once you can add them.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </main>
    </div>
  )
}
