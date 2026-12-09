import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AiError, type AiConfig, type GenerateResult } from '@/lib/ai/types'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { createPost, logoPath, type CreatePostDeps } from './create-post'
import { SocialError } from './errors'

const fontFile = path.join(process.cwd(), 'public', 'fonts', 'Geist-Regular.ttf')
const config = { provider: 'anthropic', model: 'vision-model', apiKey: 'k' } as unknown as AiConfig
const photo = (color: string) => sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).jpeg().toBuffer()
const gen = (text: string): GenerateResult => ({ text, handoff: false, knowledgeGap: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })

function setup(generate = vi.fn().mockResolvedValue(gen('Fresh gloss. DM to book. #ceramic')), failUpload?: string, savedLogo?: Buffer) {
  const { db, tables } = fakeDb()
  const files = new Map<string, Buffer>()
  if (savedLogo) files.set(logoPath('acct'), savedLogo)
  const removed: string[] = []
  const storage = {
    from: () => ({
      upload: async (p: string, body: Buffer) => {
        if (failUpload && p.endsWith(failUpload)) return { error: { message: 'disk full' } }
        files.set(p, body)
        return { error: null }
      },
      remove: async (paths: string[]) => (paths.forEach((p) => (files.delete(p), removed.push(p))), { error: null }),
      download: async (p: string) => {
        const f = files.get(p)
        return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: 'missing' } }
      },
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }),
    }),
  }
  const logUsage = vi.fn().mockResolvedValue(undefined)
  const deps: CreatePostDeps = {
    db: { ...(db as object), storage } as unknown as SupabaseClient,
    generate,
    fontFile,
    newId: () => '11111111-1111-4111-8111-111111111111',
    logUsage,
  }
  return { deps, tables, files, removed, generate, logUsage }
}

const base = async () => ({
  accountId: 'acct',
  userId: 'user',
  input: { service: 'Ceramic coating', vehicle: 'Creta', details: '2 layers', overlayLabels: true, overlayLogo: false },
  before: await photo('#808080'),
  after: await photo('#404040'),
  logo: null as Buffer | null,
  config,
  businessName: 'Gloss Garage',
})

describe('createPost', () => {
  it('stores three photos and a draft row with the AI caption', async () => {
    const s = setup()
    const row = await createPost(s.deps, await base())
    expect(row.caption).toBe('Fresh gloss. DM to book. #ceramic')
    expect(s.tables.social_posts).toHaveLength(1)
    const saved = s.tables.social_posts![0]!
    expect(saved).toMatchObject({
      account_id: 'acct',
      created_by: 'user',
      service: 'Ceramic coating',
      caption: 'Fresh gloss. DM to book. #ceramic',
      ai_model: 'vision-model',
      prompt_version: 'photo_caption_v1',
      composite_path: 'acct/11111111-1111-4111-8111-111111111111/composite.jpg',
    })
    expect([...s.files.keys()].sort()).toEqual([
      'acct/11111111-1111-4111-8111-111111111111/after.jpg',
      'acct/11111111-1111-4111-8111-111111111111/before.jpg',
      'acct/11111111-1111-4111-8111-111111111111/composite.jpg',
    ])
    expect(s.logUsage).toHaveBeenCalledOnce()
  })

  it('shows the model both photos, not the composite', async () => {
    const s = setup()
    await createPost(s.deps, await base())
    const sent = s.generate.mock.calls[0]![0].messages[0]
    expect(sent.images).toHaveLength(2)
    expect(sent.content).toContain('Studio\'s notes')
  })

  it('uploads nothing when the photos do not look like a before and after', async () => {
    const s = setup(vi.fn().mockResolvedValue(gen('NOT_SUITABLE')))
    await expect(createPost(s.deps, await base())).rejects.toMatchObject({ code: 'not_suitable', status: 422 })
    expect(s.files.size).toBe(0)
    expect(s.tables.social_posts ?? []).toHaveLength(0)
  })

  it('maps provider failures and bad photos to stable codes', async () => {
    const down = setup(vi.fn().mockRejectedValue(new AiError('boom', { code: 'timeout' })))
    await expect(createPost(down.deps, await base())).rejects.toMatchObject({ code: 'ai_failed' })
    const bad = setup()
    await expect(createPost(bad.deps, { ...(await base()), before: Buffer.from('not an image') })).rejects.toMatchObject({ code: 'photo_invalid' })
    expect(bad.generate).not.toHaveBeenCalled()
  })

  it('cleans up uploads when storage fails part way', async () => {
    const s = setup(undefined, 'composite.jpg')
    await expect(createPost(s.deps, await base())).rejects.toMatchObject({ code: 'save_failed' })
    expect(s.files.size).toBe(0)
    expect(s.removed).toHaveLength(2)
    expect(s.tables.social_posts ?? []).toHaveLength(0)
  })

  it('asks for a logo when the overlay is on and none is saved or uploaded', async () => {
    const s = setup()
    const args = await base()
    await expect(createPost(s.deps, { ...args, input: { ...args.input, overlayLogo: true } })).rejects.toMatchObject({ code: 'logo_missing' })
  })

  it('saves an uploaded logo for later posts, and reuses a saved one', async () => {
    const logo = await sharp({ create: { width: 300, height: 90, channels: 3, background: '#ffffff' } }).png().toBuffer()
    const first = setup()
    const args = await base()
    await createPost(first.deps, { ...args, logo, input: { ...args.input, overlayLogo: true } })
    expect(first.files.has(logoPath('acct'))).toBe(true)

    const second = setup(undefined, undefined, logo)
    await createPost(second.deps, { ...args, input: { ...args.input, overlayLogo: true } })
    expect(second.tables.social_posts).toHaveLength(1)
  })

  it('is a SocialError the routes can turn into a response', async () => {
    const s = setup(vi.fn().mockResolvedValue(gen('NOT_SUITABLE')))
    await expect(createPost(s.deps, await base())).rejects.toBeInstanceOf(SocialError)
  })
})
