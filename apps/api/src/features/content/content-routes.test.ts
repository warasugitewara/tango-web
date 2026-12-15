import { Temporal } from '@js-temporal/polyfill'
import type { ContentRepository } from '@tango/db'
import { AppError } from '@tango/shared'
import { v7 as uuidv7 } from 'uuid'
import { describe, expect, test } from 'vitest'
import { createApp } from '../../app'
import { mutationHeaders } from '../../test/request-headers'
import type { ActorResolver } from '../auth/actor-resolver'
import { GUEST_COOKIE_NAME, type GuestService } from '../auth/guest-service'

const NOW = Temporal.Instant.from('2026-08-21T03:00:00Z')
const RAW_TOKEN = 'content-route-token'

function createRepository(): ContentRepository {
  return {
    async ensureDemoDeck() {
      // 各テストで必要な場合だけ上書きする。
    },
    async listTrashedDecks() {
      return []
    },
    async listTrashedCards() {
      return []
    },
    async restoreDeck() {
      return false
    },
    async restoreCard() {
      return false
    },
    async purgeTrashed() {
      return { deletedDecks: 0, deletedCards: 0 }
    },
    async listDecks() {
      return []
    },
    async createDeck(_principalId, input) {
      return {
        id: uuidv7(),
        name: input.name,
        description: input.description ?? null,
        newCardLimit: input.newCardLimit ?? 20,
        cardCount: 0,
      }
    },
    async updateDeck() {
      return null
    },
    async trashDeck() {
      return false
    },
    async listCards() {
      return []
    },
    async countCards() {
      return 0
    },
    async createCard(_principalId, deckId, input, now) {
      return {
        id: uuidv7(),
        deckId,
        front: input.front,
        back: input.back,
        contentHash: 'a'.repeat(64),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      }
    },
    async updateCard() {
      return null
    },
    async trashCard() {
      return false
    },
    async moveCard() {
      return null
    },
    async setCardStatus() {
      return null
    },
    async createCards() {
      return 0
    },
  }
}

function createHarness(repository: ContentRepository = createRepository()) {
  const guestService: GuestService = {
    async start() {
      throw new Error('このテストでは使用しない。')
    },
    async resolve(rawToken) {
      if (rawToken !== RAW_TOKEN) {
        throw new AppError('UNAUTHENTICATED')
      }
      return {
        actor: {
          kind: 'guest',
          principalId: 'principal-content',
          guestSessionId: 'guest-session-content',
        },
        expiresAt: NOW.add({ hours: 24 }),
        refreshed: false,
      }
    },
    async revoke() {
      // 何もしない。
    },
  }
  const actorResolver: ActorResolver = {
    async resolveFormal() {
      return null
    },
  }

  return createApp({
    clock: { now: () => NOW },
    guestService,
    actorResolver,
    identityCompletionService: {
      async complete() {
        throw new Error('このテストでは使用しない。')
      },
    },
    authHandler: async () => new Response(null, { status: 204 }),
    cookieSecure: true,
    appOrigin: 'https://tango.warasugi.com',
    contentRepository: repository,
  })
}

function guestHeaders(): Record<string, string> {
  // 状態を変える要求にはOriginと二重送信トークンが要る。
  return mutationHeaders([`${GUEST_COOKIE_NAME}=${RAW_TOKEN}`])
}

