import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isRead, isTicketFolder } from '../plan.js'
import type { TicketFolder } from './folder.js'

/** Reads the files of a folder that can be tickets. Throws when there is no such folder. */
export function readFolder(folder: string): TicketFolder & { path: string } {
  const full = path.resolve(folder)
  const inside = (name: string) => readdirSync(path.join(full, name), { withFileTypes: true })
  const names = inside('.').flatMap((entry) => {
    if (entry.isFile()) return [entry.name]
    return entry.isDirectory() && isTicketFolder(entry.name) ? inside(entry.name).filter((file) => file.isFile()).map((file) => `${entry.name}/${file.name}`) : []
  })
  const name = path.basename(full)
  return {
    name: isTicketFolder(name) ? path.basename(path.dirname(full)) : name,
    path: full,
    files: names.filter(isRead).map((file) => ({ name: file, text: readFileSync(path.join(full, file), 'utf8') })),
  }
}
