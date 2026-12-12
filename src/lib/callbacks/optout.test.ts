import { describe, expect, it } from 'vitest'
import { wantsNoCall } from './optout'

describe('wantsNoCall', () => {
  it.each([
    "Don't call me again",
    'please do not call me',
    'Stop calling me!',
    'never call this number',
    'remove my number',
    'I am not interested',
    'unsubscribe',
    'call mat karo',
    'DND please',
    'wrong number',
  ])('is an opt-out: %s', (text) => {
    expect(wantsNoCall(text)).toBe(true)
  })
  it.each([
    'Yes, now is a good time',
    'What is the price of ceramic coating?',
    "I don't know yet",
    'Can you call me later?',
    "Not now, call me after 5 pm",
    "don't call me today, call tomorrow morning",
    'I am busy right now, call me at 6',
    '',
  ])('is not an opt-out: %s', (text) => {
    expect(wantsNoCall(text)).toBe(false)
  })
  it('still opts out when a strong phrase comes with a time', () => {
    expect(wantsNoCall('stop calling me, not tomorrow, not ever')).toBe(true)
  })
})