describe('content routes', () => {
  test('actorが無ければ401を返す', async () => {
    const response = await createHarness().request('/api/decks')

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    })
  })

  test('一覧取得前にデモデッキを用意する', async () => {
    let seeded = false
    const repository: ContentRepository = {
      ...createRepository(),
      async ensureDemoDeck(principalId, now) {
        expect(principalId).toBe('principal-content')
        expect(now.toISOString()).toBe('2026-08-21T03:00:00.000Z')
        seeded = true
      },
      async listDecks() {
        return seeded
          ? [
              {
                id: uuidv7(),
                name: 'デモ',
                description: 'ローマ字とひらがなの練習用です。',
                newCardLimit: 20,
                cardCount: 46,
              },
            ]
          : []
      },
    }

    const response = await createHarness(repository).request('/api/decks', {
      headers: guestHeaders(),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      decks: [{ name: 'デモ', cardCount: 46 }],
    })
  })

  test('他人または存在しないデッキの更新は404を返す', async () => {
    const response = await createHarness().request(`/api/decks/${uuidv7()}`, {
      method: 'PATCH',
      headers: {
        ...guestHeaders(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '乗っ取り' }),
    })

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({
      error: { code: 'NOT_FOUND' },
    })
  })

  test('カード一覧は総数とページ範囲を返す', async () => {
    const deckId = uuidv7()
    const listed: Array<{ limit: number; offset: number }> = []
    const repository = createRepository()
    const harness = createHarness({
      ...repository,
      async listCards(_principalId, requestedDeckId, limit, offset) {
        listed.push({ limit, offset })
        return [
          {
            id: uuidv7(),
            deckId: requestedDeckId,
            front: '表',
            back: '裏',
            contentHash: 'a'.repeat(64),
            status: 'active',
            createdAt: new Date('2026-08-21T03:00:00Z'),
            updatedAt: new Date('2026-08-21T03:00:00Z'),
          },
        ]
      },
      async countCards() {
        return 120
      },
    })

    const response = await harness.request(
      `/api/decks/${deckId}/cards?limit=50&offset=50`,
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ total: 120 })
    expect(listed).toEqual([{ limit: 50, offset: 50 }])
  })

  test('検索語を前後の空白を除いて一覧と総数の両方へ渡す', async () => {
    const filters: unknown[] = []
    const harness = createHarness({
      ...createRepository(),
      async listCards(_principalId, _deckId, _limit, _offset, filter) {
        filters.push(filter)
        return []
      },
      async countCards(_principalId, _deckId, filter) {
        filters.push(filter)
        return 0
      },
    })

    const response = await harness.request(
      `/api/decks/${uuidv7()}/cards?q=${encodeURIComponent('  apple ')}`,
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(200)
    expect(filters).toEqual([{ query: 'apple' }, { query: 'apple' }])
  })

  test('長すぎる検索語は400を返す', async () => {
    const response = await createHarness().request(
      `/api/decks/${uuidv7()}/cards?q=${'あ'.repeat(101)}`,
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(400)
  })

  test('カードを別のデッキへ移す', async () => {
    const cardId = uuidv7()
    const targetDeckId = uuidv7()
    const calls: Array<{ cardId: string; deckId: string }> = []
    const harness = createHarness({
      ...createRepository(),
      async moveCard(_principalId, requestedCardId, deckId, now) {
        calls.push({ cardId: requestedCardId, deckId })
        return {
          id: requestedCardId,
          deckId,
          front: '表',
          back: '裏',
          contentHash: 'a'.repeat(64),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        }
      },
    })

    const response = await harness.request(`/api/cards/${cardId}/deck`, {
      method: 'PATCH',
      headers: { ...guestHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ deckId: targetDeckId }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      card: { id: cardId, deckId: targetDeckId },
    })
    expect(calls).toEqual([{ cardId, deckId: targetDeckId }])
  })

  test('移せないカードやデッキは404を返す', async () => {
    const response = await createHarness().request(
      `/api/cards/${uuidv7()}/deck`,
      {
        method: 'PATCH',
        headers: { ...guestHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ deckId: uuidv7() }),
      },
    )

    expect(response.status).toBe(404)
  })

  test('カードを一時停止して状態を返す', async () => {
    const cardId = uuidv7()
    const harness = createHarness({
      ...createRepository(),
      async setCardStatus(_principalId, requestedCardId, status, now) {
        return {
          id: requestedCardId,
          deckId: uuidv7(),
          front: '表',
          back: '裏',
          contentHash: 'a'.repeat(64),
          status,
          createdAt: now,
          updatedAt: now,
        }
      },
    })

    const response = await harness.request(`/api/cards/${cardId}/status`, {
      method: 'PATCH',
      headers: { ...guestHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'suspended' }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      card: { id: cardId, status: 'suspended' },
    })
  })

  test('知らない状態は400を返す', async () => {
    const response = await createHarness().request(
      `/api/cards/${uuidv7()}/status`,
      {
        method: 'PATCH',
        headers: { ...guestHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'deleted' }),
      },
    )

    expect(response.status).toBe(400)
  })

  test('20000文字を超える本文は400を返す', async () => {
    const response = await createHarness().request(
      `/api/decks/${uuidv7()}/cards`,
      {
        method: 'POST',
        headers: {
          ...guestHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ front: 'あ'.repeat(20_001), back: '裏' }),
      },
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED' },
    })
  })

  test('カード作成日時をJSTオフセット付きで返す', async () => {
    const response = await createHarness().request(
      `/api/decks/${uuidv7()}/cards`,
      {
        method: 'POST',
        headers: {
          ...guestHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ front: '表', back: '裏' }),
      },
    )

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      card: {
        front: '表',
        back: '裏',
        createdAt: '2026-08-21T12:00:00+09:00',
        updatedAt: '2026-08-21T12:00:00+09:00',
      },
    })
  })

  test('妥当なJSONを全件まとめて取り込む', async () => {
    const imported: Array<readonly { front: string; back: string }[]> = []
    const repository: ContentRepository = {
      ...createRepository(),
      async createCards(_principalId, _deckId, inputs) {
        imported.push(inputs)
        return inputs.length
      },
    }
    const response = await createHarness(repository).request(
      `/api/decks/${uuidv7()}/import`,
      {
        method: 'POST',
        headers: {
          ...guestHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          format: 'json',
          payload: JSON.stringify({
            schema: 'tango.content',
            version: 1,
            cards: [
              { front: '表1', back: '裏1' },
              { front: '表2', back: '裏2' },
            ],
          }),
        }),
      },
    )

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ created: 2 })
    expect(imported).toEqual([
      [
        { front: '表1', back: '裏1' },
        { front: '表2', back: '裏2' },
      ],
    ])
  })

  test('不正な取り込みはリポジトリを呼ばず全体を拒否する', async () => {
    let createCalls = 0
    const repository: ContentRepository = {
      ...createRepository(),
      async createCards() {
        createCalls += 1
        return 0
      },
    }
    const response = await createHarness(repository).request(
      `/api/decks/${uuidv7()}/import`,
      {
        method: 'POST',
        headers: {
          ...guestHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          format: 'json',
          payload: JSON.stringify({
            schema: 'tango.content',
            version: 1,
            cards: [{ front: '', back: '裏' }],
          }),
        }),
      },
    )

    expect(response.status).toBe(400)
    expect(createCalls).toBe(0)
  })
})

