import type { Metadata } from 'next'
import { LegalPage } from '@/components/public/public-shell'
import { COMPANY } from '@/lib/legal/company'

export const metadata: Metadata = {
  title: `Data Deletion | ${COMPANY.product}`,
  description: `How to ask ${COMPANY.product} to delete your data, including data received through Facebook, Instagram and WhatsApp.`,
}

export default function DataDeletionPage() {
  return (
    <LegalPage title="Data Deletion Instructions" updated={COMPANY.lastUpdated}>
      <p>
        {COMPANY.product} is a CRM operated by {COMPANY.legalName}. Businesses use it to manage their customers and leads,
        including leads received from Facebook Lead Ads and messages from Instagram, Messenger and WhatsApp. This page explains
        how to have your data deleted.
      </p>

      <h2>If you are a customer or lead of a business that uses {COMPANY.product}</h2>
      <p>
        Your data (for example the name, phone number and email you gave on a Facebook lead form) is held by that business, and we
        process it on its behalf. You can:
      </p>
      <ul>
        <li>Ask the business directly to delete your data. They can remove your contact and conversations in the app.</li>
        <li>
          Or email us at{' '}
          <a className="underline" href={`mailto:${COMPANY.email}`}>
            {COMPANY.email}
          </a>{' '}
          with the subject &ldquo;Data deletion request&rdquo;. Tell us the name of the business and the phone number or email
          address you gave, so we can find your records.
        </li>
      </ul>

      <h2>If you are a business user of {COMPANY.product}</h2>
      <ul>
        <li>
          To remove a Facebook or Instagram connection, open Settings in the app and disconnect it. This deletes the stored
          access token.
        </li>
        <li>
          To delete the whole account and its data, email{' '}
          <a className="underline" href={`mailto:${COMPANY.email}`}>
            {COMPANY.email}
          </a>{' '}
          from the account owner&rsquo;s email address with the subject &ldquo;Delete my account&rdquo;.
        </li>
        <li>
          You can also remove {COMPANY.product} from your Facebook account under Settings, Business Integrations, which stops
          further data from being received.
        </li>
      </ul>

      <h2>What happens next</h2>
      <ul>
        <li>We confirm your identity, then confirm receipt within 7 days.</li>
        <li>We delete the data from our systems within 30 days of confirming the request.</li>
        <li>
          We may keep records we must retain by law, such as invoices. Routine backups expire on their normal cycle, as described
          in our <a className="underline" href="/privacy">Privacy Policy</a>.
        </li>
      </ul>

      <h2>Contact</h2>
      <p>
        {COMPANY.legalName}, {COMPANY.address}. Email {COMPANY.email}. Phone {COMPANY.phone}.
      </p>
    </LegalPage>
  )
}
