// Mark just one maximum and one minimum, even when all five votes are equal.
export function discardedVotes(judges = []) {
  if (judges.length !== 5 || !judges.every(j => Number.isFinite(j.score))) return [];
  const scores = judges.map(j => j.score);
  const hi = scores.indexOf(Math.max(...scores));
  const lo = scores.indexOf(Math.min(...scores), hi === 0 ? 1 : 0);
  return [hi, lo];
}

// Keep deadlines outside the DOM so new snapshots and the official average
// cannot restart the countdown or bring back a panel that already closed.
export function createEvaluationTracker(onExpire) {
  const panels = new Map();
  let activeHeats = new Set();

  function votes(id, judges) {
    const panel = panels.get(String(id));
    if (!panel?.visible || panel.timer != null || !discardedVotes(judges).length) return;
    panel.timer = setTimeout(() => {
      panel.visible = false;
      onExpire(id);
    }, 6000);
  }

  function update(live = [], judges = {}) {
    const ids = new Set();
    const heats = new Set();
    for (const heat of live) {
      if (heat.status !== 'active') continue;
      heats.add(heat.id);
      for (const athlete of heat.athletes) for (const wave of athlete.waves) {
        if (!wave.id) continue;
        const id = String(wave.id);
        ids.add(id);
        // On first opening a heat, leave its completed waves in history.
        if (!panels.has(id)) panels.set(id, { visible: wave.score == null || activeHeats.has(heat.id) });
        votes(id, judges[id]);
      }
    }
    for (const [id, panel] of panels) {
      if (ids.has(id)) continue;
      clearTimeout(panel.timer);
      panels.delete(id);
    }
    activeHeats = heats;
  }

  function visible(wave) {
    return panels.get(String(wave.id))?.visible ?? (wave.score == null);
  }
  return { update, votes, visible };
}

export function voteStatus(judges, officialScore) {
  const count = judges.filter(j => Number.isFinite(j.score)).length;
  const size = Math.max(5, judges.length);
  if (Number.isFinite(officialScore)) return 'Nota oficial · ' + officialScore.toFixed(2);
  return count === size ? 'Aguardando nota oficial' : 'Em avaliação · ' + count + '/' + size;
}
