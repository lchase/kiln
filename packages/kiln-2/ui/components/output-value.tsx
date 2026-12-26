import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { inlineTokens, shapeOf } from '@/lib/output-view'

/** A string with its inline markdown. Rendered as React text only, so agent output can't inject HTML or links. */
export function InlineText({ text }: { text: string }) {
  return inlineTokens(text).map((token, index) => {
    switch (token.kind) {
      case 'code':
        return (
          <code key={index} className="rounded bg-muted px-1 font-mono text-xs">
            {token.text}
          </code>
        )
      case 'strong':
        return <strong key={index}>{token.text}</strong>
      case 'em':
        return <em key={index}>{token.text}</em>
      default:
        return token.text
    }
  })
}

/** A JSON value laid out by its shape: lists as numbered lists, keys as labels, lists of objects as rows. */
export function OutputValue({ value }: { value: unknown }) {
  const shape = shapeOf(value)
  switch (shape.kind) {
    case 'text':
      return (
        <p className="wrap-anywhere whitespace-pre-wrap">
          <InlineText text={shape.text} />
        </p>
      )
    case 'scalar':
      return <span className="font-mono text-xs">{shape.text}</span>
    case 'empty':
      return <span className="text-muted-foreground">{Array.isArray(value) ? 'Empty list' : 'Empty'}</span>
    case 'strings':
      return (
        <ol className="list-decimal space-y-1 pl-6">
          {shape.items.map((item, index) => (
            <li key={index} className="wrap-anywhere whitespace-pre-wrap">
              <InlineText text={item} />
            </li>
          ))}
        </ol>
      )
    case 'list':
      return (
        <ol className="list-decimal space-y-1 pl-6">
          {shape.items.map((item, index) => (
            <li key={index}>
              <OutputValue value={item} />
            </li>
          ))}
        </ol>
      )
    case 'object':
      return (
        <dl className="flex flex-col gap-2">
          {shape.entries.map(([key, item]) => (
            <div key={key} className="flex flex-col gap-1">
              <dt className="font-mono text-xs text-muted-foreground">{key}</dt>
              <dd>
                <OutputValue value={item} />
              </dd>
            </div>
          ))}
        </dl>
      )
    case 'rows':
      return (
        <Table>
          <TableHeader>
            <TableRow>
              {shape.columns.map((column) => (
                <TableHead key={column} className="font-mono">
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shape.rows.map((row, index) => (
              <TableRow key={index}>
                {shape.columns.map((column) => (
                  <TableCell key={column}>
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
