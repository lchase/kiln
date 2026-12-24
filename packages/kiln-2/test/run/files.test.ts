import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { collectFiles, HANDOVER, typeOf } from '../../src/run/files.js'

describe('files that a stage hands over', () => {
  let dir: string
  let worktree: string
  let target: string
  const put = (name: string, content: string | Buffer) => {
    const file = path.join(worktree, HANDOVER, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  const collect = () => collectFiles(worktree, target, (text) => text.replaceAll('secret', '***'))

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kiln2-files-'))
    worktree = path.join(dir, 'worktree')
    target = path.join(dir, 'files', 'run-1')
    mkdirSync(worktree)
  })

  it('moves them all, cleans text, and leaves other content as it is', () => {
    const picture = Buffer.from([0x89, 0, 1, 2, ...Buffer.from('secret')])
    put('a/after.png', picture)
    put('log.txt', 'a secret')
    expect(collect()).toEqual([{ name: 'a/after.png', size: picture.length }, { name: 'log.txt', size: 5 }])
    expect(readFileSync(path.join(target, 'log.txt'), 'utf8')).toBe('a ***')
    expect(readFileSync(path.join(target, 'a/after.png'))).toEqual(picture)
    expect(existsSync(path.join(worktree, HANDOVER))).toBe(false)
  })

  it('gives the same list again after a stop, also one in the middle', () => {
    put('log.txt', 'x')
    mkdirSync(`${target}.unfinished`, { recursive: true })
    writeFileSync(path.join(`${target}.unfinished`, 'half.txt'), '')
    const files = collect()
    expect(files).toEqual([{ name: 'log.txt', size: 1 }])
    expect(collect()).toEqual(files)
    expect(readdirSync(path.dirname(target))).toEqual(['run-1'])
  })

  it('makes nothing when there is nothing', () => {
    expect(collect()).toEqual([])
    expect(existsSync(path.dirname(target))).toBe(false)
  })

  it('never follows a link', () => {
    const outside = path.join(dir, 'outside')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'key'), 'mine')
    symlinkSync(outside, path.join(worktree, HANDOVER))
    expect(collect()).toEqual([])
    expect(readdirSync(outside)).toEqual(['key'])

    put('log.txt', 'x')
    symlinkSync(path.join(outside, 'key'), path.join(worktree, HANDOVER, 'key.txt'))
    expect(collect).toThrow("key.txt in .kiln-files is a link or something else that isn't a file")
    expect(existsSync(target)).toBe(false)
  })

  it('refuses too much', () => {
    put('big.bin', Buffer.alloc(10 * 1024 * 1024 + 1))
    expect(collect).toThrow('big.bin is larger than 10 MB')
    for (let count = 0; count < 100; count++) put(`${count}.txt`, '')
    expect(collect).toThrow('it handed over 101 files, and Kiln takes up to 100')
  })

  it('shows only pictures as what they are', () => {
    const text = Buffer.from('<script>x</script>')
    expect([typeOf('a.PNG', text), typeOf('a.svg', text), typeOf('a.html', text), typeOf('a.bin', Buffer.from([0]))]).toEqual([
      'image/png', 'text/plain; charset=utf-8', 'text/plain; charset=utf-8', 'application/octet-stream',
    ])
  })
})
