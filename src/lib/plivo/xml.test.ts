import { expect, it } from 'vitest'
import { openingLine } from '@/lib/callbacks/script'
import { recordingFields } from './webhook-request'
import { buildVoiceTurnXml, splitLastSentence } from './xml'

it('says the whole AI disclosure before it listens, then asks the question while listening', () => {
  const xml = buildVoiceTurnXml({ speakText: openingLine({ name: 'Asha', business: 'Shine', service: 'PPF' }), actionUrl: 'https://x.test/a?call=1&b=2' })
  const listening = xml.indexOf('<GetInput')
  expect(xml.indexOf('I am an AI')).toBeLessThan(listening)
  expect(xml.indexOf('may be recorded')).toBeLessThan(listening)
  expect(xml.indexOf('good time for two minutes?')).toBeGreaterThan(listening)
  expect(xml).toContain('a?call=1&amp;b=2')
})

it('uses a speech model that exists for Indian English, and says goodbye before hanging up', () => {
  const xml = buildVoiceTurnXml({ speakText: 'Hello.', actionUrl: 'https://x.test' })
  expect(xml).not.toContain('phone_call')
  expect(xml.match(/speechModel="command_and_search"/g)).toHaveLength(2)
  expect(xml.indexOf('Goodbye')).toBeLessThan(xml.indexOf('<Hangup/>'))
})

it('splits off only a short last sentence, and keeps prices whole', () => {
  expect(splitLastSentence('PPF starts from Rs. 45,000. Shall I book a visit?')).toEqual({ before: 'PPF starts from Rs. 45,000.', last: 'Shall I book a visit?' })
  expect(splitLastSentence('One sentence')).toEqual({ before: '', last: 'One sentence' })
  const text = 'It is 4.5 mil thick'
  expect(splitLastSentence(text)).toEqual({ before: '', last: text })
})

it('reads the recording callback in every shape', () => {
  const want = { callUuid: 'u1', url: 'https://r.test/1.mp3', seconds: 43 }
  expect(recordingFields({ call_uuid: 'u1', record_url: want.url, recording_duration: '43' })).toEqual(want)
  expect(recordingFields({ response: JSON.stringify({ call_uuid: 'u1', record_url: want.url, recording_duration: 43 }) })).toEqual(want)
  expect(recordingFields({ CallUUID: 'u1', RecordUrl: want.url, RecordingDuration: '-1' })).toEqual({ ...want, seconds: 0 })
  expect(recordingFields({ api_id: 'a' })).toBeNull()
})
