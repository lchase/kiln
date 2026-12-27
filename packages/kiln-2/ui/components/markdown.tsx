import type { ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { hostOf } from '@/lib/output-view'
import { cn } from '@/lib/utils'

/** The page has its own headings, so the ones in a text are only as large as the text needs. */
const heading = (className: string) =>
  function Heading({ children }: { children?: ReactNode }) {
    return <h4 className={cn('font-semibold not-first:mt-2', className)}>{children}</h4>
  }

const components: Components = {
  h1: heading('text-base'),
  h2: heading('text-base'),
  h3: heading(''),
  h4: heading(''),
  h5: heading(''),
  h6: heading(''),
  // As in GitHub's comments, a line break in the text is one on the page.
  p: ({ children }) => <p className="whitespace-pre-line">{children}</p>,
  ul: ({ children }) => <ul className="flex list-disc flex-col gap-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="flex list-decimal flex-col gap-1 pl-6">
      {children}
    </ol>
  ),
  // A block in it needs room, and plain text in it doesn't.
  li: ({ children }) => <li className="pl-1 has-[>input]:list-none has-[>input]:-ml-4 [&>*+*]:mt-2 [&>ol]:mt-1 [&>ul]:mt-1">{children}</li>,
  a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  // Loading a picture tells whoever hosts it that you are looking. So it is a link.
  img: ({ src, alt }) => <MarkdownLink href={typeof src === 'string' ? src : undefined}>{alt || 'Picture'}</MarkdownLink>,
  code: ({ children }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>,
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs [&_code]:p-0" tabIndex={0}>
      {children}
    </pre>
  ),
  blockquote: ({ children }) => <blockquote className="flex flex-col gap-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="border-border" />,
  table: ({ children }) => (
    <div className="overflow-x-auto" tabIndex={0}>
      <table className="text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border px-2 py-1 font-semibold">{children}</th>,
  td: ({ children }) => <td className="border px-2 py-1 align-top">{children}</td>,
}

/**
 * Text that an agent or a ticket wrote in markdown, as reading text. It can come from anyone, so HTML in it stays visible as text,
 * a link says where it goes, and nothing loads from elsewhere.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-2 text-[15px] leading-6 max-w-[70ch] wrap-anywhere', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const host = hostOf(href)
  // Such as an address inside the repository, which leads nowhere from here.
  if (!host) return <span>{children}</span>
  return (
    <>
      <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-4">
        {children}
      </a>
      {children !== href && <span className="text-muted-foreground"> ({host})</span>}
    </>
  )
}
