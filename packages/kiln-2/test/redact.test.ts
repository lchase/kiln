import { describe, expect, it } from 'vitest'
import { createRedactor } from '../src/redact.js'

const { text, json } = createRedactor({ JIRA_API_TOKEN: 'plain-looking-value', EDITOR: 'some-editor', DB_PASSWORD: 'short' })
// Built at run time, so secret scanners do not flag this file.
const fake = (prefix: string, length = 36) => prefix + 'aB3'.repeat(length / 3)

describe('redactor', () => {
  it.each([
    fake('ghp_'),
    fake('github_pat_'),
    fake('sk-ant-api03-'),
    fake('xoxb-'),
    `AKIA${'A1B2'.repeat(4)}`,
    `${fake('eyJ')}.${fake('eyJ')}.${fake('x')}`,
    `-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----`,
  ])('removes a secret by its shape: %s', (secret) => {
    expect(text(`before ${secret} after`)).toBe('before [redacted] after')
  })

  it("removes the values of this machine's secret variables, whatever they look like", () => {
    expect(text('got plain-looking-value from some-editor')).toBe('got [redacted] from some-editor')
  })

  it.each([
    ['API_KEY=abcd1234efgh', 'API_KEY=[redacted]'],
    ['password: "hunter2"', 'password: "[redacted]"'],
    ['{"clientSecret": "x y"}', '{"clientSecret": "[redacted]"}'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic [redacted]'],
    ['curl -H "authorization: Bearer abcdefgh12345678"', 'curl -H "authorization: Bearer [redacted]"'],
    ['postgres://me:pa55word@db/x', 'postgres://me:[redacted]@db/x'],
  ])('removes a secret by its name or place: %s', (input, output) => {
    expect(text(input)).toBe(output)
    expect(text(output)).toBe(output)
  })

  it.each([
    'Rotate the token when the password changes.',
    'const token = readToken(request)',
    'token: string',
    'The primary key = the issue key',
    'https://example.com:8080/a@b',
  ])('leaves ordinary text alone: %s', (input) => {
    expect(text(input)).toBe(input)
  })

  it('walks nested values and keeps everything else', () => {
    expect(json({ a: [fake('ghp_'), 1, null], b: { apiKey: 'zz', ok: true } })).toEqual({
      a: ['[redacted]', 1, null],
      b: { apiKey: '[redacted]', ok: true },
    })
  })
})
