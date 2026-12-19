// Prefer the published pair, including any adjustments made by the judges.
export function countedScores(athlete) {
  const published = athlete.counted?.trim();
  if (published && /\d/.test(published)) return published;
  const scores = athlete.waves.filter(w => w.counted && Number.isFinite(w.score))
    .map(w => w.score).sort((a, b) => b - a);
  return scores.slice(0, 2).map(n => n.toFixed(2)).join(' + ') || '–';
}

export function standings(athletes) {
  return [...athletes].sort((a, b) =>
    (a.place ?? Infinity) - (b.place ?? Infinity) || (b.total ?? -1) - (a.total ?? -1));
}