describe('ゴミ箱', () => {
  const DECK_ID = '019fd000-0000-7000-8000-0000000000d1'
  const CARD_ID = '019fd000-0000-7000-8000-0000000000c1'
  const TRASHED_AT = new Date('2026-08-20T03:00:00Z')

  function createTrashRepository(
    options: { restored?: boolean } = {},
  ): ContentRepository {
    const restored = options.restored ?? true
    return {
      ...createRepository(),
      async listTrashedDecks() {
        return [
          { id: DECK_ID, name: '英単語', trashedAt: TRASHED_AT, cardCount: 3 },
        ]
      },
      async listTrashedCards() {
        return [
          {
            id: CARD_ID,
            deckId: DECK_ID,
            deckName: '英単語',
            front: '表',
            trashedAt: TRASHED_AT,
          },
        ]
      },
      async restoreDeck() {
        return restored
      },
      async restoreCard() {
        return restored
      },
      async purgeTrashed() {
        return { deletedDecks: 0, deletedCards: 0 }
      },
    }
  }

  test('actorが無ければ401を返す', async () => {
    const response = await createHarness(createTrashRepository()).request(
      '/api/trash',
    )

    expect(response.status).toBe(401)
  })

  test('削除済みのデッキとカードを日時つきで返す', async () => {
    const response = await createHarness(createTrashRepository()).request(
      '/api/trash',
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      decks: [{ id: DECK_ID, name: '英単語', cardCount: 3 }],
      cards: [{ id: CARD_ID, deckName: '英単語', front: '表' }],
    })
  })

  test('削除日時はJSTのオフセットを明示して返す', async () => {
    const response = await createHarness(createTrashRepository()).request(
      '/api/trash',
      { headers: guestHeaders() },
    )
    const body = await response.json()

    expect(body).toMatchObject({
      decks: [{ trashedAt: expect.stringMatching(/\+09:00$/) }],
      cards: [{ trashedAt: expect.stringMatching(/\+09:00$/) }],
    })
  })

  test('保持期限の残り日数を返す', async () => {
    // 画面が「あと何日で完全に削除されるか」を出せるようにする。
    const response = await createHarness(createTrashRepository()).request(
      '/api/trash',
      { headers: guestHeaders() },
    )
    const body = await response.json()

    expect(body).toMatchObject({ retentionDays: 30 })
  })

  test('デッキを復元できる', async () => {
    const response = await createHarness(createTrashRepository()).request(
      `/api/trash/decks/${DECK_ID}/restore`,
      { method: 'POST', headers: guestHeaders() },
    )

    expect(response.status).toBe(204)
  })

  test('復元できないデッキは404を返す', async () => {
    const response = await createHarness(
      createTrashRepository({ restored: false }),
    ).request(`/api/trash/decks/${DECK_ID}/restore`, {
      method: 'POST',
      headers: guestHeaders(),
    })

    expect(response.status).toBe(404)
  })

  test('カードを復元できる', async () => {
    const response = await createHarness(createTrashRepository()).request(
      `/api/trash/cards/${CARD_ID}/restore`,
      { method: 'POST', headers: guestHeaders() },
    )

    expect(response.status).toBe(204)
  })

  test('復元できないカードは404を返す', async () => {
    const response = await createHarness(
      createTrashRepository({ restored: false }),
    ).request(`/api/trash/cards/${CARD_ID}/restore`, {
      method: 'POST',
      headers: guestHeaders(),
    })

    expect(response.status).toBe(404)
  })

  test('UUIDv7でないIDを拒否する', async () => {
    const response = await createHarness(createTrashRepository()).request(
      '/api/trash/decks/not-a-uuid/restore',
      { method: 'POST', headers: guestHeaders() },
    )

    expect(response.status).toBe(400)
  })
})

