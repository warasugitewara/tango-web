import { onlineManager } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { OfflineNotice } from './OfflineNotice'

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
})

test('つながっているあいだは何も出さない', () => {
  onlineManager.setOnline(true)
  render(<OfflineNotice />)

  expect(screen.getByRole('status').textContent).toBe('')
})

test('オフラインになったら知らせ、戻ったら消す', () => {
  onlineManager.setOnline(true)
  render(<OfflineNotice />)

  act(() => onlineManager.setOnline(false))
  expect(screen.getByRole('status').textContent).toContain('オフラインです')

  act(() => onlineManager.setOnline(true))
  expect(screen.getByRole('status').textContent).toBe('')
})
