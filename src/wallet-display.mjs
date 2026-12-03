// Show the settled balance. Tokens held for an unfinished reply are not yet spent.
export function walletDisplay({ credited, spent }) {
  const remaining = Math.max(0, credited - spent)
  const percent = credited > 0 ? (remaining / credited) * 100 : 0
  const percentText = percent > 99 && percent < 100 ? '>99%' : percent > 0 && percent < 1 ? '<1%' : Math.round(percent) + '%'
  return {
    remainingText: remaining.toLocaleString('zh-CN'),
    spentText: spent.toLocaleString('zh-CN'),
    percent,
    percentText,
  }
}
