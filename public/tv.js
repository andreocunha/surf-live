import { streamUrl } from './video.js';

const $ = selector => document.querySelector(selector);
let castSetup;

// Safari needs a synchronous user gesture. Don't wait for the LAN search.
export function openTvPicker(video, fallback) {
  if (typeof video?.webkitShowPlaybackTargetPicker === 'function') {
    try {
      video.webkitShowPlaybackTargetPicker();
      return;
    } catch { /* Let the user pick another route. */ }
  }
  fallback();
}

// Load the sender only when the picker is opened, and only on supported origins.
function googleCast() {
  if (!window.isSecureContext || !window.chrome) return Promise.resolve(null);
  if (!castSetup) castSetup = new Promise(resolve => {
    window.__onGCastApiAvailable = available => {
      if (!available || !window.cast?.framework) return resolve(null);
      const context = cast.framework.CastContext.getInstance();
      context.setOptions({
        receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
      });
      resolve(context);
    };
    const script = document.createElement('script');
    script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
    setTimeout(() => resolve(null), 6000);
  });
  return castSetup;
}

async function api(path, signal) {
  const res = await fetch('/api/tvs' + path, { method: 'POST', signal, headers: { 'X-Surf-TV': '1' } });
  if (res.status === 404) {
    // An older server can still be streaming the scores on the original port.
    if (!path && location.port === '3456') {
      const updated = new URL(location.href);
      updated.port = '3457';
      updated.hash = 'ver-na-tv';
      const state = await fetch(new URL('/api/state', updated), {
        signal: AbortSignal.timeout(1800), credentials: 'omit', redirect: 'error',
      }).then(r => r.ok && r.json()).catch(() => null);
      if (state?.wslVideo && !signal.aborted) {
        location.replace(updated);
        return [];
      }
    }
    throw new Error('Esta aba usa a versão antiga. No Mac, abra “Abrir Surf.command” na pasta do projeto e use a nova aba.');
  }
  if (res.status === 403) throw new Error('Abra o app pela rede local para buscar TVs Samsung.');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Não foi possível conectar à TV.');
  return data;
}

