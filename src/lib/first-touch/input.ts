export type FirstTouchInput = { ok: true; value: { enabled: boolean; templateName: string; language: string } } | { ok: false }

/** Validates the first-message settings form. Limits mirror the database CHECK constraints. */
export function parseFirstTouchInput(input: unknown): FirstTouchInput {
  if (typeof input !== 'object' || input === null) return { ok: false }
  const o = input as Record<string, unknown>
  if (typeof o.enabled !== 'boolean') return { ok: false }
  const templateName = typeof o.templateName === 'string' ? o.templateName.trim() : ''
  const language = typeof o.language === 'string' ? o.language.trim() : ''
  // Meta template names are lowercase letters, digits and underscores.
  if (!/^[a-z0-9_]{1,60}$/.test(templateName)) return { ok: false }
  if (language.length < 2 || language.length > 10 || !/^[A-Za-z]{2,3}([_-][A-Za-z]{2,4})?$/.test(language)) return { ok: false }
  return { ok: true, value: { enabled: o.enabled, templateName, language } }
}
