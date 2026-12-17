import { useEffect, useState } from 'react'

/**
 * 入力が落ち着いてから値を渡す。
 * 一文字ごとに問い合わせると、自宅のサーバーへ無駄な往復が増える。
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])

  return settled
}
