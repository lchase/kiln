import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ShownKind, useReruns } from '@/lib/api'
import { TaskPage } from '@/pages/task'

/** A past task that ran again, as the page of any task shows it. */
export function RerunPage({ id }: { id: number }) {
  const { data, error } = useReruns()
  const rerun = data?.reruns.find((one) => one.id === id)
  if (rerun) {
    return (
      <ShownKind.Provider value="reruns">
        <TaskPage summary={rerun} />
      </ShownKind.Provider>
    )
  }
  if (!data && !error) return <Loading />
  return (
    <>
      <PageHeader title="There is no such rerun" above={<BackLink href="/sets" label="Task sets" />} />
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The reruns couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </>
  )
}
