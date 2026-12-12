import { describe, expect, it } from 'vitest'
import { corsFor, readLeadBody } from './http'

const post = (body: string, type: string) => new Request('https://x.test/api/lead-capture/k', { method: 'POST', body, headers: { 'content-type': type } })

describe('readLeadBody', () => {
  it('reads JSON, including a text/plain post that skips the browser preflight', async () => {
    expect(await readLeadBody(post('{"phone":"1"}', 'application/json'))).toEqual({ ok: true, value: { phone: '1' } })
    expect(await readLeadBody(post('{"phone":"1"}', 'text/plain;charset=UTF-8'))).toEqual({ ok: true, value: { phone: '1' } })
  })
  it('reads an URL-encoded form and keeps the first value of a repeated field', async () => {
    const r = await readLeadBody(post('name=Asha+Rao&phone=%2B919876543210&name=Other', 'application/x-www-form-urlencoded'))
    expect(r).toEqual({ ok: true, value: { name: 'Asha Rao', phone: '+919876543210' } })
  })
  it('refuses broken JSON and oversized bodies', async () => {
    expect(await readLeadBody(post('{nope', 'application/json'))).toEqual({ ok: false, reason: 'invalid' })
    expect(await readLeadBody(post('x'.repeat(40 * 1024), 'text/plain'))).toEqual({ ok: false, reason: 'too_large' })
  })
})

describe('corsFor', () => {
  it('needs nothing for a server-to-server post', () => {
    expect(corsFor(null, ['https://a.test'])).toEqual({ ok: true, headers: {} })
  })
  it('allows any site when none are listed, and only listed ones otherwise', () => {
    expect(corsFor('https://any.test', [])).toMatchObject({ ok: true, headers: { 'Access-Control-Allow-Origin': '*' } })
    expect(corsFor('https://a.test', ['https://a.test'])).toMatchObject({ ok: true, headers: { 'Access-Control-Allow-Origin': 'https://a.test', Vary: 'Origin' } })
    expect(corsFor('https://evil.test', ['https://a.test'])).toEqual({ ok: false, headers: {} })
  })
})
