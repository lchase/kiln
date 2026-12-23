import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Document } from 'yaml'
import type { Problem } from './problem.js'

export type Path = readonly (string | number)[]

/** A YAML mapping that remembers which line each value came from. */
export class YamlSource {
  readonly problems: Problem[] = []
  readonly value: Record<string, unknown> = {}
  readonly #doc: Document
  readonly #lines = new LineCounter()

  constructor(
    readonly file: string,
    text: string,
  ) {
    this.#doc = parseDocument(text, { lineCounter: this.#lines, prettyErrors: false })
    for (const error of this.#doc.errors) {
      const message = error.code === 'DUPLICATE_KEY' ? 'this key is already used in the same block' : error.message
      this.problems.push({ file, line: this.#lines.linePos(error.pos[0]).line, message })
    }
    if (this.problems.length > 0) return

    try {
      const value: unknown = this.#doc.toJS() ?? {}
      if (typeof value === 'object' && !Array.isArray(value)) this.value = value as Record<string, unknown>
      else this.problems.push({ file, line: 1, message: 'must be a list of keys and values' })
    } catch (err) {
      this.problems.push({ file, line: 1, message: err instanceof Error ? err.message : String(err) })
    }
  }

  /** The line of the key or list item at a path, or of the closest thing around it that exists. */
  line(path: Path): number {
    let node: unknown = this.#doc.contents
    let offset = 0
    for (const part of path) {
      if (isMap(node)) {
        const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === String(part))
        if (!isPair(pair) || !isScalar(pair.key)) break
        offset = pair.key.range?.[0] ?? offset
        node = pair.value
      } else if (isSeq(node)) {
        const item: unknown = node.items[Number(part)]
        if (!isMap(item) && !isScalar(item) && !isSeq(item)) break
        offset = item.range?.[0] ?? offset
        node = item
      } else break
    }
    return Math.max(this.#lines.linePos(offset).line, 1)
  }

  problem(path: Path, message: string): Problem {
    return { file: this.file, line: this.line(path), message: path.length > 0 ? `${describe(path)}: ${message}` : message }
  }
}

function describe(path: Path): string {
  return path.reduce<string>((text, part) => {
    if (typeof part === 'number') return `${text}[${part + 1}]`
    return text ? `${text}.${part}` : part
  }, '')
}

/** Splits a Markdown file into its `---` block and its body. Lines in the block keep their numbers. */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } | undefined {
  const match = /^---[ \t]*\n([\s\S]*?\n)??---[ \t]*(?:\n|$)/.exec(text)
  if (!match) return undefined
  return { frontmatter: `\n${match[1] ?? ''}`, body: text.slice(match[0].length).trim() }
}
