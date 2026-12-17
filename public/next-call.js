export function countdownParts(at, now) {
  const remaining = Math.max(0, Math.ceil((Date.parse(at) - now) / 1000));
  if (!Number.isFinite(remaining)) return null;
  return { hours: String(Math.floor(remaining / 3600)).padStart(2, '0'),
    minutes: String(Math.floor(remaining / 60) % 60).padStart(2, '0'),
    seconds: String(remaining % 60).padStart(2, '0'), reached: remaining === 0 };
}

export function setupNextCall() {
  const panel = document.querySelector('#nextCall');
  const info = document.querySelector('#nextCallInfo');
  const clock = document.querySelector('#nextCallClock');
  const source = document.querySelector('#nextCallSource');
  const units = ['hours', 'minutes', 'seconds'].map(unit => document.querySelector('#nextCall-' + unit));
  let value;
  let reference = Date.now();
  let received = performance.now();

  function tick() {
    if (!value) return;
    const now = reference + performance.now() - received;
    const stale = !value.checkedAt || now - Date.parse(value.checkedAt) > 120000;
    panel.dataset.state = stale || value.error ? 'pending' : 'ready';
    const parts = value.nextCall && countdownParts(value.nextCall.at, now);
    clock.hidden = !parts || stale || parts.reached;
    if (parts) units.forEach((element, i) => { element.textContent = parts[['hours', 'minutes', 'seconds'][i]]; });
    if (stale) info.textContent = 'Aguardando atualização da WSL.';
    else if (!parts) info.textContent = value.error ? 'Não foi possível consultar a WSL. Tentando novamente…'
      : 'Horário ainda não publicado para este evento.';
    else if (parts.reached) info.textContent = 'Horário da chamada chegou. Aguardando atualização da WSL.';
    else {
      const at = new Date(value.nextCall.at);
      const local = new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
      }).format(at);
      info.textContent = local + (value.error ? ' · Aguardando confirmação da WSL' : ' · Horário local');
    }
    source.href = value.nextCall?.source || 'https://www.worldsurfleague.com/';
  }

  function update(data) {
    // Reject malformed clock data instead of displaying an invented countdown.
    if (!Number.isFinite(Date.parse(data.serverTime))) return;
    value = data;
    reference = Date.parse(data.serverTime);
    received = performance.now();
    tick();
  }

  fetch('/api/next-call', { cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!value) update(data);
  }).catch(() => {
    if (!value) info.textContent = 'Próxima chamada indisponível. Se acabou de atualizar o app, reinicie o servidor.';
  });
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);
  return update;
}
