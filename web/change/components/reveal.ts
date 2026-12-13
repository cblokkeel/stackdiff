import type { LineRange } from "../../../src/domain/comments"

export interface Revealed {
  readonly range: LineRange
  readonly jump: number
}

const sameRange = (range: LineRange, other: LineRange) =>
  range.side === other.side && range.start === other.start && range.end === other.end

export const nextReveal = (revealed: Revealed | null, reveal: LineRange | null, jump: number): Revealed | null => {
  if (reveal === null) return null
  if (revealed !== null && revealed.jump === jump && sameRange(reveal, revealed.range)) return null
  return { range: reveal, jump }
}