export function setupTv(current) {
  const dialog = $('#tvDlg');
  const refresh = $('#tvRefresh');
  const devices = $('#tvDevices');
  const native = $('#tvNative');
  const status = $('#tvMessage');
  const help = $('#tvHelp');
  let controller;
  let busy = false;
  let searching = false;
  let retryTimer;

  function message(text, kind = '') {
    status.textContent = text;
    status.dataset.kind = kind;
    status.hidden = !text;
  }

  function choice(list, name, hint, action) {
    const row = $('#tvChoice').content.firstElementChild.cloneNode(true);
    row.querySelector('span span').textContent = name;
    row.querySelector('small').textContent = hint;
    list.append(row);
    row.onclick = async () => {
      if (busy) return;
      const signal = controller.signal;
      busy = true;
      row.setAttribute('aria-busy', 'true');
      dialog.querySelectorAll('.tv-choice, #tvRefresh').forEach(b => { b.disabled = true; });
      message('');
      try {
        await action(signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error.name === 'NotAllowedError' || error === 'cancel') message('Seleção cancelada.');
        else message(error.message || 'Não foi possível conectar. Confira se a TV está ligada.', 'error');
      } finally {
        if (!signal.aborted) {
          busy = false;
          row.removeAttribute('aria-busy');
          dialog.querySelectorAll('.tv-choice').forEach(b => { b.disabled = false; });
          refresh.disabled = searching;
        }
      }
    };
  }

  async function nativeOptions({ video, wsl, title }, signal) {
    if (!video) return;
    if (video.webkitShowPlaybackTargetPicker) {
      choice(native, 'Escolher TV no AirPlay', 'Abrir a lista de aparelhos da Apple e smart TVs', () => {
        video.webkitShowPlaybackTargetPicker();
        dialog.close();
      });
      return;
    }
    const context = wsl && await googleCast();
    if (signal.aborted) return;
    if (context) {
      const session = context.getCurrentSession();
      if (session) {
        choice(native, session.getCastDevice().friendlyName, 'Parar transmissão do Google Cast', () => {
          context.endCurrentSession(true);
          dialog.close();
        });
      } else {
        choice(native, 'Google Cast', 'Escolher aparelho para reproduzir o vídeo', async () => {
          await context.requestSession();
          if (signal.aborted) return;
          const selected = context.getCurrentSession();
          if (!selected) return;
          const media = chrome.cast.media;
          const info = new media.MediaInfo(await streamUrl(wsl, signal), 'application/x-mpegURL');
          info.streamType = media.StreamType.LIVE;
          info.metadata = new media.GenericMediaMetadata();
          info.metadata.title = title;
          await selected.loadMedia(new media.LoadRequest(info));
          if (!signal.aborted) {
            video.pause();
            dialog.close();
          }
        });
      }
    } else if (video.remote?.prompt) {
      choice(native, 'Outros aparelhos', 'Abrir seletor de vídeo do navegador', async () => {
        await video.remote.prompt();
        dialog.close();
      });
    }
  }

  async function scan(retries = 5) {
    clearTimeout(retryTimer);
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const state = current();
    devices.replaceChildren();
    native.replaceChildren();
    busy = false;
    searching = true;
    refresh.disabled = true;
    refresh.hidden = state.localTv === false;
    message(refresh.hidden ? '' : 'Buscando TVs para exibir vídeo e notas…');
    if (state.video) nativeOptions(state, signal);
    else {
      // The launcher can open this dialog before the first score update builds the player.
      const observer = new MutationObserver(() => {
        const latest = current();
        if (latest.video) {
          observer.disconnect();
          nativeOptions(latest, signal);
        }
      });
      observer.observe($('#video'), { childList: true });
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    }
    if (state.localTv === false) {
      searching = false;
      help.open = true;
      return;
    }
    try {
      const found = await api('', signal);
      if (signal.aborted) return;
      const last = localStorage.getItem('lastSamsungTv');
      found.sort((a, b) => Number(b.id === last) - Number(a.id === last));
      const airplay = current().video?.webkitShowPlaybackTargetPicker;
      const mac = navigator.platform.startsWith('Mac');
      if (!busy) message(found.length || airplay ? '' : mac
        ? 'Para mostrar o vídeo e as notas, use Central de Controle → Espelhamento de Tela no Mac. Para enviar só o vídeo por AirPlay, abra o app no Safari.'
        : 'Para ver o vídeo e as notas juntos, use “Conectar pelo endereço”.');
      if (!found.length && !airplay && retries) {
        retryTimer = setTimeout(() => {
          if (dialog.open && !busy && !help.open && !signal.aborted) scan(retries - 1);
        }, 8000);
      }
      for (const tv of found) {
        choice(devices, tv.name, last === tv.id ? 'Conectado anteriormente' : 'Transmissão e notas', async () => {
          message('Confirme a conexão com “Surf ao vivo” na TV, se solicitado.');
          const query = new URLSearchParams({ id: tv.id, language: state.lang });
          await api('/open?' + query, signal);
          if (signal.aborted) return;
          localStorage.setItem('lastSamsungTv', tv.id);
          message('Pedido enviado. Se o navegador da TV não abrir, use o endereço abaixo.', 'success');
        });
      }
    } catch (error) {
      if (!signal.aborted && !busy) message(error.message, 'error');
    } finally {
      if (!signal.aborted) {
        searching = false;
        refresh.disabled = busy;
      }
    }
  }

  function showOptions() {
    updateShortcut();
    help.open = false;
    dialog.showModal();
    scan();
  }
  const tvButton = $('#tvBtn');
  const more = $('#tvMore');
  function updateShortcut() {
    const available = typeof current().video?.webkitShowPlaybackTargetPicker === 'function';
    more.hidden = !available;
    $('#tvIntro').textContent = current().localTv === false
      ? 'Abra o painel pelo endereço abaixo ou envie o vídeo pelo navegador se houver um aparelho disponível.'
      : available
      ? 'Clique em “Escolher TV no AirPlay” para ver os nomes das TVs disponíveis.'
      : 'Escolha um aparelho na mesma rede Wi-Fi para assistir à transmissão.';
    tvButton.title = available ? 'Escolher TV no AirPlay' : 'Ver na TV';
    if (available) tvButton.removeAttribute('aria-controls');
    else tvButton.setAttribute('aria-controls', 'tvDlg');
  }
  new MutationObserver(updateShortcut).observe($('#video'), { childList: true });
  updateShortcut();
  tvButton.onclick = () => openTvPicker(current().video, showOptions);
  more.onclick = showOptions;
  refresh.onclick = () => scan();
  $('#tvClose').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    clearTimeout(retryTimer);
    controller?.abort();
  });
  if (location.hash === '#ver-na-tv') {
    history.replaceState(null, '', location.pathname + location.search);
    if (typeof HTMLVideoElement.prototype.webkitShowPlaybackTargetPicker !== 'function') showOptions();
  }
  help.ontoggle = () => {
    if (!help.open) return;
    const { tvUrl, lang } = current();
    const url = new URL(tvUrl);
    url.searchParams.set('language', lang);
    $('#tvUrl').href = $('#tvUrl').textContent = url.href;
    $('#tvQr').src = '/api/tv-qr.svg?language=' + lang;
  };
}
