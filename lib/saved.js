// Only use the known event IDs from the Pipe Masters watch post. The disk
// cache can contain heats from other competitions configured on this server.
export function savedRounds(postId, heats) {
  if (postId !== '557335') return [];
  const events = [
    { id: '5116', gender: 'M', rounds: [] },
    { id: '5117', gender: 'F', rounds: [] },
  ];
  for (const { eventId, heat } of heats) {
    const event = events.find(e => e.id === eventId);
    if (!event || heat?.status !== 'over') continue;
    const match = /^(.+?)\s*-\s*Heat (\d+)$/i.exec(heat.name);
    const name = match?.[1] || heat.name || 'Resultados';
    let round = event.rounds.find(r => r.name === name);
    if (!round) {
      round = { id: 'saved-' + name, name, heats: [] };
      event.rounds.push(round);
    }
    round.heats.push({ ...heat, eventId, heatNumber: Number(match?.[2]) || null });
  }
  return events.filter(e => e.rounds.length);
}
