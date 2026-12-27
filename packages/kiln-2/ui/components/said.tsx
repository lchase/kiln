import type { Thread } from '../../src/open-pull-request.js'
import { Markdown } from '@/components/markdown'

/** What people and bots said on the pull request, oldest first. */
export function Said({ comments }: { comments: Thread['comments'] }) {
  return (
    <ol className="flex flex-col gap-3">
      {comments.map((comment) => (
        <li key={comment.position} className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold wrap-anywhere">
            {comment.by}
            {comment.type === 'pull_request.reviewed' && comment.verdict !== 'commented' && <span className="font-normal text-muted-foreground"> {comment.verdict === 'approved' ? 'approved it' : 'asked for changes'}</span>}
          </span>
          <Markdown text={comment.text} />
        </li>
      ))}
    </ol>
  )
}
