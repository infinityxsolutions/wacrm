import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider, useFormatter, useTranslations } from 'next-intl'

function Deadline() {
  const t = useTranslations('X')
  return <>{t('by', { time: useFormatter().dateTime(new Date('2027-01-01T13:01:00Z'), { hour: 'numeric', minute: '2-digit' }) })}</>
}

// The dashboard shell nests a provider that only sets the time zone; the texts must still come through.
it('keeps the texts and uses the inner time zone', () => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ X: { by: 'Reply by {time}' } }}>
      <NextIntlClientProvider locale="en" timeZone="Asia/Kolkata">
        <Deadline />
      </NextIntlClientProvider>
    </NextIntlClientProvider>,
  )
  expect(html.replace(/\s/g, ' ')).toBe('Reply by 6:31 PM')
})
