/** Four equal integer intervals, rounded up to a readable count scale. */
export function countScale(maximum: number) {
  const raw = Math.max(1, Math.ceil(maximum / 4));
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  // Finer steps keep the top tick close to the data (110 → 120, not 200).
  const step = [1, 2, 2.5, 3, 4, 5, 6, 8, 10]
    .map((n) => n * magnitude)
    .find((n) => Number.isInteger(n) && n >= raw)!;
  return { maximum: step * 4, ticks: [4, 3, 2, 1, 0].map((n) => n * step) };
}
