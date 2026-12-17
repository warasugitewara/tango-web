import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import type { StudyDashboard } from '../api/client'
import { estimateLabel, ProgressPanel } from './ProgressPanel'

afterEach(() => {
  cleanup()
})

function dashboard(overrides: Partial<StudyDashboard> = {}): StudyDashboard {
  return {
    learningDay: '2026-08-21',
    completedToday: 3,
    streakDays: 2,
    remaining: { review: 20, learning: 4, new: 6 },
    activity: [],
    nextDueAt: null,
    typicalReviewMs: null,
    ...overrides,
  }
}

describe('estimateLabel', () => {
  test('分単位に切り上げる', () => {
    // 30枚 × 8秒 = 240秒 = 4分ちょうど、31枚なら4分8秒で5分。
    expect(estimateLabel(30, 8_000)).toBe('約4分')
    expect(estimateLabel(31, 8_000)).toBe('約5分')
  })

  test('1分未満でも約1分と出す', () => {
    expect(estimateLabel(1, 3_000)).toBe('約1分')
  })

  test('1時間を超えたら時間と分で出す', () => {
    expect(estimateLabel(100, 60_000)).toBe('約1時間40分')
    expect(estimateLabel(120, 60_000)).toBe('約2時間')
  })

  test('目安が無いか残りが無ければ出さない', () => {
    expect(estimateLabel(30, null)).toBeNull()
    expect(estimateLabel(0, 8_000)).toBeNull()
  })
})

describe('ProgressPanel', () => {
  test('目安があれば残り枚数に添える', () => {
    render(<ProgressPanel progress={dashboard({ typicalReviewMs: 8_000 })} />)

    expect(screen.getByText('残り 30枚（約4分）')).toBeTruthy()
  })

  test('目安が無ければ枚数だけを出す', () => {
    render(<ProgressPanel progress={dashboard()} />)

    expect(screen.getByText('残り 30枚')).toBeTruthy()
  })
})
