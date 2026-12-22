import {
  buildCarDetailingSetup,
  CAR_DETAILING_PACK,
  parseCarDetailingAnswers,
} from './car-detailing'
import { buildNicheSetup, parseNicheAnswers, type NichePack } from './niche-pack'
import { dentalClinicPack } from './packs/dental-clinic'
import { retailPack } from './packs/retail'
import type { AutopilotSetup, ValidationResult } from './types'

// ============================================================
// Every industry Autopilot can set up. The API route and the page both go
// through here, so adding a niche means adding one pack and one line below.
// ============================================================

/** The niche packs built on the shared engine (car detailing keeps its own form). */
export const NICHE_PACKS: NichePack[] = [retailPack, dentalClinicPack]

export const DEFAULT_PACK = CAR_DETAILING_PACK

export const PACK_IDS: string[] = [CAR_DETAILING_PACK, ...NICHE_PACKS.map((p) => p.id)]

export function getNichePack(id: string): NichePack | null {
  return NICHE_PACKS.find((p) => p.id === id) ?? null
}

export type ParsedPack = ValidationResult<{ answers: unknown; setup: AutopilotSetup }>

/** Validate raw answers for a pack and build the setup. Unknown packs are rejected. */
export function buildPackSetup(pack: string, raw: unknown): ParsedPack {
  if (pack === CAR_DETAILING_PACK) {
    const r = parseCarDetailingAnswers(raw)
    return r.ok ? { ok: true, value: { answers: r.value, setup: buildCarDetailingSetup(r.value) } } : r
  }
  const np = getNichePack(pack)
  if (!np) return { ok: false, errors: ['Unknown industry'] }
  const r = parseNicheAnswers(np, raw)
  return r.ok ? { ok: true, value: { answers: r.value, setup: buildNicheSetup(np, r.value) } } : r
}
