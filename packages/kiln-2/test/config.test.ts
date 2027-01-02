import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readConfig } from '../src/config.js'

const home = (text?: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-config-'))
  if (text !== undefined) writeFileSync(path.join(dir, 'config.json'), text)
  return dir
}

it('reads config.json, with the factory folder relative to the home folder', () => {
  const dir = home('{ "factory": "factory", "tasksAtOnce": 2 }')
  expect(readConfig(dir)).toEqual({ factory: path.join(dir, 'factory'), tasksAtOnce: 2 })
  expect(readConfig(home())).toBeUndefined()
})

it('reads the DNS server, disk, memory and cores that agents use', () => {
  const dir = home('{ "factory": "factory", "sandbox": { "dnsResolver": "198.19.0.2", "diskSizeMb": 12288, "memoryMb": 6144, "cpus": 4 } }')
  expect(readConfig(dir)?.sandbox).toEqual({ dnsResolver: '198.19.0.2', diskSizeMb: 12288, memoryMb: 6144, cpus: 4 })
})

it.each([
  ['{ "factory": ', /isn't valid JSON/],
  ['{}', /factory/],
  ['{ "factory": "f", "taskAtOnce": 2 }', /"taskAtOnce" isn't a known setting/],
  ['{ "factory": "f", "tasksAtOnce": 0 }', /tasksAtOnce must be >= 1/],
  ['{ "factory": "f", "sources": { "github": {} } }', /sources\/github must have required property 'label'/],
  ['{ "factory": "f", "sources": { "github": { "label": "a", "statusLabels": { "stuck": "b" } } } }', /"stuck" isn't a known setting/],
  ['{ "factory": "f", "sandbox": { "allow": ["*.example.com"] } }', /sandbox\/allow\/0 must match/],
  ['{ "factory": "f", "sandbox": { "allow": ["https://example.com"] } }', /sandbox\/allow\/0 must match/],
  ['{ "factory": "f", "sandbox": { "off": true } }', /"off" isn't a known setting/],
  ['{ "factory": "f", "sandbox": { "dnsResolver": "vpn.example.com" } }', /sandbox\/dnsResolver must match/],
  ['{ "factory": "f", "sandbox": { "dnsResolver": "198.19.0.256" } }', /sandbox\/dnsResolver must match/],
  ['{ "factory": "f", "sandbox": { "diskSizeMb": 1024 } }', /sandbox\/diskSizeMb must be >= 4096/],
  ['{ "factory": "f", "sandbox": { "memoryMb": 128 } }', /sandbox\/memoryMb must be >= 512/],
  ['{ "factory": "f", "sandbox": { "cpus": 0 } }', /sandbox\/cpus must be >= 1/],
  ['{ "factory": "f", "sources": { "folders": { "startPlansUpTo": 0 } } }', /startPlansUpTo must be >= 1/],
  ['{ "factory": "f", "sources": { "gitlab": {} } }', /"gitlab" isn't a known setting/],
])('explains a mistake in %s', (text, expected) => {
  expect(() => readConfig(home(text))).toThrow(expected)
})
