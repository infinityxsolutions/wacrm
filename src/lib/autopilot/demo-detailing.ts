import type { CarDetailingAnswers } from './car-detailing.js'

// ============================================================
// A fictional sample studio for the demo / master account.
//
// Everything here is made up on purpose (name, address, phone, links) so a
// demo can never be mistaken for a real business. Prices are typical
// Indian-market ranges in INR for illustration; a detailer who tries the demo
// replaces them with their own before going live.
// ============================================================

export const DEMO_DETAILING_ANSWERS: CarDetailingAnswers = {
  businessName: 'Apex Auto Detailing Studio',
  city: 'Hyderabad',
  address: 'Plot 21, Road No. 36, Jubilee Hills (sample address)',
  mapsLink: 'https://maps.google.com/?q=Jubilee+Hills+Hyderabad',
  contactPhone: '+91 90000 00000',
  openingHours: 'Mon–Sat 9:00 am – 8:00 pm, Sunday 10:00 am – 4:00 pm',
  languages: ['English', 'Hindi', 'Telugu'],
  services: [
    { id: 'foam_wash', prices: { hatchback: 599, sedan: 799, suv: 999 }, duration: '1 hour' },
    {
      id: 'interior_cleaning',
      prices: { hatchback: 2499, sedan: 2999, suv: 3499 },
      duration: '3–4 hours',
    },
    {
      id: 'exterior_polish',
      prices: { hatchback: 3999, sedan: 4999, suv: 5999 },
      duration: '5–6 hours',
    },
    {
      id: 'ceramic_coating',
      prices: { hatchback: 14999, sedan: 17999, suv: 21999 },
      duration: '2 days',
      warranty: '3 years',
    },
    {
      id: 'graphene_coating',
      prices: { hatchback: 22999, sedan: 26999, suv: 31999 },
      duration: '2 days',
      warranty: '5 years',
    },
    {
      id: 'ppf',
      prices: { hatchback: 59999, sedan: 74999, suv: 89999 },
      duration: '4–5 days',
      warranty: '5 years',
    },
    { id: 'headlight_restoration', prices: { hatchback: 1499, sedan: 1499, suv: 1799 }, duration: '1–2 hours' },
    { id: 'engine_bay', prices: { hatchback: 899, sedan: 999, suv: 1199 }, duration: '1 hour' },
    { id: 'ac_sanitisation', prices: { hatchback: 799, sedan: 899, suv: 999 }, duration: '45 minutes' },
  ],
  pickupDrop: 'paid',
  pickupDropNote: 'Pickup and drop within 10 km of the studio, ₹300 each way.',
  doorstep: false,
  paymentMethods: ['UPI', 'Cash', 'Card'],
  bookingAdvance: '₹1,000 advance to confirm a slot, adjusted in the final bill.',
  cancellationPolicy:
    'Free reschedule up to 24 hours before the slot. The advance is not refundable for late cancellations.',
  currentOffer: '10% off ceramic coating this month',
  highlights: '8 years of experience, covered air-conditioned workshop, certified coating products',
  googleReviewLink: 'https://g.page/r/apex-demo/review',
  instagram: 'apexdetailing.demo',
  tone: 'friendly',
}
