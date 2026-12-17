import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ContentRepository,
  PrincipalRepository,
  RateLimitRepository,
  StudyRepository,
} from '@tango/db'
import { AppError } from '@tango/shared'
import { Hono } from 'hono'
import { serveStatic } from 'hono/serve-static'
import { createAccountRoutes } from './features/auth/account-routes'
import type { ActorResolver } from './features/auth/actor-resolver'
import { createAuthRoutes } from './features/auth/auth-routes'
import type { Clock, GuestService } from './features/auth/guest-service'
import type { IdentityCompletionService } from './features/auth/identity-completion-service'
import { createMergeIntentCodec } from './features/auth/merge-intent'
import { createMergeRoutes } from './features/auth/merge-routes'
import { createOAuthErrorRoutes } from './features/auth/oauth-error-page'
import { createContentRoutes } from './features/content/content-routes'
import type { FsrsScheduler } from './features/study/fsrs-adapter'
import { createStudyRoutes } from './features/study/study-routes'
import { createStudyService } from './features/study/study-service'
import { createCsrfRoutes, originGuard } from './middleware/csrf'
import { errorHandler } from './middleware/error-handler'
import { jsonBodyGuard } from './middleware/json-body-guard'
import { GUEST_START_BUCKET, rateLimit } from './middleware/rate-limit'
import {
  type AppEnv,
  requestContext,
  requestId,
} from './middleware/request-context'
import { securityHeaders } from './middleware/security-headers'

/** ゲスト開始の制限。10分あたり10回まで。 */
const GUEST_START_LIMIT = 10
const GUEST_START_WINDOW_MS = 10 * 60 * 1000

export type AppDependencies = {
  clock: Clock
  guestService: GuestService
  actorResolver: ActorResolver
  identityCompletionService: IdentityCompletionService
  /** Better Authのリクエストハンドラ。`/api/auth/*` をそのまま委譲する。 */
  authHandler: (request: Request) => Promise<Response>
  /** 本番のHTTPS配信では true。ローカルのHTTP検証でのみ false にする。 */
  cookieSecure: boolean
  /** 状態を変える要求に対して完全一致で要求する公開オリジン。 */
  appOrigin: string
  /** ゲスト開始の濫用対策。省略すると制限をかけない。 */
  rateLimitRepository?: RateLimitRepository
  /** 送信元の指紋を作るペッパー。`rateLimitRepository` と同時に渡す。 */
  rateLimitPepper?: string
  /** 認証境界だけを検証する既存テストでは省略できる。 */
  contentRepository?: ContentRepository
  studyRepository?: StudyRepository
  /** アカウント統合に使う。統合の証明鍵と対で渡す。 */
  principalRepository?: Pick<
    PrincipalRepository,
    'summarizeMergeCandidate' | 'mergeUsers' | 'deleteUser'
  >
  /** 統合の証明に署名する鍵。省略すると統合の経路を公開しない。 */
  mergeIntentSecret?: string
  fsrsScheduler?: FsrsScheduler
  /**
   * 受け入れ可否の判定。DB接続とスキーマの整合を見る。
   * 省略すると `/health/ready` は常に受け入れ不可を返す。
   */
  readiness?: () => Promise<boolean>
  /** 本番ビルドで配信するSPA成果物。省略時はAPI専用で起動する。 */
  spaRoot?: string
}

/**
 * Viteが `assets/` へ出すファイルは名前に内容のハッシュを含む。
 * 中身が変われば名前も変わるため、ブラウザとCDNに1年持たせてよい。
 */
const HASHED_ASSET_PREFIX = '/assets/'
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'

/**
 * index.html は毎回確かめさせる。古いものを持ち続けると、
 * デプロイで消えたチャンクを読みに行って画面が出なくなる。
 */
const REVALIDATE_CACHE = 'no-cache'

/** 最後の区切りに `.` を含むパス。画面のURLには拡張子が無い。 */
function looksLikeFile(path: string): boolean {
  const lastSegment = path.slice(path.lastIndexOf('/') + 1)
  return lastSegment.includes('.')
}

function spaStatic(root: string, path?: string) {
  return serveStatic<AppEnv>({
    root,
    ...(path === undefined ? {} : { path }),
    join,
    async getContent(filePath) {
      try {
        return await readFile(filePath)
      } catch {
        return null
      }
    },
    async isDir(filePath) {
      try {
        return (await stat(filePath)).isDirectory()
      } catch {
        return false
      }
    },
    onFound(_filePath, context) {
      const hashed =
        path === undefined && context.req.path.startsWith(HASHED_ASSET_PREFIX)
      context.header(
        'Cache-Control',
        hashed ? IMMUTABLE_CACHE : REVALIDATE_CACHE,
      )
    },
  })
}

