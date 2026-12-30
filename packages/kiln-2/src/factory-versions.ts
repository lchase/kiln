// The versions of the factory. The page and the server both use it, so nothing here may need Node.js.
import type { FactoryChange } from './factory/changes.js'
import type { ChangedFile } from './task.js'

/** One version of the factory that a task ran on, or the newest one. */
export interface FactoryVersion {
  /** Names the exact contents of its files. */
  version: string
  /** What you call it. */
  name?: string
  /** When its first task started. Missing when none has. */
  since?: string
  /** How many of its tasks haven't ended. */
  unfinished: number
  /** New tasks start on it. */
  isCurrent?: true
  /** The same for versions that differ only in their repositories. */
  workings: string
  /** The version whose first task was the last one before. */
  before?: string
  /** What is different from `before`. Missing when Kiln has no copy of one of them any more. */
  changes?: FactoryChange[]
}

export interface VersionChange {
  changes: FactoryChange[]
  files: ChangedFile[]
}
