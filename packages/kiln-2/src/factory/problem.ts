/** Something to tell the operator about a factory file. */
export interface Problem {
  /** Path from the factory's root folder. */
  file: string
  line?: number
  message: string
}

export function formatProblem({ file, line, message }: Problem): string {
  return `${file}${line === undefined ? '' : `:${line}`}: ${message}`
}