export function createApp(deps: AppDependencies) {
  const app = new Hono<AppEnv>()

  app.onError(errorHandler())
  app.use('*', requestId())
  // 認証やルーティングより先に付ける。エラー応答にも同じ制限を適用するため。
  app.use('*', securityHeaders({ secureOrigin: deps.cookieSecure }))

  app.route('/', createOAuthErrorRoutes())

  // Better Authは自前の文脈解決より先に置く。
  // 失効したゲストCookieが残っていてもログインを妨げないようにするため。
  app.on(['GET', 'POST'], '/api/auth/*', (context) =>
    deps.authHandler(context.req.raw),
  )

  // トークン発行は状態を変えないため、Origin検査より前に置く。
  app.route(
    '/api/security',
    createCsrfRoutes({ secureOrigin: deps.cookieSecure }),
  )

  // Better Authは自前のorigin/CSRF保護を持つ。上の委譲で既に処理済みのため
  // ここへは到達しない。マウント順による除外であり、パス一致では除外しない。
  app.use(
    '/api/*',
    originGuard({
      appOrigin: deps.appOrigin,
      secureOrigin: deps.cookieSecure,
    }),
  )

  // 濫用要求を文脈解決やTurnstile検証へ届かせない。
  if (
    deps.rateLimitRepository !== undefined &&
    deps.rateLimitPepper !== undefined
  ) {
    app.use(
      '/api/guest/start',
      rateLimit({
        repository: deps.rateLimitRepository,
        bucket: GUEST_START_BUCKET,
        limit: GUEST_START_LIMIT,
        windowMs: GUEST_START_WINDOW_MS,
        fingerprintPepper: deps.rateLimitPepper,
        now: () => new Date(deps.clock.now().epochMilliseconds),
      }),
    )
  }

  // Better Authは自前のボディ検証を持つため、その委譲より後ろに置く。
  app.use('/api/*', jsonBodyGuard())

  // ヘルスチェックは認証文脈を必要としないので /api 配下だけに適用する。
  app.use(
    '/api/*',
    requestContext({
      clock: deps.clock,
      actorResolver: deps.actorResolver,
      guestService: deps.guestService,
      cookieSecure: deps.cookieSecure,
    }),
  )

  app.get('/health/live', (context) => context.json({ status: 'ok' as const }))

  // 死活と受け入れ可否は別物。liveはプロセスの生存だけを表し、DBの状態では落ちない。
  // readyはDBまで見る。理由は返さない。接続先や構造が漏れるため。
  app.get('/health/ready', async (context) => {
    const check = deps.readiness
    if (check === undefined) {
      return context.json({ status: 'unavailable' as const }, 503)
    }

    const ready = await check().catch(() => false)

    return ready
      ? context.json({ status: 'ok' as const })
      : context.json({ status: 'unavailable' as const }, 503)
  })

  app.route(
    '/api',
    createAuthRoutes({
      guestService: deps.guestService,
      identityCompletionService: deps.identityCompletionService,
      cookieSecure: deps.cookieSecure,
    }),
  )

  if (deps.contentRepository !== undefined) {
    app.route(
      '/api',
      createContentRoutes({ repository: deps.contentRepository }),
    )
  }

  if (deps.studyRepository !== undefined && deps.fsrsScheduler !== undefined) {
    app.route(
      '/api',
      createStudyRoutes({
        service: createStudyService({
          repository: deps.studyRepository,
          scheduler: deps.fsrsScheduler,
        }),
      }),
    )
  }

  // 未知のAPIをindex.htmlへ落とさず、既存のJSONエラー契約を維持する。
  app.all('/api', () => {
    throw new AppError('NOT_FOUND')
  })
  if (deps.principalRepository !== undefined) {
    app.route(
      '/api',
      createAccountRoutes({ repository: deps.principalRepository }),
    )
  }

  // 統合は証明鍵とリポジトリの両方が揃っているときだけ公開する。
  if (
    deps.principalRepository !== undefined &&
    deps.mergeIntentSecret !== undefined
  ) {
    app.route(
      '/api',
      createMergeRoutes({
        repository: deps.principalRepository,
        codec: createMergeIntentCodec(deps.mergeIntentSecret),
        cookieSecure: deps.cookieSecure,
      }),
    )
  }

  app.all('/api/*', () => {
    throw new AppError('NOT_FOUND')
  })
  app.all('/health/*', () => {
    throw new AppError('NOT_FOUND')
  })

  // 既存ルートの後ろに置き、GETの画面遷移だけをSPAへフォールバックする。
  if (deps.spaRoot !== undefined) {
    app.get('*', spaStatic(deps.spaRoot))
    // 無いファイルへ index.html を返すと、200 の HTML を JS として読み込んで失敗し、
    // 原因が分かりにくい。CDN も拡張子で判断して HTML をその名前で覚えてしまう。
    // 404 は覚えさせない。ロールバックで同じ名前のファイルが戻ることがあるため。
    app.get('*', (context, next) => {
      if (!looksLikeFile(context.req.path)) {
        return next()
      }
      return context.text('Not Found', 404, { 'Cache-Control': 'no-store' })
    })
    app.get('*', spaStatic(deps.spaRoot, 'index.html'))
  }

  return app
}
