import { describe, expect, it, vi } from 'vitest'
import { listLeads, parseLeadFilters } from './list'

const parse = (q: string) => parseLeadFilters(new URLSearchParams(q))

describe('parseLeadFilters', () => {
  it('has safe defaults and clamps bad input', () => {
    expect(parse('')).toEqual({ days: 30, channel: null, campaign: null, tagId: null, search: null, page: 1 })
    expect(parse('days=9999&page=-2&tag=drop')).toMatchObject({ days: 365, page: 1, tagId: null })
  })

  it('tells "any campaign" apart from "campaign not known"', () => {
    expect(parse('campaign=').campaign).toBe('')
    expect(parse('q=x').campaign).toBeNull()
  })
})

it('pages through the SQL function and strips the total from each row', async () => {
  const rpc = vi.fn(async () => ({ data: [{ id: '1', total: '51' }], error: null }))
  const out = await listLeads({ rpc } as never, 'A', { ...parse('page=2') })
  expect(out).toEqual({ leads: [{ id: '1' }], total: 51 })
  expect(rpc).toHaveBeenCalledWith('lead_list', expect.objectContaining({ p_account_id: 'A', p_offset: 50, p_limit: 50 }))
})
