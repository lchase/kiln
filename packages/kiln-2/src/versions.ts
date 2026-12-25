import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { ToolVersions } from './task.js'

const versionIn = (file: string | URL) => (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version

/** Read once, because updating the files doesn't change a Kiln that is already running. */
const kiln = (() => {
  const version = versionIn(new URL('../package.json', import.meta.url))
  // The build leaves the commit here. There is none when Kiln runs from its source.
  const commit = new URL('./commit.txt', import.meta.url)
  return existsSync(commit) ? `${version} (${readFileSync(commit, 'utf8').trim()})` : version
})()

/** What a visit that starts now runs with. Every run starts yak anew from its files, so that is read each time. */
export function toolVersions(): ToolVersions {
  return { kiln, yak: versionIn(createRequire(import.meta.url).resolve('@lchase/yak/package.json')) }
}
