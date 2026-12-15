# 静的配信を Cloudflare へ移すかの検討と、配信・通信まわりの改善（2026-12-15）

## 1. いまの構成

- `apps/api`（Bun + Hono）が API と React SPA（`apps/web/dist`）を**同じオリジン**で配信する。
  コンテナは `tango-app` と `tango-postgres` の 2 つ（Debian LXC 上の Docker Compose）。
- 入口は LXC の systemd で動く Cloudflare Tunnel だけ。`tango.warasugi.com` → `localhost:3000`。
- ログインは Better Auth（Google / GitHub）とゲスト（Turnstile）。Cookie は同一オリジン前提で、
  状態を変える要求は `Origin` の完全一致と二重送信トークンで守っている。
- CSP などのヘッダは Hono のミドルウェアが HTML にも API にも同じものを付ける。

## 2. 静的配信だけを Workers / GitHub Pages へ移すと何が得られるか

結論: **いまは移さない。** 同じ効果の大半は、配信元でキャッシュ指定を付けるだけで取れる（3 章で実施）。

Tunnel で公開したホスト名はもともと Cloudflare のプロキシを通っている。Cloudflare は `.js` / `.css` を
拡張子で判断してキャッシュする（Cache-Control が無ければ 200 を 120 分）。HTML はキャッシュしない。
（出典: https://developers.cloudflare.com/cache/concepts/default-cache-behavior/ 、2026-12-15 に確認）

| 観点 | Workers 静的アセットへ移す | いまのまま＋キャッシュ指定 |
| --- | --- | --- |
| 速さ | HTML も含めて端で返る | JS/CSS は端とブラウザに 1 年残る。自宅まで行くのは index.html（0.46 kB）と API だけ |
| 自宅が止まったとき | 画面の殻は出るが、セッション確認・デッキ・学習はすべて API なので**何もできない** | Cloudflare のエラーページになる |
| 自宅サーバーの負荷 | わずかに減る | 初回以降は JS/CSS がほぼ来ない |
| 攻撃面 | 静的ファイル配信のコードが API から消える | 変わらず（Hono の serveStatic） |
| 費用 | 静的アセットへの要求は無料・無制限 | 無料 |
| 運用 | デプロイが 2 系統になり、画面と API の版がずれる時間ができる。CSP などを `_headers` に二重管理 | 1 回の `compose up` で画面と API が必ず揃う |

- **GitHub Pages は向かない。** 同じホスト名の `/api/*` だけを自宅へ振り分けられないため、API を別ホストに
  分けることになり、CORS・Cookie・`Origin` 検査・OAuth のリダイレクト先をすべて作り直す必要がある。
  レスポンスヘッダも付けられないので、CSP の `frame-ancestors` などを失う。
- **Workers にするなら同じオリジンのまま移せる。** `tango.warasugi.com/*` に静的アセットの Worker を
  ルートで当て、`/api/*`・`/health/*`・`/auth/error` には「Worker なし」のルートを置けば、それらは
  Tunnel（自宅）へそのまま流れる。Cookie と `Origin` 検査は変えずに済む。
  （出典: https://developers.cloudflare.com/workers/configuration/routing/routes/ 。
  静的アセットだけの Worker をルートで当てられるかは、実際に試す前に確かめること）
- 移す価値が出るのは、オフラインでも学習できるようにする（PWA で評価を手元に溜める）とき。
  そのときは API が止まっていても画面が動くことに意味が出る。

地下工場クリッカーでゲームを Workers に置いたのは、ゲーム本体が API 無しで遊べるからで、
Tango とは前提が違う。

## 3. この変更で入れたこと

### 配信（`apps/api/src/app.ts`）

