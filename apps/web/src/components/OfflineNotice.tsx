import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

function subscribe(onChange: () => void): () => void {
  return onlineManager.subscribe(onChange)
}

function isOnline(): boolean {
  return onlineManager.isOnline()
}

/**
 * オフラインのあいだ、画面の上に知らせを出す。
 * TanStack Query はオフライン中の読み込みと送信を止めて待つため、
 * 知らせが無いと「読み込み中…」のまま固まったように見える。
 * 判定も同じ onlineManager を使い、止まっている理由と表示を食い違わせない。
 * 読み上げ領域は中身が空でも置いておく（後から差し込むと拾わない支援技術がある）。
 */
export function OfflineNotice() {
  const online = useSyncExternalStore(subscribe, isOnline, () => true)

  return (
    <div className="offline-slot" role="status">
      {online ? null : (
        <p className="offline-notice">
          オフラインです。接続が戻ると、止まっている読み込みと送信を続けます。
        </p>
      )}
    </div>
  )
}
