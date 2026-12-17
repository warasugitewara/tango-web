import { v7 as uuidv7 } from 'uuid'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import * as schema from '../schema'
import type { TestDatabaseHandle } from '../test/database'
import { createTestDatabase, resetIdentityTables } from '../test/database'
import type { ContentRepository } from './content-repository'
import { createContentRepository } from './content-repository'

describe('ContentRepository', () => {
  let handle: TestDatabaseHandle
  let repository: ContentRepository
  const now = new Date('2026-08-21T03:00:00Z')

  beforeAll(async () => {
    handle = await createTestDatabase()
    repository = createContentRepository(handle.db)
  })

  afterAll(async () => {
    if (handle !== undefined) {
      await handle.close()
    }
  })

  beforeEach(async () => {
    await resetIdentityTables(handle)
  })

  /** ゲストprincipalを1件作り、そのIDを返す。 */
  async function insertGuestPrincipal(): Promise<string> {
    const id = uuidv7()
    await handle.db.insert(schema.principals).values({ id, kind: 'guest' })
    return id
  }

  describe('デッキ', () => {
    test('デモデッキを五十音46枚で一度だけ作成する', async () => {
      const owner = await insertGuestPrincipal()
      const expectedPairs = [
        ['a', 'あ'],
        ['i', 'い'],
        ['u', 'う'],
        ['e', 'え'],
        ['o', 'お'],
        ['ka', 'か'],
        ['ki', 'き'],
        ['ku', 'く'],
        ['ke', 'け'],
        ['ko', 'こ'],
        ['sa', 'さ'],
        ['shi', 'し'],
        ['su', 'す'],
        ['se', 'せ'],
        ['so', 'そ'],
        ['ta', 'た'],
        ['chi', 'ち'],
        ['tsu', 'つ'],
        ['te', 'て'],
        ['to', 'と'],
        ['na', 'な'],
        ['ni', 'に'],
        ['nu', 'ぬ'],
        ['ne', 'ね'],
        ['no', 'の'],
        ['ha', 'は'],
        ['hi', 'ひ'],
        ['fu', 'ふ'],
        ['he', 'へ'],
        ['ho', 'ほ'],
        ['ma', 'ま'],
        ['mi', 'み'],
        ['mu', 'む'],
        ['me', 'め'],
        ['mo', 'も'],
        ['ya', 'や'],
        ['yu', 'ゆ'],
        ['yo', 'よ'],
        ['ra', 'ら'],
        ['ri', 'り'],
        ['ru', 'る'],
        ['re', 'れ'],
        ['ro', 'ろ'],
        ['wa', 'わ'],
        ['wo', 'を'],
        ['n', 'ん'],
      ]

      await repository.ensureDemoDeck(owner, now)
      await repository.ensureDemoDeck(owner, now)

      const [demo] = await repository.listDecks(owner)
      expect(demo).toMatchObject({
        name: 'デモ',
        cardCount: 46,
        newCardLimit: 20,
      })
      expect(demo?.description).toContain('ローマ字')
      expect(demo).toBeDefined()
      if (demo === undefined) {
        return
      }

      const demoCards = await repository.listCards(owner, demo.id, 100, 0)
      expect(demoCards.map(({ front, back }) => [front, back])).toEqual(
        expectedPairs,
      )
    })

    test('削除したデモデッキを再作成しない', async () => {
      const owner = await insertGuestPrincipal()
      await repository.ensureDemoDeck(owner, now)
      const [demo] = await repository.listDecks(owner)

      expect(demo).toBeDefined()
      if (demo === undefined) {
        return
      }
      expect(await repository.trashDeck(owner, demo.id, now)).toBe(true)

      await repository.ensureDemoDeck(owner, now)

      expect(await repository.listDecks(owner)).toHaveLength(0)
      expect(await handle.db.select().from(schema.decks)).toHaveLength(1)
      expect(await handle.db.select().from(schema.cards)).toHaveLength(46)
    })

    test('作成したデッキを一覧で返す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      const decks = await repository.listDecks(owner)

      expect(decks).toHaveLength(1)
      expect(decks[0]?.id).toBe(deck.id)
      expect(decks[0]?.newCardLimit).toBe(20)
      expect(decks[0]?.cardCount).toBe(0)
    })

    test('他人のデッキは一覧に出ない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      await repository.createDeck(owner, { name: '英単語' }, now)

      expect(await repository.listDecks(other)).toHaveLength(0)
    })

    test('他人のデッキは更新も削除もできない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      expect(
        await repository.updateDeck(other, deck.id, { name: '乗っ取り' }, now),
      ).toBeNull()
      expect(await repository.trashDeck(other, deck.id, now)).toBe(false)

      const [stored] = await repository.listDecks(owner)
      expect(stored?.name).toBe('英単語')
    })

    test('論理削除したデッキは一覧から消えるが行は残る', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      expect(await repository.trashDeck(owner, deck.id, now)).toBe(true)
      expect(await repository.listDecks(owner)).toHaveLength(0)

      const rows = await handle.db.select().from(schema.decks)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.trashedAt).not.toBeNull()
    })

    test('削除済みのデッキは二度目の削除で偽を返す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      expect(await repository.trashDeck(owner, deck.id, now)).toBe(true)
      expect(await repository.trashDeck(owner, deck.id, now)).toBe(false)
    })

    test('名前の正規化キーを保存する', async () => {
      const owner = await insertGuestPrincipal()
      await repository.createDeck(owner, { name: '  English Words  ' }, now)

      const [row] = await handle.db.select().from(schema.decks)
      expect(row?.name).toBe('English Words')
      expect(row?.normalizedName).toBe('english words')
    })

    test('カード枚数は論理削除済みを数えない', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      await repository.createCard(
        owner,
        deck.id,
        { front: '表2', back: '裏2' },
        now,
      )

      expect(card).not.toBeNull()
      if (card !== null) {
        await repository.trashCard(owner, card.id, now)
      }

      const [summary] = await repository.listDecks(owner)
      expect(summary?.cardCount).toBe(1)
    })
  })

  describe('カード', () => {
    test('他人のデッキへカードを作れない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      expect(
        await repository.createCard(
          other,
          deck.id,
          { front: '表', back: '裏' },
          now,
        ),
      ).toBeNull()
      expect(await handle.db.select().from(schema.cards)).toHaveLength(0)
    })

    test('削除済みデッキへカードを作れない', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.trashDeck(owner, deck.id, now)

      expect(
        await repository.createCard(
          owner,
          deck.id,
          { front: '表', back: '裏' },
          now,
        ),
      ).toBeNull()
    })

    test('他人のカードは更新も削除もできない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(card).not.toBeNull()
      if (card === null) {
        return
      }

      expect(
        await repository.updateCard(
          other,
          card.id,
          { front: 'x', back: 'y' },
          now,
        ),
      ).toBeNull()
      expect(await repository.trashCard(other, card.id, now)).toBe(false)

      const [stored] = await handle.db.select().from(schema.cards)
      expect(stored?.front).toBe('表')
      expect(stored?.trashedAt).toBeNull()
    })

    test('一覧は削除済みを除き作成順に返す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const first = await repository.createCard(
        owner,
        deck.id,
        { front: '1', back: 'a' },
        now,
      )
      await repository.createCard(
        owner,
        deck.id,
        { front: '2', back: 'b' },
        now,
      )
      await repository.createCard(
        owner,
        deck.id,
        { front: '3', back: 'c' },
        now,
      )

      expect(first).not.toBeNull()
      if (first !== null) {
        await repository.trashCard(owner, first.id, now)
      }

      const cards = await repository.listCards(owner, deck.id, 10, 0)
      expect(cards.map((card) => card.front)).toEqual(['2', '3'])
    })

    test('総数はゴミ箱と他人のデッキを除いて数える', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const first = await repository.createCard(
        owner,
        deck.id,
        { front: '1', back: 'a' },
        now,
      )
      await repository.createCard(
        owner,
        deck.id,
        { front: '2', back: 'b' },
        now,
      )

      expect(first).not.toBeNull()
      if (first !== null) {
        await repository.trashCard(owner, first.id, now)
      }

      expect(await repository.countCards(owner, deck.id)).toBe(1)
      expect(await repository.countCards(other, deck.id)).toBe(0)
    })

    test('offsetで続きのカードを取り出す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.createCards(
        owner,
        deck.id,
        [
          { front: '1', back: 'a' },
          { front: '2', back: 'b' },
          { front: '3', back: 'c' },
        ],
        now,
      )

      const second = await repository.listCards(owner, deck.id, 2, 2)
      expect(second.map((card) => card.front)).toEqual(['3'])
    })

    test('他人のデッキのカード一覧は空になる', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(await repository.listCards(other, deck.id, 10, 0)).toHaveLength(0)
    })

    test('内容が同じカードは同じcontent hashになる', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      const first = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      const second = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(first?.contentHash).toBe(second?.contentHash)
      expect(first?.contentHash).toHaveLength(64)
    })

    test('一括作成は所有者を確認してから全件入れる', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      const created = await repository.createCards(
        owner,
        deck.id,
        [
          { front: '1', back: 'a' },
          { front: '2', back: 'b' },
        ],
        now,
      )
      expect(created).toBe(2)

      const rejected = await repository.createCards(
        other,
        deck.id,
        [{ front: '3', back: 'c' }],
        now,
      )
      expect(rejected).toBe(0)
      expect(await handle.db.select().from(schema.cards)).toHaveLength(2)
    })

    test('一括作成で空配列を渡しても失敗しない', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)

      expect(await repository.createCards(owner, deck.id, [], now)).toBe(0)
    })
  })

  describe('カードの検索', () => {
    test('表と裏のどちらかに語を含むカードだけを返し、総数も揃える', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.createCards(
        owner,
        deck.id,
        [
          { front: 'Apple', back: 'りんご' },
          { front: 'banana', back: 'バナナ' },
          { front: 'grape', back: 'ぶどう（apple ではない）' },
        ],
        now,
      )

      const found = await repository.listCards(owner, deck.id, 10, 0, {
        query: 'apple',
      })
      expect(found.map((card) => card.front)).toEqual(['Apple', 'grape'])
      expect(
        await repository.countCards(owner, deck.id, { query: 'apple' }),
      ).toBe(2)
      expect(
        await repository.countCards(owner, deck.id, { query: 'バナナ' }),
      ).toBe(1)
    })

    test('% と _ は文字そのものとして探す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '記号' }, now)
      await repository.createCards(
        owner,
        deck.id,
        [
          { front: '100%', back: 'ぜんぶ' },
          { front: '1000', back: 'せん' },
          { front: 'a_b', back: '下線' },
          { front: 'axb', back: '文字' },
        ],
        now,
      )

      const percent = await repository.listCards(owner, deck.id, 10, 0, {
        query: '0%',
      })
      expect(percent.map((card) => card.front)).toEqual(['100%'])
      const underscore = await repository.listCards(owner, deck.id, 10, 0, {
        query: 'a_b',
      })
      expect(underscore.map((card) => card.front)).toEqual(['a_b'])
    })
  })

  describe('カードの移動', () => {
    test('自分の別のデッキへ移す', async () => {
      const owner = await insertGuestPrincipal()
      const from = await repository.createDeck(owner, { name: '元' }, now)
      const to = await repository.createDeck(owner, { name: '先' }, now)
      const card = await repository.createCard(
        owner,
        from.id,
        { front: '表', back: '裏' },
        now,
      )
      if (card === null) {
        throw new Error('カードを作れませんでした。')
      }

      const moved = await repository.moveCard(owner, card.id, to.id, now)

      expect(moved?.deckId).toBe(to.id)
      expect(await repository.countCards(owner, from.id)).toBe(0)
      expect(await repository.countCards(owner, to.id)).toBe(1)
    })

    test('他人のデッキや削除済みのデッキへは移せない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const from = await repository.createDeck(owner, { name: '元' }, now)
      const trashed = await repository.createDeck(owner, { name: '削除' }, now)
      const foreign = await repository.createDeck(other, { name: '他人' }, now)
      await repository.trashDeck(owner, trashed.id, now)
      const card = await repository.createCard(
        owner,
        from.id,
        { front: '表', back: '裏' },
        now,
      )
      if (card === null) {
        throw new Error('カードを作れませんでした。')
      }

      expect(
        await repository.moveCard(owner, card.id, foreign.id, now),
      ).toBeNull()
      expect(
        await repository.moveCard(owner, card.id, trashed.id, now),
      ).toBeNull()
      // 他人は自分のデッキへ引き込めない。
      expect(
        await repository.moveCard(other, card.id, foreign.id, now),
      ).toBeNull()
      expect(await repository.countCards(owner, from.id)).toBe(1)
    })
  })

  describe('カードの一時停止', () => {
    test('止めたカードは状態つきで一覧に残り、再開で戻る', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      if (card === null) {
        throw new Error('カードを作れませんでした。')
      }
      expect(card.status).toBe('active')

      const suspended = await repository.setCardStatus(
        owner,
        card.id,
        'suspended',
        now,
      )
      expect(suspended?.status).toBe('suspended')
      const [listed] = await repository.listCards(owner, deck.id, 10, 0)
      expect(listed?.status).toBe('suspended')

      const resumed = await repository.setCardStatus(
        owner,
        card.id,
        'active',
        now,
      )
      expect(resumed?.status).toBe('active')
    })

    test('他人のカードは止められない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      if (card === null) {
        throw new Error('カードを作れませんでした。')
      }

      expect(
        await repository.setCardStatus(other, card.id, 'suspended', now),
      ).toBeNull()
    })
  })

  describe('ゴミ箱', () => {
    /** 保持期限。これより古い削除済みは一覧に出さない。 */
    const RETENTION_MS = 30 * 24 * 60 * 60 * 1000
    const cutoff = new Date(now.getTime() - RETENTION_MS)

    test('削除したデッキを削除日つきで一覧に出す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      await repository.trashDeck(owner, deck.id, now)

      const trashed = await repository.listTrashedDecks(owner, cutoff)

      expect(trashed).toHaveLength(1)
      expect(trashed[0]?.id).toBe(deck.id)
      expect(trashed[0]?.name).toBe('英単語')
      expect(trashed[0]?.trashedAt.getTime()).toBe(now.getTime())
      expect(trashed[0]?.cardCount).toBe(1)
    })

    test('保持期限より古い削除済みデッキは出さない', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const old = new Date(now.getTime() - RETENTION_MS - 1000)
      await repository.trashDeck(owner, deck.id, old)

      expect(await repository.listTrashedDecks(owner, cutoff)).toHaveLength(0)
    })

    test('他人の削除済みデッキは見えない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.trashDeck(owner, deck.id, now)

      expect(await repository.listTrashedDecks(other, cutoff)).toHaveLength(0)
    })

    test('デッキを復元すると通常の一覧へ戻る', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.trashDeck(owner, deck.id, now)

      expect(await repository.restoreDeck(owner, deck.id)).toBe(true)
      expect(await repository.listDecks(owner)).toHaveLength(1)
      expect(await repository.listTrashedDecks(owner, cutoff)).toHaveLength(0)
    })

    test('デッキを復元すると中のカードもそのまま戻る', async () => {
      // デッキごと削除したカードは個別に削除されていない。
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )
      await repository.trashDeck(owner, deck.id, now)
      await repository.restoreDeck(owner, deck.id)

      expect(await repository.listCards(owner, deck.id, 10, 0)).toHaveLength(1)
    })

    test('他人のデッキは復元できない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      await repository.trashDeck(owner, deck.id, now)

      expect(await repository.restoreDeck(other, deck.id)).toBe(false)
      expect(await repository.listTrashedDecks(owner, cutoff)).toHaveLength(1)
    })

    test('削除したカードを所属デッキ名つきで一覧に出す', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(card).not.toBeNull()
      if (card === null) {
        return
      }
      await repository.trashCard(owner, card.id, now)

      const trashed = await repository.listTrashedCards(owner, cutoff)

      expect(trashed).toHaveLength(1)
      expect(trashed[0]?.id).toBe(card.id)
      expect(trashed[0]?.deckName).toBe('英単語')
      expect(trashed[0]?.front).toBe('表')
    })

    test('親デッキが削除済みのカードは一覧に出さない', async () => {
      // 先にデッキを戻せば中身ごと戻る。二重に操作させない。
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(card).not.toBeNull()
      if (card === null) {
        return
      }
      await repository.trashCard(owner, card.id, now)
      await repository.trashDeck(owner, deck.id, now)

      expect(await repository.listTrashedCards(owner, cutoff)).toHaveLength(0)
    })

    test('カードを復元すると一覧へ戻る', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(card).not.toBeNull()
      if (card === null) {
        return
      }
      await repository.trashCard(owner, card.id, now)

      expect(await repository.restoreCard(owner, card.id)).toBe(true)
      expect(await repository.listCards(owner, deck.id, 10, 0)).toHaveLength(1)
    })

    test('他人のカードは復元できない', async () => {
      const owner = await insertGuestPrincipal()
      const other = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const card = await repository.createCard(
        owner,
        deck.id,
        { front: '表', back: '裏' },
        now,
      )

      expect(card).not.toBeNull()
      if (card === null) {
        return
      }
      await repository.trashCard(owner, card.id, now)

      expect(await repository.restoreCard(other, card.id)).toBe(false)
    })

    test('保持期限を過ぎた削除済みデッキだけを物理削除する', async () => {
      const owner = await insertGuestPrincipal()
      const old = new Date(now.getTime() - RETENTION_MS - 1000)

      const expired = await repository.createDeck(owner, { name: '古い' }, now)
      await repository.createCard(
        owner,
        expired.id,
        { front: 'a', back: 'b' },
        now,
      )
      await repository.trashDeck(owner, expired.id, old)

      const recent = await repository.createDeck(owner, { name: '最近' }, now)
      await repository.trashDeck(owner, recent.id, now)

      const alive = await repository.createDeck(owner, { name: '生存' }, now)

      const result = await repository.purgeTrashed(cutoff)

      expect(result.deletedDecks).toBe(1)

      const remaining = await handle.db
        .select({ id: schema.decks.id })
        .from(schema.decks)
      expect(remaining.map((row) => row.id).sort()).toEqual(
        [recent.id, alive.id].sort(),
      )
      // デッキごと消えるのでカードもcascadeで消える。
      expect(await handle.db.select().from(schema.cards)).toHaveLength(0)
    })

    test('保持期限を過ぎた削除済みカードだけを物理削除する', async () => {
      const owner = await insertGuestPrincipal()
      const deck = await repository.createDeck(owner, { name: '英単語' }, now)
      const old = new Date(now.getTime() - RETENTION_MS - 1000)
      const expired = await repository.createCard(
        owner,
        deck.id,
        { front: '古い', back: 'b' },
        now,
      )
      await repository.createCard(
        owner,
        deck.id,
        { front: '生存', back: 'b' },
        now,
      )

      expect(expired).not.toBeNull()
      if (expired === null) {
        return
      }
      await repository.trashCard(owner, expired.id, old)

      const result = await repository.purgeTrashed(cutoff)

      expect(result.deletedCards).toBe(1)
      const remaining = await handle.db
        .select({ front: schema.cards.front })
        .from(schema.cards)
      expect(remaining.map((row) => row.front)).toEqual(['生存'])
    })
  })
})
