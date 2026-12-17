// An unpublished vote can be a missing cell or a cell with no numeric value.
// A full panel without an official average is still provisional.
export function completePanel(judges) {
  return judges?.length >= 5 && judges.every(j => Number.isFinite(j.score));
}

export function createJudgeReader(load, cache, save) {
  const requests = new Map();
  return async function read(id, score) {
    const cached = cache.get(id);
    if (score != null && cached?.score === score && completePanel(cached.judges)) return cached.judges;
    const key = id + ':' + score;
    if (requests.has(key)) return requests.get(key);
    const request = load(id).then(judges => {
      if (score != null && completePanel(judges)) {
        cache.set(id, { score, judges });
        save();
      }
      return judges;
    }).finally(() => requests.delete(key));
    requests.set(key, request);
    return request;
  };
}

// Keep only the waves currently on screen. A corrected average needs a new
// judge panel, even if the wave identifier hasn't changed.
export function trackWaves(live, previous, panels) {
  const waves = new Map();
  const judges = {};
  for (const heat of live) for (const athlete of heat.athletes) for (const wave of athlete.waves) {
    if (!wave.id) continue;
    const { id, score } = wave;
    const last = previous.get(id);
    const active = heat.status === 'active';
    const same = last && last.score === score && last.active === active;
    waves.set(id, same ? last : { id, score, active });
    if (panels[id] && (same || last?.score == null)) judges[id] = panels[id];
  }
  return { waves, judges };
}

// Don't erase votes on an empty response or regress to a less complete
// snapshot while a wave is being scored.
export function acceptVotes(current, next) {
  const count = panel => panel?.filter(j => Number.isFinite(j.score)).length || 0;
  if (!next.length || count(next) < count(current)) return false;
  return JSON.stringify(current) !== JSON.stringify(next);
}

// The live scoreboard may render a placeholder before it adds a tooltip.
// Use a matching wave in the heat details only when its identity is unambiguous.
export function fillWaveIds(heat, details) {
  if (!heat.id || details?.id !== heat.id) return false;
  let changed = false;
  for (const athlete of heat.athletes) {
    const match = details.athletes.find(a => athlete.id ? a.id === athlete.id :
      athlete.singlet && a.singlet === athlete.singlet);
    if (!match) continue;
    for (const wave of athlete.waves) {
      if (wave.id || wave.n == null || wave.score != null) continue;
      const known = match.waves.find(w => w.n === wave.n && w.id);
      if (known) {
        wave.id = known.id;
        changed = true;
      }
    }
  }
  return changed;
}
