import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { contrastRatio, resolveCssVariables } from '../test/css'
import { DeckDetailScreen } from './DeckDetailScreen'

const DECK_ID = '019fd000-0000-7000-8000-000000000010'
let styleElement: HTMLStyleElement

beforeAll(() => {
  styleElement = document.createElement('style')
  // jsdom は var() を解決しないため、トークンを展開してから読み込む。
  styleElement.textContent = resolveCssVariables(
    readFileSync(resolve(process.cwd(), 'apps/web/src/styles.css'), 'utf8'),
  )
  document.head.append(styleElement)
})

afterAll(() => {
  styleElement.remove()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type DeckFixture = {
  id: string
  name: string
  description: string | null
  newCardLimit: number
  cardCount: number
}

const DEFAULT_DECK: DeckFixture = {
  id: DECK_ID,
  name: '英単語',
  description: null,
  newCardLimit: 20,
  cardCount: 0,
}

function seedCards(total: number): Array<Record<string, unknown>> {
  return Array.from({ length: total }, (_unused, index) => ({
    id: `019fd000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    deckId: DECK_ID,
    front: `表${index + 1}`,
    back: `裏${index + 1}`,
    contentHash: 'a'.repeat(64),
    createdAt: '2026-08-21T12:00:00+09:00',
    updatedAt: '2026-08-21T12:00:00+09:00',
  }))
}

function renderScreen(
  options: {
    deck?: DeckFixture | null
    cardCount?: number
    otherDecks?: DeckFixture[]
    /** 検索の応答を、返した関数を呼ぶまで止める。 */
    holdSearch?: boolean
  } = {},
) {
  let releaseSearch: () => void = () => {}
  const searchGate =
    options.holdSearch === true
      ? new Promise<void>((resolve) => {
          releaseSearch = resolve
        })
      : Promise.resolve()
  const cards: Array<Record<string, unknown>> = seedCards(
    options.cardCount ?? 0,
  )
  const deckPatches: Array<Record<string, unknown>> = []
  const requestedPaths: string[] = []
  const importBodies: string[] = []
  const cardListQueries: Array<{
    limit: string | null
    offset: string | null
    q?: string
  }> = []
  const cardPatches: Array<{ path: string; body: unknown }> = []
  const otherDecks = options.otherDecks ?? []
  let deck: DeckFixture | null =
    options.deck === undefined ? DEFAULT_DECK : options.deck
  const fetchStub = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input.toString(),
      'https://tango.test',
    )
    const path = url.pathname
    requestedPaths.push(path)
    if (path === `/api/decks/${DECK_ID}/export`) {
      return Response.json({
        schema: 'tango.content',
        version: 1,
        cards: cards.map((card) => ({ front: card.front, back: card.back })),
      })
    }
    // CSRFトークンの発行はクライアントが自動で行う。
    if (path === '/api/security/csrf') {
      return new Response(JSON.stringify({ csrfToken: 'test-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (path === '/api/decks') {
      return Response.json({
        decks: deck === null ? otherDecks : [deck, ...otherDecks],
      })
    }
    if (init?.method === 'PATCH' && path === `/api/decks/${DECK_ID}`) {
      const body: unknown = JSON.parse(
        typeof init.body === 'string' ? init.body : '{}',
      )
      if (typeof body === 'object' && body !== null && deck !== null) {
        deckPatches.push({ ...body })
        deck = { ...deck, ...body }
      }
      return Response.json({ deck })
    }
    if (init?.method === 'PATCH' && path.startsWith('/api/cards/')) {
      const body: unknown = JSON.parse(
        typeof init.body === 'string' ? init.body : '{}',
      )
      cardPatches.push({ path, body })
      const cardId = path.split('/')[3]
      const index = cards.findIndex((card) => card.id === cardId)
      const current = cards[index]
      if (current === undefined || typeof body !== 'object' || body === null) {
        return Response.json(
          { error: { code: 'NOT_FOUND', message: '見つかりません。' } },
          { status: 404 },
        )
      }
      const updated = { ...current, ...body }
      cards[index] = updated
      return Response.json({ card: updated })
    }
    if (init?.method === undefined && path.endsWith('/cards')) {
      const limit = url.searchParams.get('limit')
      const offset = url.searchParams.get('offset')
      const q = url.searchParams.get('q')
      cardListQueries.push(
        q === null ? { limit, offset } : { limit, offset, q },
      )
      if (q !== null) {
        await searchGate
      }
      const from = offset === null ? 0 : Number(offset)
      const size = limit === null ? 50 : Number(limit)
      // 別のデッキへ移ったカードは、この一覧から消える。
      const inDeck = cards.filter((card) => card.deckId === DECK_ID)
      const matched =
        q === null
          ? inDeck
          : inDeck.filter(
              (card) =>
                String(card.front).includes(q) || String(card.back).includes(q),
            )
      return Response.json({
        cards: matched.slice(from, from + size),
        total: matched.length,
        limit: size,
        offset: from,
      })
    }
    if (init?.method === 'POST' && path.endsWith('/cards')) {
      const body: unknown = JSON.parse(
        typeof init.body === 'string' ? init.body : '{}',
      )
      if (typeof body === 'object' && body !== null) {
        cards.push({
          id: '019fd000-0000-7000-8000-000000000011',
          deckId: DECK_ID,
          ...body,
          contentHash: 'a'.repeat(64),
          createdAt: '2026-08-21T12:00:00+09:00',
          updatedAt: '2026-08-21T12:00:00+09:00',
        })
      }
      return Response.json({ card: cards.at(-1) }, { status: 201 })
    }
    if (init?.method === 'POST' && path === `/api/decks/${DECK_ID}/import`) {
      importBodies.push(typeof init.body === 'string' ? init.body : '')
      return Response.json({ created: 2 }, { status: 201 })
    }
    if (init?.method === 'POST' && path.endsWith('/restore')) {
      return new Response(null, { status: 204 })
    }
    if (init?.method === 'DELETE') {
      cards.pop()
      return new Response(null, { status: 204 })
    }
    return Response.json({ cards, total: cards.length })
  }
  vi.stubGlobal('fetch', fetchStub)

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <MemoryRouter initialEntries={[`/decks/${DECK_ID}`]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/decks/:deckId" element={<DeckDetailScreen />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  )

  return {
    releaseSearch: () => releaseSearch(),
    deckPatches,
    cardListQueries,
    cardPatches,
    requestedPaths,
    importBodies,
  }
}

describe('DeckDetailScreen', () => {
  test('学習リンクは濃色背景でも白文字で表示する', async () => {
    renderScreen({ cardCount: 1 })

    const studyLink = await screen.findByRole('link', {
      name: 'この単語帳を学習',
    })
    const style = window.getComputedStyle(studyLink)

    // 背景が透明のままだと黒として計算され、比が最大になって素通りする。
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    // 守りたいのは「読めること」で、特定の色ではない。
    // 配色を変えてもこの基準（WCAG 本文 4.5）を下回らないことを確かめる。
    expect(
      contrastRatio(style.color, style.backgroundColor),
    ).toBeGreaterThanOrEqual(4.5)
    expect(style.color).toBe('rgb(255, 255, 255)')
  })

  test('カード作成後に一覧を更新する', async () => {
    renderScreen()

    fireEvent.change(await screen.findByLabelText('表'), {
      target: { value: '表1' },
    })
    fireEvent.change(screen.getByLabelText('裏'), {
      target: { value: '裏1' },
    })
    fireEvent.click(screen.getByRole('button', { name: '追加' }))

    expect(await screen.findByText('表1')).toBeTruthy()
    expect(screen.getAllByText('裏1').length).toBeGreaterThan(0)
  })

  test('カードが無ければ学習リンクを出さない', async () => {
    renderScreen()

    expect(await screen.findByText(/カードはまだありません/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'この単語帳を学習' })).toBeNull()
  })

  test('追加したら表の欄へフォーカスを戻し、続けて入れられる', async () => {
    renderScreen()

    const front = await screen.findByLabelText('表')
    fireEvent.change(front, { target: { value: '表1' } })
    fireEvent.change(screen.getByLabelText('裏'), {
      target: { value: '裏1' },
    })
    fireEvent.click(screen.getByRole('button', { name: '追加' }))

    expect(await screen.findByText(/カードを追加しました/)).toBeTruthy()
    expect(document.activeElement).toBe(front)
    expect((front as HTMLTextAreaElement).value).toBe('')
  })

  test('Ctrl+Enterでカードを追加する', async () => {
    renderScreen()

    fireEvent.change(await screen.findByLabelText('表'), {
      target: { value: '表1' },
    })
    const back = screen.getByLabelText('裏')
    fireEvent.change(back, { target: { value: '裏1' } })
    fireEvent.keyDown(back, { key: 'Enter', ctrlKey: true })

    expect(await screen.findByText(/カードを追加しました/)).toBeTruthy()
  })

  test('空白だけのカードは追加できない', async () => {
    renderScreen()

    fireEvent.change(await screen.findByLabelText('表'), {
      target: { value: '   ' },
    })
    fireEvent.change(screen.getByLabelText('裏'), {
      target: { value: '裏1' },
    })

    const add = screen.getByRole('button', { name: '追加' })
    expect(add.hasAttribute('disabled')).toBe(true)
  })

  test('削除は確認を挟まず実行し、その場で元に戻せる', async () => {
    // ゴミ箱から戻せる操作なので、毎回の確認より取り消しの手段を優先する。
    const { requestedPaths } = renderScreen({ cardCount: 1 })
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)

    await screen.findAllByText('表1')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))

    expect(await screen.findByText(/ゴミ箱へ移しました/)).toBeTruthy()
    expect(confirm).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))

    await waitFor(() => {
      expect(screen.queryByText(/ゴミ箱へ移しました/)).toBeNull()
    })
    expect(requestedPaths.some((path) => path.endsWith('/restore'))).toBe(true)
  })

  test('存在しないデッキなら見つからないと伝える', async () => {
    renderScreen({ deck: null })

    expect(
      await screen.findByRole('heading', { name: '単語帳が見つかりません' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: '追加' })).toBeNull()
  })
})

describe('取り込み', () => {
  test('CSVを選ぶと1行目の書き方を示す', async () => {
    renderScreen()

    fireEvent.change(await screen.findByLabelText('形式'), {
      target: { value: 'csv' },
    })

    expect(screen.getByText(/1行目は「front,back」/)).toBeTruthy()
  })

  test('ファイルを選ぶと拡張子から形式を決めて内容を読み込む', async () => {
    renderScreen()

    const file = new File(['front,back\napple,りんご'], 'words.csv', {
      type: 'text/csv',
    })
    fireEvent.change(await screen.findByLabelText('ファイルから読み込む'), {
      target: { files: [file] },
    })

    await waitFor(() => {
      expect(
        (screen.getByLabelText('取り込み内容') as HTMLTextAreaElement).value,
      ).toBe('front,back\napple,りんご')
    })
    expect((screen.getByLabelText('形式') as HTMLSelectElement).value).toBe(
      'csv',
    )
  })

  test('取り込みに成功したら内容を空にして二重取り込みを防ぐ', async () => {
    const { importBodies } = renderScreen()

    const payload = screen.getByLabelText('取り込み内容')
    fireEvent.change(await screen.findByLabelText('取り込み内容'), {
      target: { value: '{"schema":"tango.content"}' },
    })
    fireEvent.click(screen.getByRole('button', { name: '取り込む' }))

    expect(await screen.findByText('2枚を作成しました。')).toBeTruthy()
    expect((payload as HTMLTextAreaElement).value).toBe('')
    expect(importBodies).toHaveLength(1)
  })
})

describe('デッキの設定', () => {
  test('見出しにデッキ名を出す', async () => {
    renderScreen()

    expect(await screen.findByRole('heading', { name: '英単語' })).toBeTruthy()
  })

  test('名前・説明・新規上限をまとめて保存する', async () => {
    const { deckPatches } = renderScreen()

    fireEvent.change(await screen.findByLabelText('デッキ名'), {
      target: { value: '英単語 中級' },
    })
    fireEvent.change(screen.getByLabelText('説明'), {
      target: { value: '毎日すこしずつ。' },
    })
    fireEvent.change(screen.getByLabelText('1日の新規上限'), {
      target: { value: '5' },
    })
    fireEvent.click(screen.getByRole('button', { name: '設定を保存' }))

    expect(
      await screen.findByRole('heading', { name: '英単語 中級' }),
    ).toBeTruthy()
    expect(deckPatches).toEqual([
      {
        name: '英単語 中級',
        description: '毎日すこしずつ。',
        newCardLimit: 5,
      },
    ])
  })

  test('説明を空にすると説明なしとして送る', async () => {
    const { deckPatches } = renderScreen({
      deck: {
        id: DECK_ID,
        name: '英単語',
        description: '前の説明',
        newCardLimit: 20,
        cardCount: 0,
      },
    })

    fireEvent.change(await screen.findByLabelText('説明'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByRole('button', { name: '設定を保存' }))

    await screen.findByText('設定を保存しました。')
    expect(deckPatches).toEqual([
      { name: '英単語', description: '', newCardLimit: 20 },
    ])
  })

  test('名前が空のあいだは保存できない', async () => {
    renderScreen()

    fireEvent.change(await screen.findByLabelText('デッキ名'), {
      target: { value: '   ' },
    })

    const save = screen.getByRole('button', { name: '設定を保存' })
    expect(save.hasAttribute('disabled')).toBe(true)
  })
})

describe('カードの検索', () => {
  test('打ち終えると表か裏に含む語で絞り込み、件数を出す', async () => {
    const { cardListQueries } = renderScreen({ cardCount: 12 })
    await screen.findByText('12枚中 1〜12枚を表示')

    fireEvent.change(screen.getByLabelText('表か裏の言葉で探す'), {
      target: { value: ' 表1 ' },
    })

    // 表1・表10・表11・表12 の4枚が一致する。
    expect(await screen.findByText(/「表1」を含む 4枚中/)).toBeTruthy()
    expect(cardListQueries.at(-1)).toEqual({
      limit: '50',
      offset: '0',
      q: '表1',
    })
    // 一文字ごとには問い合わせない。
    expect(
      cardListQueries.filter((query) => query.q !== undefined),
    ).toHaveLength(1)
  })

  test('検索の結果が届くまで、前の一覧を検索結果のように見せない', async () => {
    const { releaseSearch } = renderScreen({ cardCount: 3, holdSearch: true })
    await screen.findByText('3枚中 1〜3枚を表示')

    fireEvent.change(screen.getByLabelText('表か裏の言葉で探す'), {
      target: { value: '表2' },
    })

    expect(await screen.findByText('カードを読み込み中…')).toBeTruthy()
    expect(screen.queryAllByText('表1')).toHaveLength(0)
    expect(screen.queryByText(/「表2」を含む/)).toBeNull()

    releaseSearch()

    expect(await screen.findByText(/「表2」を含む 1枚中/)).toBeTruthy()
  })

  test('一致しなければそう伝え、学習リンクは残す', async () => {
    renderScreen({ cardCount: 3, deck: { ...DEFAULT_DECK, cardCount: 3 } })
    await screen.findByText('3枚中 1〜3枚を表示')

    fireEvent.change(screen.getByLabelText('表か裏の言葉で探す'), {
      target: { value: '存在しない語' },
    })

    expect(
      await screen.findByText(
        '「存在しない語」を含むカードは見つかりませんでした。',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/カードはまだありません/)).toBeNull()
    expect(screen.getByRole('link', { name: 'この単語帳を学習' })).toBeTruthy()
  })

  test('検索をやめると全件の表示へ戻る', async () => {
    renderScreen({ cardCount: 12 })
    await screen.findByText('12枚中 1〜12枚を表示')

    fireEvent.change(screen.getByLabelText('表か裏の言葉で探す'), {
      target: { value: '表2' },
    })
    await screen.findByText(/「表2」を含む 1枚中/)
    fireEvent.click(screen.getByRole('button', { name: '検索をやめる' }))

    expect(await screen.findByText('12枚中 1〜12枚を表示')).toBeTruthy()
  })

  test('検索すると2ページ目からでも1ページ目へ戻る', async () => {
    const { cardListQueries } = renderScreen({ cardCount: 120 })

    fireEvent.click(await screen.findByRole('button', { name: '次の50件' }))
    await screen.findByText('120枚中 51〜100枚を表示')
    fireEvent.change(screen.getByLabelText('表か裏の言葉で探す'), {
      target: { value: '表1' },
    })

    expect(await screen.findByText(/「表1」を含む 32枚中 1〜32枚/)).toBeTruthy()
    expect(cardListQueries.at(-1)).toMatchObject({ offset: '0', q: '表1' })
  })
})

describe('カードの一時停止', () => {
  test('一時停止すると印を付け、再開で戻せる', async () => {
    const { cardPatches } = renderScreen({ cardCount: 1 })

    fireEvent.click(await screen.findByRole('button', { name: '一時停止' }))

    expect(await screen.findByText('一時停止中')).toBeTruthy()
    expect(cardPatches).toEqual([
      {
        path: '/api/cards/019fd000-0000-7000-8000-000000000000/status',
        body: { status: 'suspended' },
      },
    ])

    fireEvent.click(screen.getByRole('button', { name: '再開' }))

    await waitFor(() => {
      expect(screen.queryByText('一時停止中')).toBeNull()
    })
    expect(cardPatches.at(-1)?.body).toEqual({ status: 'active' })
  })

  test('一時停止の印は背景に対して十分な濃さがある', async () => {
    renderScreen({ cardCount: 1 })
    fireEvent.click(await screen.findByRole('button', { name: '一時停止' }))

    const badge = await screen.findByText('一時停止中')
    const style = getComputedStyle(badge)
    expect(contrastRatio(style.color, style.backgroundColor)).toBeGreaterThan(
      4.5,
    )
  })
})

describe('カードの移動', () => {
  const OTHER_DECK: DeckFixture = {
    id: '019fd000-0000-7000-8000-000000000020',
    name: '熟語',
    description: null,
    newCardLimit: 20,
    cardCount: 0,
  }

  test('ほかの単語帳が無ければ移動を出さない', async () => {
    renderScreen({ cardCount: 1 })

    expect((await screen.findAllByText('表1')).length).toBeGreaterThan(0)
    expect(screen.queryByText('移動')).toBeNull()
  })

  test('選んだ単語帳へ移し、その場で元に戻せる', async () => {
    const { cardPatches } = renderScreen({
      cardCount: 1,
      otherDecks: [OTHER_DECK],
    })

    fireEvent.click(await screen.findByText('移動'))
    fireEvent.change(screen.getByLabelText('移動先の単語帳'), {
      target: { value: OTHER_DECK.id },
    })
    fireEvent.click(screen.getByRole('button', { name: '移す' }))

    expect(
      await screen.findByText('カードを「熟語」へ移しました。'),
    ).toBeTruthy()
    expect(cardPatches[0]).toEqual({
      path: '/api/cards/019fd000-0000-7000-8000-000000000000/deck',
      body: { deckId: OTHER_DECK.id },
    })
    await waitFor(() => {
      expect(screen.queryAllByText('表1')).toHaveLength(0)
    })

    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))

    await waitFor(() => {
      expect(screen.queryByText(/へ移しました/)).toBeNull()
    })
    expect(cardPatches.at(-1)?.body).toEqual({ deckId: DECK_ID })
    expect((await screen.findAllByText('表1')).length).toBeGreaterThan(0)
  })
})

describe('カード一覧のページ送り', () => {
  test('総数と表示中の範囲を出す', async () => {
    renderScreen({ cardCount: 120 })

    expect(await screen.findByText('120枚中 1〜50枚を表示')).toBeTruthy()
  })

  test('次の50件で51枚目以降を取り出す', async () => {
    const { cardListQueries } = renderScreen({ cardCount: 120 })

    fireEvent.click(await screen.findByRole('button', { name: '次の50件' }))

    expect(await screen.findByText('120枚中 51〜100枚を表示')).toBeTruthy()
    // 編集フォームのtextareaにも同じ本文が入るため、複数一致を許す。
    expect((await screen.findAllByText('表51')).length).toBeGreaterThan(0)
    expect(cardListQueries.at(-1)).toEqual({ limit: '50', offset: '50' })
  })

  test('先頭では前の50件を押せない', async () => {
    renderScreen({ cardCount: 120 })

    const previous = await screen.findByRole('button', { name: '前の50件' })
    expect(previous.hasAttribute('disabled')).toBe(true)
  })

  test('50枚以下ならページ送りを出さない', async () => {
    renderScreen({ cardCount: 3 })

    expect((await screen.findAllByText('表1')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '次の50件' })).toBeNull()
  })

  test('末尾では次の50件を押せない', async () => {
    renderScreen({ cardCount: 60 })

    fireEvent.click(await screen.findByRole('button', { name: '次の50件' }))

    expect(await screen.findByText('60枚中 51〜60枚を表示')).toBeTruthy()
    const next = screen.getByRole('button', { name: '次の50件' })
    expect(next.hasAttribute('disabled')).toBe(true)
  })

  describe('書き出し', () => {
    test('書き出すとデッキ名のファイルを渡す', async () => {
      const created: Blob[] = []
      const createObjectURL = vi.fn((blob: Blob) => {
        created.push(blob)
        return 'blob:test'
      })
      Object.assign(URL, {
        createObjectURL,
        revokeObjectURL: vi.fn(),
      })

      const { requestedPaths } = renderScreen()
      fireEvent.click(await screen.findByRole('button', { name: '書き出す' }))

      await screen.findByText(/書き出しました/)
      expect(requestedPaths).toContain(`/api/decks/${DECK_ID}/export`)
      expect(created).toHaveLength(1)
    })
  })
})
