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

/**
 * Skala nilai untuk grafik garis: sekitar empat interval "bulat" yang mencakup min..max, boleh negatif
 * (PDP) dan tidak dipaksa mulai dari nol. Nilai tunggal diberi ruang di atas dan bawah.
 */
export function valueScale(minimum: number, maximum: number) {
  let lo = Math.min(minimum, maximum),
    hi = Math.max(minimum, maximum);
  if (lo === hi) {
    const pad = Math.abs(lo) / 10 || 1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * magnitude).find((n) => n >= raw)!;
  const decimals = Math.max(0, -Math.floor(Math.log10(step)) + (Number.isInteger(step / magnitude) ? 0 : 1));
  const round = (n: number) => Number(n.toFixed(decimals)) || 0;
  const bottom = Math.floor(lo / step),
    top = Math.ceil(hi / step);
  return {
    minimum: round(bottom * step),
    maximum: round(top * step),
    ticks: Array.from({ length: top - bottom + 1 }, (_, i) => round((top - i) * step)),
  };
}
