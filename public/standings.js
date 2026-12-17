// Include every published wave, including zeros. Don't estimate the official
// total from this average or use it to break a tie in the WSL standings.
export function waveAverage(waves) {
  const scored = waves.filter(w => Number.isFinite(w.score));
  if (!scored.length) return null;
  const cents = scored.reduce((sum, w) => sum + Math.round(w.score * 100), 0);
  return Math.round(cents / scored.length) / 100;
}

export function standings(athletes) {
  return [...athletes].sort((a, b) =>
    (a.place ?? Infinity) - (b.place ?? Infinity) || (b.total ?? -1) - (a.total ?? -1));
}
