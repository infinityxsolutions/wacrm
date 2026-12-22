import { describe, expect, it } from 'vitest'
import { COPY_PARTS, DEFAULT_COPY, parseSubAccountRequest, subAccountErrorMessage } from './sub-accounts'

const SRC = '17a61bdc-085f-4ab0-8bf9-634cd9cd417a'

describe('parseSubAccountRequest', () => {
  it('accepts a name alone and copies nothing without a source', () => {
    const r = parseSubAccountRequest({ name: '  Dentix   Lounge ' })
    expect(r).toEqual({
      name: 'Dentix Lounge',
      sourceAccountId: null,
      copy: Object.fromEntries(COPY_PARTS.map((k) => [k, false])),
      planId: null,
      comped: false,
    })
  })

  it('uses the default copy set with a source, and applies overrides', () => {
    const r = parseSubAccountRequest({ name: 'Dentix', source_account_id: SRC.toUpperCase(), copy: { knowledge: true, flows: false } })
    if ('error' in r) throw new Error(r.error)
    expect(r.sourceAccountId).toBe(SRC)
    expect(r.copy).toEqual({ ...DEFAULT_COPY, knowledge: true, flows: false })
  })

  it('keeps business content (knowledge, prices) off by default', () => {
    expect(DEFAULT_COPY.knowledge).toBe(false)
    expect(DEFAULT_COPY.prices).toBe(false)
  })

  it('rejects bad input', () => {
    expect(parseSubAccountRequest(null)).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'x' })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'a'.repeat(81) })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', source_account_id: 'nope' })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', source_account_id: SRC, copy: { contacts: true } })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', source_account_id: SRC, copy: { tags: 'yes' } })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', copy: [] })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', plan_id: 'Pro; drop' })).toHaveProperty('error')
    expect(parseSubAccountRequest({ name: 'Dentix', comped: 'true' })).toHaveProperty('error')
  })

  it('reads plan and comped', () => {
    const r = parseSubAccountRequest({ name: 'Dentix', plan_id: 'growth', comped: true })
    if ('error' in r) throw new Error(r.error)
    expect(r.planId).toBe('growth')
    expect(r.comped).toBe(true)
  })
})

describe('subAccountErrorMessage', () => {
  it('maps database errors to admin messages', () => {
    expect(subAccountErrorMessage('invalid_parent: x').status).toBe(409)
    expect(subAccountErrorMessage('source_not_found').status).toBe(404)
    expect(subAccountErrorMessage('invalid_name: x').status).toBe(400)
    expect(subAccountErrorMessage(undefined).status).toBe(500)
  })
})
