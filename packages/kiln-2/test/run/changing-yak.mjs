// The real yak, whose mock agent changes no files. So this puts the files from `test/fixtures/<stage>/files.json` in place first.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const [yak, ...args] = process.argv.slice(2)
const file = args.find((arg) => arg.endsWith('.json') && existsSync(arg))
const name = file && JSON.parse(readFileSync(file, 'utf8')).name
const files = path.join('test', 'fixtures', String(name), 'files.json')
if (existsSync(files)) for (const [to, text] of Object.entries(JSON.parse(readFileSync(files, 'utf8')))) writeFileSync(to, text)
process.exit(spawnSync(process.execPath, [yak, ...args], { stdio: 'inherit' }).status ?? 1)
