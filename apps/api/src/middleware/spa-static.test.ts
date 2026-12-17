import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Temporal } from '@js-temporal/polyfill'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createApp } from '../app'

let spaRoot = ''

beforeAll(async () => {
  spaRoot = await mkdtemp(join(tmpdir(), 'tango-spa-static-'))
  await mkdir(join(spaRoot, 'assets'))
  await writeFile(
    join(spaRoot, 'index.html'),
    '<!doctype html><title>Tango SPA</title>',
  )
  await writeFile(join(spaRoot, 'assets', 'app.js'), 'window.tango = true')
})

afterAll(async () => {
  if (spaRoot.startsWith(tmpdir())) {
    await rm(spaRoot, { recursive: true, force: true })
  }
})

function createHarness() {
  return createApp({
    clock: {
      now: () => Temporal.Instant.from('2026-08-21T08:00:00Z'),
    },
    guestService: {
      async start() {
        throw new Error('このテストでは使用しません。')
      },
      async resolve() {
        throw new Error('このテストでは使用しません。')
      },
      async revoke() {
        // このテストでは使用しない。
      },
    },
    actorResolver: {
      async resolveFormal() {
        return null
      },
    },
    identityCompletionService: {
      async complete() {
        throw new Error('このテストでは使用しません。')
      },
    },
    authHandler: async () => new Response(null, { status: 204 }),
    cookieSecure: true,
    appOrigin: 'https://tango.warasugi.com',
    spaRoot,
  })
}

describe('SPA static delivery', () => {
  test('APIの未知パスはHTMLへフォールバックしない', async () => {
    const response = await createHarness().request('/api/unknown')

    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toContain('application/json')
  })

  test('未知の画面パスはindex.htmlを返す', async () => {
    const response = await createHarness().request(
      '/decks/019fd000-0000-7000-8000-000000000000',
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('Tango SPA')
  })

  test('ビルド済み静的ファイルをそのまま返す', async () => {
    const response = await createHarness().request('/assets/app.js')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('javascript')
    expect(await response.text()).toBe('window.tango = true')
  })

  test('名前にハッシュを含むassetsは長く持たせる', async () => {
    const response = await createHarness().request('/assets/app.js')

    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    )
  })

  test('index.htmlは毎回確かめさせる', async () => {
    for (const path of ['/', '/decks/019fd000-0000-7000-8000-000000000000']) {
      const response = await createHarness().request(path)

      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-cache')
    }
  })

  test('存在しないassetsはindex.htmlへ落とさず404にする', async () => {
    const response = await createHarness().request(
      '/assets/old-chunk-abc123.js',
    )

    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).not.toContain('text/html')
    // 404をCDNに覚えさせない。ロールバックで同じ名前が戻ったときに読めなくなるため。
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  test('拡張子付きの存在しないファイルも404にする', async () => {
    const response = await createHarness().request('/favicon.ico')

    expect(response.status).toBe(404)
  })

  test('404にもセキュリティヘッダを付ける', async () => {
    const response = await createHarness().request('/assets/missing.js')

    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })
})
