import { nameLabel } from '../../src/task.js'
import { Markdown } from '@/components/markdown'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { shapeOf } from '@/lib/output-view'
import { cn } from '@/lib/utils'

/** The most columns that a table still has room for. */
const MAX_COLUMNS = 4

/** A JSON value laid out by its shape: lists as numbered lists, keys as labels, lists of objects as rows. */
export function OutputValue({ value }: { value: unknown }) {
  const shape = shapeOf(value)
  switch (shape.kind) {
    case 'text':
      return <Markdown text={shape.text} />
    case 'scalar':
      return <span className="font-mono text-xs">{shape.text}</span>
    case 'empty':
      return <span className="text-muted-foreground">None</span>
    case 'strings':
      return (
        <ol className="flex list-decimal flex-col gap-1 pl-6">
          {shape.items.map((item, index) => (
            <li key={index} className="pl-1">
              <Markdown text={item} />
            </li>
          ))}
        </ol>
      )
    case 'list':
      return (
        <ol className="flex list-decimal flex-col gap-1 pl-6">
          {shape.items.map((item, index) => (
            <li key={index}>
              <OutputValue value={item} />
            </li>
          ))}
        </ol>
      )
    case 'object':
      return (
        <dl className="flex flex-col gap-3">
          {shape.entries.map(([key, item]) => (
            <div key={key} className="flex flex-col gap-1">
              <dt className="font-semibold wrap-anywhere">{nameLabel(key)}</dt>
              <dd>
                <OutputValue value={item} />
              </dd>
            </div>
          ))}
        </dl>
      )
    case 'rows':
      // More columns than this leave no room to read them.
      if (shape.columns.length > MAX_COLUMNS) return <Records rows={shape.rows} />
      return (
        <Table>
          <TableHeader>
            <TableRow>
              {shape.columns.map((column) => (
                <TableHead key={column}>{nameLabel(column)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shape.rows.map((row, index) => (
              <TableRow key={index}>
                {shape.columns.map((column) => (
                  <TableCell key={column} className={cn('wrap-break-word **:wrap-break-word', String(row[column]).length > 20 && 'min-w-40')}>
                    <OutputValue value={row[column]} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )
    case 'blocks':
      return (
        <ol className="flex flex-col gap-2">
          {shape.items.map((item, index) => (
            <li key={index} className="rounded-md border p-3">
              <OutputValue value={item} />
            </li>
          ))}
        </ol>
      )
  }
}

/** Rows with many columns, each as its own list of names and values. */
function Records({ rows }: { rows: Record<string, unknown>[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {rows.map((row, index) => (
        <li key={index} className="rounded-md border p-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            {Object.entries(row).map(([key, item]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{nameLabel(key)}</dt>
                <dd>
                  <OutputValue value={item} />
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ol>
  )
}
