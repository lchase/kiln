import type { Progress, ReviewedPull } from '../task.js'

/** The limit of a kind of work that names none. */
export const NEW_TASKS_PER_DAY = 10

/** One thing in a source that you marked as ready. */
export interface ReadyItem {
  /** Names it within its source, always the same way, such as `owner/repo#12`. Kiln adds each key once. */
  key: string
  title: string
  /** Where you can look at it. */
  url?: string
  /** When it was last changed. Without it, Kiln reads an item each time to find out. */
  changedAt?: string
  /** The rule of a tool that it names, such as `java:S1128`, when there is just one. */
  rule?: string
  /** It has parts, so Kiln reads it with `readPlan` and never builds it itself. */
  isPlan?: boolean
}

/** Something that has to be done before an item can start. */
export interface Blocker {
  /** Named like an item of the same source. */
  key: string
  /** `dropped` when it was closed without being done, and `missing` when the source can't find it. */
  state: 'open' | 'done' | 'dropped' | 'missing'
}

export interface SourceItem extends ReadyItem {
  /** `owner/name`. Kiln checks that the factory has it. */
  repo: string
  text: string
  /** However the source keeps them: as links, or in the text. Kiln decides what to do about them. */
  blockedBy: Blocker[]
  /** Set when the item is a pull request to read. */
  pull?: ReviewedPull
  /** The bot that wrote it, when you trust it for this kind of work. */
  reportedBy?: string
  createdAt?: string
  /** Why Kiln must not work on it, for a reason only this source knows. Kiln shows it, and looks again later. */
  skip?: string
}

/** One part of an item that is a plan. */
export interface SourcePart extends Omit<SourceItem, 'isPlan'> {
  /** Like that of a blocker. */
  state: Blocker['state']
  /** The keys of the blockers that the source keeps as links. They are in `blockedBy` too. */
  linked: string[]
  /** The keys of the blockers that have to be released too. They are in `blockedBy` too. */
  needsRelease: string[]
  /** What the text names as a blocker without saying which item that is. */
  unplaced: string[]
}

/** An item whose parts are built, and not the item itself. */
export interface SourcePlan extends ReadyItem {
  repo: string
  skip?: string
  parts: SourcePart[]
}

export interface ReadyList {
  /** The ones to start first come first. */
  items: ReadyItem[]
  /** What couldn't be listed, when the rest could. */
  problems: string[]
}

/** What the last task for an item was about. */
export interface Since {
  /** When it got into the state that it is in. */
  at: string
  /** The commit that it had of a pull request. */
  commit?: string
}

/** Shows in the source how a task is going. */
export interface StatusReport {
  /** The ones this source can show. For any other, it only takes the last one away. */
  readonly supported: readonly Progress[]
  /** Shows this status and no older one. Without a status, shows none. Kiln may send the same one again. */
  send(key: string, progress: Progress | undefined, signal: AbortSignal): Promise<void>
}

/**
 * A place that work comes from. It turns its own data, such as labels, statuses
 * and links, into what Kiln knows. When to ask, never
 * adding anything twice, limits, and showing what went wrong are the same for
 * every source, and `Intake` does them.
 */
export interface Source {
  /** Short and fixed, such as `github`. It is saved with each task. */
  readonly name: string
  /** What the page calls it, such as `GitHub issues`. */
  readonly title: string
  /** What makes something ready, in words. */
  readonly ready: string
  /** Everything that is ready now. `repositories` are the ones in the factory, for a source that looks in each. */
  list(repositories: string[], signal: AbortSignal): Promise<ReadyList>
  /** One item as it is now. Undefined when it is gone or not ready any more. */
  read(key: string, signal: AbortSignal): Promise<SourceItem | undefined>
  /** What has to be done before this item, whether it is ready or not. */
  blockersOf(key: string, signal: AbortSignal): Promise<Blocker[]>
  /** An item with its parts, also when it has none any more. Undefined when it is gone or not ready any more. Parts don't
   * need to be ready themselves. `repositories` are the ones in the factory. Missing when the source has no such items. */
  readPlan?(key: string, repositories: string[], signal: AbortSignal): Promise<SourcePlan | undefined>
  /** The ready item that this one is a part of. */
  parentOf?(key: string, signal: AbortSignal): Promise<string | undefined>
  /** Whether its task has to start again since then. Missing when a source's items are done only once. */
  isAskedAgain?(key: string, since: Since, signal: AbortSignal): Promise<boolean>
  /** What it asks again for makes the work that is still going on useless, so that ends first. */
  readonly replaces?: boolean
  /** Missing when it is turned off, or the source has no way to show it. */
  readonly report?: StatusReport
}

/** The whole source can't be used now, for example because it is down or
 * refuses the credentials. Any other error is about one item only. */
export class SourceDownError extends Error {
  override name = 'SourceDownError'

  constructor(
    message: string,
    /** Asking again before this is no use. */
    readonly retryAt?: Date,
  ) {
    super(message)
  }
}
