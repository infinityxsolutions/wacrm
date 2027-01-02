import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AiError, type AiConfig, type GenerateResult } from '@/lib/ai/types'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { createMediaPost, kindFor, type CreateMediaPostDeps } from './create-media-post'

const config = { provider: 'anthropic', model: 'vision-model', apiKey: 'k' } as unknown as AiConfig
const photo = (color: string) => sharp({ create: { width: 900, height: 700, channels: 3, background: color } }).jpeg().toBuffer()
const reply = '{"instagram_caption":"IG line","facebook_caption":"FB line","hashtags":["#gloss","#detailing"]}'
const gen = (text: string): GenerateResult => ({ text, handoff: false, knowledgeGap: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })
const input = { format: 'square' as const, fit: 'cover' as const, goal: 'showcase' as const, topic: 'Ceramic coating finish', details: '' }

function setup(generate = vi.fn().mockResolvedValue(gen(reply)), failUpload?: string, insertError?: string) {
  const { db, tables } = fakeDb()
  const files = new Map<string, Buffer>()
  const removed: string[] = []
  const storage = {
    from: () => ({
      upload: async (p: string, body: Buffer) => {
        if (failUpload && p.endsWith(failUpload)) return { error: { message: 'disk full' } }
        files.set(p, body)
        return { error: null }
      },
      remove: async (paths: string[]) => (paths.forEach((p) => (files.delete(p), removed.push(p))), { error: null }),
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }),
    }),
  }
  const real = db as unknown as { from: (t: string) => unknown }
  const patched = insertError
    ? { ...real, from: (t: string) => (t === 'social_posts' ? { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: insertError } }) }) }) } : real.from(t)) }
    : real
  const logUsage = vi.fn().mockResolvedValue(undefined)
  const deps: CreateMediaPostDeps = { db: { ...(patched as object), storage } as unknown as SupabaseClient, generate, newId: () => '22222222-2222-4222-8222-222222222222', logUsage }
  return { deps, tables, files, removed, generate, logUsage }
}

const args = async (count = 1, over: Record<string, unknown> = {}) => ({
  accountId: 'acct',
  userId: 'user',
  input,
  photos: await Promise.all(Array.from({ length: count }, (_, i) => photo(['#808080', '#404040', '#a0a0a0'][i % 3]!))),
  config,
  businessName: 'Gloss Garage',
  ...over,
})

describe('kindFor', () => {
  it('one photo is a photo post, two to ten a carousel', () => {
    expect(kindFor(1, 'story')).toBe('image')
    expect(kindFor(2, 'square')).toBe('carousel')
    expect(kindFor(10, 'portrait')).toBe('carousel')
  })
  it('refuses none, more than ten, and a story with several photos', () => {
    expect(() => kindFor(0, 'square')).toThrow()
    expect(() => kindFor(11, 'square')).toThrow()
    expect(() => kindFor(3, 'story')).toThrow()
  })
})

describe('createMediaPost', () => {
  it('makes a photo post: one sized photo, the AI words and a draft row', async () => {
    const s = setup()
    const row = await createMediaPost(s.deps, await args(1))
    const saved = s.tables.social_posts![0]!
    expect(saved).toMatchObject({
      account_id: 'acct',
      created_by: 'user',
      kind: 'image',
      format: 'square',
      service: 'Ceramic coating finish',
      caption: 'IG line',
      fb_caption: 'FB line',
      hashtags: '#gloss #detailing',
      media_paths: ['acct/22222222-2222-4222-8222-222222222222/media-1.jpg'],
      composite_path: 'acct/22222222-2222-4222-8222-222222222222/media-1.jpg',
      prompt_version: 'post_copy_v1',
      ai_model: 'vision-model',
    })
    expect(saved.before_path).toBeUndefined()
    expect(row.kind).toBe('image')
    const meta = await sharp([...s.files.values()][0]!).metadata()
    expect([meta.width, meta.height]).toEqual([1080, 1080])
    expect(s.logUsage).toHaveBeenCalledTimes(1)
  })

  it('makes a carousel: every photo stored in order, at most four sent to the AI', async () => {
    const s = setup()
    await createMediaPost(s.deps, await args(6))
    expect(s.tables.social_posts![0]).toMatchObject({ kind: 'carousel' })
    expect((s.tables.social_posts![0]!.media_paths as string[]).map((p) => p.split('/').pop())).toEqual(['media-1.jpg', 'media-2.jpg', 'media-3.jpg', 'media-4.jpg', 'media-5.jpg', 'media-6.jpg'])
    expect(s.files.size).toBe(6)
    expect(s.generate.mock.calls[0]![0].messages[0].images).toHaveLength(4)
  })

  it('uploads nothing when the AI says the photos cannot be used', async () => {
    const s = setup(vi.fn().mockResolvedValue(gen('{"not_suitable": true}')))
    await expect(createMediaPost(s.deps, await args(2))).rejects.toMatchObject({ code: 'not_suitable', status: 422 })
    expect(s.files.size).toBe(0)
    expect(s.tables.social_posts ?? []).toHaveLength(0)
  })

  it('maps an AI failure to ai_failed and a bad file to photo_invalid', async () => {
    const down = setup(vi.fn().mockRejectedValue(new AiError('provider down', { code: 'provider_error', status: 502 })))
    await expect(createMediaPost(down.deps, await args(1))).rejects.toMatchObject({ code: 'ai_failed' })
    const bad = setup()
    await expect(createMediaPost(bad.deps, { ...(await args(1)), photos: [Buffer.from('not an image')] })).rejects.toMatchObject({ code: 'photo_invalid', status: 422 })
  })

  it('cleans up the photos already stored when one upload fails', async () => {
    const s = setup(undefined, 'media-3.jpg')
    await expect(createMediaPost(s.deps, await args(3))).rejects.toMatchObject({ code: 'save_failed' })
    expect(s.files.size).toBe(0)
    expect(s.removed).toHaveLength(2)
  })

  it('says the database needs updating while migration 127 is missing', async () => {
    const s = setup(undefined, undefined, 'column "kind" of relation "social_posts" does not exist')
    await expect(createMediaPost(s.deps, await args(1))).rejects.toMatchObject({ code: 'update_needed', status: 503 })
    expect(s.files.size).toBe(0)
  })

  it('names the post when no topic was typed', async () => {
    const s = setup()
    await createMediaPost(s.deps, { ...(await args(2)), input: { ...input, topic: '' } })
    expect(s.tables.social_posts![0]!.service).toBe('Carousel post')
  })
})