- `assets/` のハッシュ付きファイルに `Cache-Control: public, max-age=31536000, immutable`。
- index.html（`/` と画面の URL）に `Cache-Control: no-cache`。デプロイ後に古い HTML が残らない。
- 存在しない `assets/*` や拡張子付きのパス（`/favicon.ico` など）へ index.html を返すのをやめ、
  `404`（`Cache-Control: no-store`）にした。2026-11-07 のレビューで残した項目。
  これまでは 200 の HTML を返していたため、Cloudflare がその HTML を `.js` の名前で 120 分覚えうる。
  ロールバックで同じ名前のファイルが戻っても、しばらく読めなくなるおそれがあった。

**デプロイ後に確かめること:** Cloudflare を通した応答で上の指定が効いているか。
ゾーンの「ブラウザキャッシュ TTL」設定が上書きしていないかも見る。

```sh
curl -sI https://tango.warasugi.com/ | grep -iE 'cache-control|cf-cache-status'
curl -sI https://tango.warasugi.com/assets/<いまの index-*.js> | grep -iE 'cache-control|cf-cache-status'
```

### 通信が失敗したときの表示（`apps/web`）

- `fetch` そのものの失敗（オフライン・接続断）は `NETWORK_ERROR`
  「サーバーに接続できませんでした。通信環境を確かめて、もう一度お試しください。」
- JSON でない 5xx（自宅が止まって Tunnel の中継が返す HTML のエラーページなど）は `SERVER_UNAVAILABLE`
  「サーバーが一時的に応答していません。少し時間をおいて、もう一度お試しください。」
- これまでは `Failed to fetch` や JSON 解析器の英語のメッセージがそのまま画面に出ていた。
- オフラインのあいだ、画面の上に知らせを出す。TanStack Query はオフライン中の読み込みと送信を止めて
  待つため、知らせが無いと「読み込み中…」のまま固まったように見えていた。

### 読み込み量

- 退会画面の JS が確認の文言 1 つのために zod 一式を読み込んでいた。文言を zod の無いファイルへ分け、
  `@tango/shared` を `sideEffects: false` にした。**69.8 kB → 2.6 kB**。

### 続き: カードの検索・移動・一時停止と目安時間

`docs/todo/pre-release-deferred.md` の見送り項目のうち、カードが増えたときに毎日困るものから入れた。

- **検索**: `GET /api/decks/:deckId/cards?q=` で表と裏の部分一致（大文字小文字を区別しない）。
  `%` と `_` は文字として扱う。画面は打ち終えて 300ms 後に問い合わせ、1 ページ目と一致件数を出す。
- **移動**: `PATCH /api/cards/:cardId/deck`。移動先も自分の使えるデッキに限り、違えば 404。
  ほかのデッキがあるときだけ「移動」を出し、移した直後に「元に戻す」で戻せる。
  スケジュールと履歴はカードに付いているので、移しても学習の進み具合は変わらない。
- **一時停止**: `PATCH /api/cards/:cardId/status`（`active` / `suspended`）。
  一時停止中のカードは出題・残り枚数・デッキ別の残数・次回期限から外す。スケジュールは消さないので、
  再開すると元の予定に戻る（期限を過ぎていればすぐ出る）。列 `cards.status` は前からあったため、
  マイグレーションは無い。
- **目安時間**: ダッシュボードに `typicalReviewMs`（直近 100 件の評価時間の中央値、10 件未満は null）を足し、
  「残り 30枚（約4分）」と出す。席を外した 1 枚のような外れ値に引きずられないよう中央値にした。

## 4. 確認したこと・していないこと

- 続きまで含めて Biome、型検査、テスト 688 件（PostgreSQL 16 で実行。CI は 18）、ビルド。
- 一時停止が出題・残数から外れることは、実 DB のテストで確かめた。
- **検索欄・移動・一時停止の印・目安時間の見た目も、実ブラウザでは見ていない。**
- 実際の `dist` を `createApp` に渡し、`/`・`assets`・無いファイルの状態コードとヘッダを確かめた。
- **実ブラウザでの見た目（オフラインの知らせ）は確認していない。** この環境にブラウザが無い。
- 本番の Cloudflare を通した応答は見ていない（この環境から `tango.warasugi.com` へ接続できない）。