describe('書き出し', () => {
  const EXPORT_DECK_ID = '019fd000-0000-7000-8000-0000000000e1'

  function createExportRepository(
    options: { cardCount?: number } = {},
  ): ContentRepository {
    const cardCount = options.cardCount ?? 2
    return {
      ...createRepository(),
      async listDecks() {
        return [
          {
            id: EXPORT_DECK_ID,
            name: '英単語',
            description: null,
            newCardLimit: 20,
            cardCount,
          },
        ]
      },
      async countCards() {
        return cardCount
      },
      async listCards() {
        return [
          {
            id: '019fd000-0000-7000-8000-0000000000c1',
            deckId: EXPORT_DECK_ID,
            front: '表1',
            back: '裏1',
            contentHash: 'a'.repeat(64),
            status: 'active',
            createdAt: new Date('2026-08-21T03:00:00Z'),
            updatedAt: new Date('2026-08-21T03:00:00Z'),
          },
          {
            id: '019fd000-0000-7000-8000-0000000000c2',
            deckId: EXPORT_DECK_ID,
            front: '表2',
            back: '裏2',
            contentHash: 'b'.repeat(64),
            status: 'active',
            createdAt: new Date('2026-08-21T03:00:00Z'),
            updatedAt: new Date('2026-08-21T03:00:00Z'),
          },
        ]
      },
    }
  }

  test('actorが無ければ401を返す', async () => {
    const response = await createHarness(createExportRepository()).request(
      `/api/decks/${EXPORT_DECK_ID}/export`,
    )

    expect(response.status).toBe(401)
  })

  test('取り込みと同じ封筒で書き出す', async () => {
    // 書き出したものをそのまま取り込み直せることが要件。
    const response = await createHarness(createExportRepository()).request(
      `/api/decks/${EXPORT_DECK_ID}/export`,
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      schema: 'tango.content',
      version: 1,
      cards: [
        { front: '表1', back: '裏1' },
        { front: '表2', back: '裏2' },
      ],
    })
  })

  test('自分のものでないデッキは404を返す', async () => {
    const response = await createHarness(createExportRepository()).request(
      '/api/decks/019fd000-0000-7000-8000-0000000000ff/export',
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(404)
  })

  test('取り込みの上限を超える枚数は拒否する', async () => {
    // 取り込み直せない大きさで書き出しても意味がない。
    const response = await createHarness(
      createExportRepository({ cardCount: 10_001 }),
    ).request(`/api/decks/${EXPORT_DECK_ID}/export`, {
      headers: guestHeaders(),
    })

    expect(response.status).toBe(400)
  })

  test('UUIDv7でないIDを拒否する', async () => {
    const response = await createHarness(createExportRepository()).request(
      '/api/decks/not-a-uuid/export',
      { headers: guestHeaders() },
    )

    expect(response.status).toBe(400)
  })
})
