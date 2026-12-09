import { templateName, type NichePack } from '../niche-pack'

export const RETAIL_PACK = 'retail'

/** Autopilot pack for retail stores: fashion, electronics, gifts, grocery, lifestyle and similar. */
export const retailPack: NichePack = {
  id: RETAIL_PACK,
  label: 'Retail store',
  offeringsLabel: 'Products or categories',
  offeringNameHint: 'Cotton kurtis',
  offeringPriceHint: 'from ₹499',
  offeringNoteHint: 'Sizes S–XXL, 12 colours',
  extraFields: [
    { key: 'storeType', label: 'What kind of store is it?', placeholder: 'fashion boutique', doc: 'location' },
    { key: 'delivery', label: 'Delivery areas and charges', placeholder: 'Across Hyderabad, free above ₹999', long: true, doc: 'policies' },
    { key: 'returns', label: 'Returns and exchange policy', placeholder: '7-day exchange with bill', long: true, doc: 'policies' },
    { key: 'catalogueLink', label: 'Catalogue or website link', placeholder: 'https://...', doc: 'location' },
  ],
  noun: (a) => {
    const kind = a.extras.storeType?.toLowerCase()
    if (!kind) return 'a retail store'
    return /^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`
  },
  goal: 'turn every enquiry into an order.',
  steps: [
    'Greet the customer and find out what they are looking for.',
    'Share the matching products and prices from the knowledge base. Share the catalogue link when there is one.',
    'Ask for size, colour or variant, quantity and their delivery city.',
    'When they are ready to buy, collect: name, product, size or variant, quantity and delivery address, then hand over to the team to confirm availability and payment.',
  ],
  rules: [
    'Never confirm stock, availability or a delivery date; the team confirms these.',
    'Share only the prices written in the knowledge base. Never offer a discount or a price match.',
  ],
  handover: [
    'the customer wants a discount, bulk or wholesale rate',
    'the customer asks about an existing order, a return, exchange or refund',
    'there is a complaint or a payment problem',
    'the customer asks for a specific confirmed delivery date',
    'the customer asks to speak to a person',
  ],
  offeringsDocTitle: 'Products and prices',
  policiesDocTitle: 'Delivery, returns and payment',
  pipeline: {
    name: 'Retail orders',
    stages: [
      { name: 'New enquiry', color: '#3b82f6' },
      { name: 'Product shared', color: '#8b5cf6' },
      { name: 'Order placed', color: '#f59e0b' },
      { name: 'Payment received', color: '#06b6d4' },
      { name: 'Delivered', color: '#22c55e' },
      { name: 'Lost', color: '#ef4444' },
    ],
  },
  baseTags: [
    { name: 'Hot lead', color: '#ef4444' },
    { name: 'Repeat customer', color: '#22c55e' },
    { name: 'Wholesale enquiry', color: '#f59e0b' },
    { name: 'Return or exchange', color: '#64748b' },
  ],
  faq: (a) => [
    'Q: How do I place an order? A: Share the product, size or variant, quantity and your delivery address here. The team confirms availability and payment, then books the order.',
    'Q: Is this item in stock? A: The team confirms availability once you share the product and size.',
    a.extras.delivery ? `Q: Do you deliver? A: ${a.extras.delivery}.` : 'Q: Do you deliver? A: The team confirms delivery for your location.',
    a.extras.returns ? `Q: Can I return or exchange? A: ${a.extras.returns}.` : 'Q: Can I return or exchange? A: The team confirms the policy for your order.',
    a.paymentMethods.length ? `Q: How can I pay? A: We accept ${a.paymentMethods.join(', ')}.` : '',
  ].filter(Boolean),
  welcome: (a) =>
    `Hi! 👋 Welcome to ${a.businessName}, ${a.city}. What are you looking for today? I can share our range and prices.`,
  cta: {
    title: 'Place an order',
    text: (a) =>
      `Happy to help you order from ${a.businessName}! Please share the product, size or variant, quantity and your delivery address. The team will confirm availability and payment.`,
  },
  templates: (a) => {
    const first = a.offerings[0]?.name ?? 'your item'
    const templates = [
      {
        name: templateName('order_confirmation'),
        category: 'Utility' as const,
        language: 'en',
        body_text: `Hi {{1}}, thank you for your order at ${a.businessName}! We have received your order for {{2}} and will confirm the details shortly. Order reference: {{3}}.`,
        sample_values: { body: ['Priya', first, 'ORD1042'] },
      },
      {
        name: templateName('order_shipped'),
        category: 'Utility' as const,
        language: 'en',
        body_text: `Hi {{1}}, your order {{2}} from ${a.businessName} has been shipped and should reach you by {{3}}. Reply here if you need any help.`,
        sample_values: { body: ['Priya', 'ORD1042', '12 Dec'] },
      },
      {
        name: templateName('enquiry_follow_up'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, thanks for asking about {{2}} at ${a.businessName}. Would you like us to reserve it for you? Reply here and we'll help you place the order.`,
        sample_values: { body: ['Priya', first] },
      },
      {
        name: templateName('new_arrivals'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, new arrivals are in at ${a.businessName}! Reply here and we'll share what's new.${a.extras.catalogueLink ? ` You can also browse: ${a.extras.catalogueLink}` : ''}`,
        sample_values: { body: ['Priya'] },
      },
    ]
    if (a.googleReviewLink) {
      templates.push({
        name: templateName('review_request'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, thank you for shopping at ${a.businessName}! If you're happy with your {{2}}, a quick Google review would mean a lot to us: ${a.googleReviewLink}`,
        sample_values: { body: ['Priya', first] },
      })
    }
    if (a.currentOffer) {
      templates.push({
        name: templateName('current_offer'),
        category: 'Marketing' as const,
        language: 'en',
        body_text: `Hi {{1}}, special offer at ${a.businessName}: ${a.currentOffer}. Reply here and we'll help you.`,
        sample_values: { body: ['Priya'] },
      })
    }
    return templates
  },
}
