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

import { isCallOptOutMessage, isStopReply } from './optout'

describe('isStopReply', () => {
  it.each(['STOP', 'stop', ' Stop. ', 'unsubscribe', 'Stop calling', "don't call", 'DND'])('is a stop reply: %s', (t) => {
    expect(isStopReply(t)).toBe(true)
  })
  it.each(['stop by tomorrow', 'please stop the car', 'ok', 'no', 'call me later', ''])('is not a stop reply: %s', (t) => {
    expect(isStopReply(t)).toBe(false)
  })
})

describe('isCallOptOutMessage', () => {
  it('covers a bare STOP and the longer phrases', () => {
    expect(isCallOptOutMessage('STOP')).toBe(true)
    expect(isCallOptOutMessage("Please don't call me again")).toBe(true)
    expect(isCallOptOutMessage('Hi, what is the price of ceramic coating?')).toBe(false)
    expect(isCallOptOutMessage('call me after 5')).toBe(false)
  })
})
