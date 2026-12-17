import type { StudyDashboard } from '../api/client'
import { toDateTimeLabel } from '../lib/format'

function totalRemaining(remaining: StudyDashboard['remaining']): number {
  return remaining.review + remaining.learning + remaining.new
}

/**
 * 残りを片付けるまでの目安。分単位に切り上げ、1分未満でも「約1分」と出す。
 * 目安が無い（評価が少ない）か残りが無ければ出さない。
 */
export function estimateLabel(
  remaining: number,
  typicalReviewMs: number | null,
): string | null {
  if (typicalReviewMs === null || remaining === 0) {
    return null
  }
  const minutes = Math.max(1, Math.ceil((remaining * typicalReviewMs) / 60_000))
  if (minutes < 60) {
    return `約${minutes}分`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `約${hours}時間` : `約${hours}時間${rest}分`
}

/** 活動量の濃さ。枚数そのものは読み上げ用のラベルで伝える。 */
function activityLevel(reviews: number): number {
  if (reviews === 0) {
    return 0
  }
  if (reviews < 5) {
    return 1
  }
  return reviews < 10 ? 2 : 3
}

export function ProgressPanel(props: { progress: StudyDashboard }) {
  const { progress } = props
  const remaining = totalRemaining(progress.remaining)
  const estimate = estimateLabel(remaining, progress.typicalReviewMs)

  return (
    <section className="progress-panel" aria-label="学習の進み具合">
      <p className="progress-figures">
        <span>今日 {progress.completedToday}枚</span>
        <span>連続 {progress.streakDays}日</span>
        <span>
          残り {remaining}枚{estimate === null ? null : `（${estimate}）`}
        </span>
      </p>
      <ul className="activity-row">
        {progress.activity.map((day) => (
          <li
            key={day.learningDay}
            className="activity-cell"
            aria-label={`${day.learningDay} ${day.reviews}枚`}
            data-level={activityLevel(day.reviews)}
          />
        ))}
      </ul>
      <p className="activity-note">
        {progress.nextDueAt === null
          ? '次の予定はありません。'
          : `次回 ${toDateTimeLabel(progress.nextDueAt)}`}
      </p>
    </section>
  )
}
