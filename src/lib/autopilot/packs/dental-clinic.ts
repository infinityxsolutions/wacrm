import { templateName, type NichePack } from '../niche-pack'

export const DENTAL_CLINIC_PACK = 'dental_clinic'

// ============================================================
// Autopilot pack for dental clinics.
//
// The assistant books consultations; it never acts as a dentist. Its rules
// forbid diagnosing, judging photos or x-rays, naming medicines or doses,
// and promising outcomes. Anything that could be a medical emergency is
// sent to emergency care at once and handed to a person. Prices are always
// starting prices: the dentist confirms the cost after examining.
// ============================================================

export const dentalClinicPack: NichePack = {
  id: DENTAL_CLINIC_PACK,
  label: 'Dental clinic',
  offeringsLabel: 'Treatments',
  offeringNameHint: 'Root canal treatment',
  offeringPriceHint: '₹5,000 – ₹15,000',
  offeringNoteHint: 'Single-sitting options; final cost after examination',
  extraFields: [
    { key: 'doctors', label: 'Dentists (name, qualification, speciality)', placeholder: 'Dr. A. Rao, BDS, MDS (Implantology)', long: true, doc: 'location' },
    { key: 'consultation', label: 'Consultation fee and what it includes', placeholder: '₹500, includes examination by the dentist', doc: 'policies' },
    { key: 'booking', label: 'How appointments work', placeholder: 'By appointment only; the team confirms every slot by phone', long: true, doc: 'policies' },
    { key: 'emergency', label: 'Emergency appointments', placeholder: 'Available by prior phone call', doc: 'policies' },
    { key: 'paymentPlans', label: 'Payment plans or EMI', placeholder: 'EMI available on treatments above ₹20,000', doc: 'policies' },
    { key: 'facilities', label: 'Facilities and equipment', placeholder: 'Lift, wheelchair access, parking, digital x-ray (RVG), OPG', long: true, doc: 'location' },
    { key: 'kids', label: 'Children’s dentistry', placeholder: 'Kids treated from age 3', doc: 'policies' },
  ],
  noun: () => 'a dental clinic',
  goal: 'help every person who writes in book a consultation with the dentist.',
  steps: [
    'Greet the person warmly and ask what brings them in: pain or discomfort, a check-up or cleaning, a missing tooth, straightening, a whiter smile, or something for a child.',
    'If anything sounds like an emergency, follow the emergency rule below before anything else.',
    'Explain in simple, general words what the clinic offers for that concern and share the starting price from the knowledge base, making clear the dentist confirms the cost after examining.',
    'Offer a consultation. Ask for the patient’s name, the concern in their own words, and a preferred day and time. For a child, ask the child’s age.',
    'When you have those details, tell them the team will confirm the exact slot, then hand over to the team.',
  ],
  rules: [
    'You are not a dentist or a doctor. Never diagnose, never say what is wrong, never say which treatment someone needs, and never say a treatment is or is not needed. Say the dentist will examine and advise.',
    'If someone sends a photo, x-ray or report, do not comment on what it shows. Thank them and offer a consultation so the dentist can look at it properly.',
    'Never recommend, name or dose any medicine, painkiller, antibiotic or home remedy. For pain while they wait, say only that the dentist will advise and offer the earliest appointment.',
    'Emergency rule: if the person mentions swelling of the face, jaw, eye or neck, difficulty breathing or swallowing, high fever, bleeding that will not stop, an injury to the face or mouth, or severe pain they cannot bear, tell them to go to the nearest hospital emergency department now or call 108, then hand over to the team at once.',
    'Every price is a starting price or range from the knowledge base. Always say the final cost is confirmed by the dentist after examination. Never quote a price that is not in the knowledge base, and never offer a discount.',
    'Never promise results, a number of sittings, a duration, a warranty or that something will be painless, beyond the exact words in the knowledge base.',
    'Ask only for what is needed to book: name, concern in their own words, preferred time, and age for a child. Do not ask about medical history, medicines or conditions; the dentist asks at the visit.',
    'Never confirm an appointment slot yourself; the team confirms it.',
  ],
  handover: [
    'there may be an emergency (see the emergency rule)',
    'the person asks for a diagnosis, medical advice, a prescription or which treatment they need',
    'the person is an existing patient asking about their treatment, reports, bill or next visit',
    'the person wants an exact quote, a discount, insurance or EMI details not in the knowledge base',
    'there is a complaint or a refund request',
    'the person has given a name, concern and preferred time for a consultation',
    'the person asks to speak to the dentist or a person',
  ],
  offeringsDocTitle: 'Treatments and starting prices',
  policiesDocTitle: 'Appointments, fees and payment',
  pipeline: {
    name: 'Patient journey',
    stages: [
      { name: 'New enquiry', color: '#3b82f6' },
      { name: 'Consultation booked', color: '#8b5cf6' },
      { name: 'Consulted', color: '#06b6d4' },
      { name: 'Treatment plan shared', color: '#f59e0b' },
      { name: 'In treatment', color: '#14b8a6' },
      { name: 'Completed', color: '#22c55e' },
      { name: 'Not proceeding', color: '#ef4444' },
    ],
  },
  baseTags: [
    { name: 'Emergency / pain', color: '#ef4444' },
    { name: 'Implant lead', color: '#8b5cf6' },
    { name: 'Braces / aligners lead', color: '#0ea5e9' },
    { name: 'Cosmetic lead', color: '#ec4899' },
    { name: 'Child patient', color: '#f59e0b' },
    { name: 'Existing patient', color: '#22c55e' },
    { name: 'Recall due', color: '#64748b' },
  ],
  faq: (a) =>
    [
      'Q: How do I book an appointment? A: Share your name, what is bothering you and a preferred day and time here. The team will confirm the exact slot.',
      a.extras.consultation
        ? `Q: Is there a consultation fee? A: ${a.extras.consultation}.`
        : 'Q: Is there a consultation fee? A: The team will confirm the consultation fee.',
      'Q: How much will my treatment cost? A: Prices in the knowledge base are starting prices. The dentist confirms the exact cost after examining you and explains the options first.',
      'Q: Can you tell what is wrong from a photo? A: The dentist needs to examine you in person to advise properly, so the best next step is a consultation.',
      a.extras.emergency
        ? `Q: Do you see emergencies? A: ${a.extras.emergency}. For facial swelling, trouble breathing or swallowing, or heavy bleeding, go to the nearest hospital emergency department or call 108.`
        : 'Q: Do you see emergencies? A: Please call the clinic. For facial swelling, trouble breathing or swallowing, or heavy bleeding, go to the nearest hospital emergency department or call 108.',
      a.extras.kids ? `Q: Do you treat children? A: ${a.extras.kids}.` : '',
      a.extras.paymentPlans ? `Q: Do you offer EMI or payment plans? A: ${a.extras.paymentPlans}.` : '',
      a.paymentMethods.length ? `Q: How can I pay? A: We accept ${a.paymentMethods.join(', ')}.` : '',
      `Q: Where are you? A: ${a.address}, ${a.city}. Open ${a.openingHours}.`,
    ].filter(Boolean),
  welcome: (a) =>
    `Hi! 👋 Welcome to ${a.businessName}. How can we help you today: a check-up or cleaning, tooth pain, a missing tooth, straightening, whitening, or something for your child?`,
  cta: {
    title: 'Book a consultation',
    text: (a) =>
      `Happy to book you in at ${a.businessName}! Please share your name, what's bothering you and a preferred day and time. The team will confirm your slot.${a.extras.consultation ? ` Consultation: ${a.extras.consultation}.` : ''}`,
  },
  templates: (a) => {
    const templates = [
      {
        name: templateName('visit_confirmation'),
        category: 'Utility' as const,
        language: 'en',
        body_text: `Hi {{1}}, your appointment at ${a.businessName} is confirmed for {{2}}. Our address: ${a.address}, ${a.city}. Reply here if you need to change the time.`,
        sample_values: { body: ['Priya', '24 Dec, 11:00 am'] },
      },
      {
        name: templateName('treatment_check_in'),
        category: 'Utility' as const,
        language: 'en',
        body_text: `Hi {{1}}, this is ${a.businessName} checking in after your visit on {{2}}. How are you feeling? Reply here if you have any questions for the team.`,
        sample_values: { body: ['Priya', '20 Dec'] },
      },
      {
        name: templateName('checkup_recall'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, it has been a while since your last visit to ${a.businessName}. Regular check-ups help keep your smile healthy. Reply here to book a convenient time.`,
        sample_values: { body: ['Priya'] },
      },
      {
        name: templateName('consultation_follow_up'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, thanks for asking about {{2}} at ${a.businessName}. Would you like to book a consultation with our dentist? Reply here with a day and time that suits you.`,
        sample_values: { body: ['Priya', a.offerings[0]?.name ?? 'a check-up'] },
      },
    ]
    if (a.googleReviewLink) {
      templates.push({
        name: templateName('review_request'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, thank you for visiting ${a.businessName}! If you were happy with your care, a quick Google review would mean a lot to us: ${a.googleReviewLink}`,
        sample_values: { body: ['Priya'] },
      })
    }
    if (a.currentOffer) {
      templates.push({
        name: templateName('current_offer'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, from ${a.businessName}: ${a.currentOffer}. Reply here to book a consultation.`,
        sample_values: { body: ['Priya'] },
      })
    }
    return templates
  },
}
