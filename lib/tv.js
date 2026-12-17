import dgram from 'node:dgram';
import os from 'node:os';
import { isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import { Agent, WebSocket } from 'undici';

const targets = [
  'urn:samsung.com:device:RemoteControlReceiver:1',
  'urn:samsung.com:service:MultiScreenService:1',
  'urn:schemas-upnp-org:device:MediaRenderer:1',
  'urn:dial-multiscreen-org:service:dial:1',
];
const privateIP = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const localNetworks = () => Object.values(os.networkInterfaces()).flat()
  .filter(i => !i.internal && privateIP(i.address));

function sameNetwork(ip, { address, netmask }) {
  if (!privateIP(ip)) return false;
  const local = address.split('.');
  const mask = netmask.split('.');
  return ip.split('.').every((octet, i) => (octet & mask[i]) === (local[i] & mask[i]));
}

// TV control is for the locally served app only. Do not expose it through the public scores API.
export function localRequest(req, networks = localNetworks()) {
  const origin = req.headers.origin;
  const client = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  if (req.method !== 'POST' || req.headers['x-surf-tv'] !== '1' || !origin) return false;
  if (origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) return false;
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  return (loopback || networks.some(i => i.address === host)) &&
    (client === '::1' || client === '127.0.0.1' || networks.some(i => sameNetwork(client, i)));
}

function search(network) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const addresses = new Set();
    const timer = setTimeout(() => finish(), 2300);
    function finish(error) {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve([...addresses]);
    }
    socket.once('error', finish);
    socket.on('message', (packet, peer) => {
      if (addresses.size >= 32 || peer.address === network.address || !sameNetwork(peer.address, network)) return;
      const headers = packet.toString();
      if (/^HTTP\/1\.1 200\b/i.test(headers) && targets.some(t => headers.toLowerCase().includes(t.toLowerCase()))) {
        addresses.add(peer.address);
      }
    });
    socket.bind(0, network.address, () => {
      for (const target of targets) {
        const request = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900',
          'MAN: "ssdp:discover"', 'MX: 2', 'ST: ' + target, '', ''].join('\r\n');
        socket.send(request, 1900, '239.255.255.250');
      }
    });
  });
}

// Ignore LOCATION headers. Only query the responding device on the Samsung API port.
export async function identifyTv(ip, localAddress) {
  const res = await fetch(`http://${ip}:8001/api/v2/`, { redirect: 'error', signal: AbortSignal.timeout(1800) });
  if (!res.ok) return null;
  const { device, name, id } = await res.json();
  if (!device || !/samsung/i.test(device.type || device.manufacturer || '') || !/tv/i.test(device.type || '')) return null;
  const deviceId = createHash('sha256').update(String(device.duid || id || ip)).digest('hex').slice(0, 24);
  return { id: deviceId, name: String(name || device.name || device.modelName || 'Samsung TV').slice(0, 80),
    ip, localAddress, secure: String(device.TokenAuthSupport) !== 'false' };
}

export async function discover(networks = localNetworks(), probe = search) {
  const results = await Promise.allSettled(networks.map(async network => {
    const peers = await probe(network);
    return Promise.all(peers.filter(ip => sameNetwork(ip, network) && ip !== network.address)
      .map(ip => identifyTv(ip, network.address).catch(() => null)));
  }));
  const successes = results.filter(r => r.status === 'fulfilled');
  if (!successes.length) throw new Error('Rede local indisponível');
  const devices = successes.flatMap(r => r.value).filter(Boolean);
  return [...new Map(devices.map(d => [d.id, d])).values()];
}

export function launchBrowser(socket, url, signal) {
  return new Promise((resolve, reject) => {
    let sent = false;
    let timer = setTimeout(() => finish('A TV não respondeu. Tente novamente.'), 30000);
    const cancel = () => finish('Conexão cancelada.');
    function finish(error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
      if (error) reject(new Error(error));
      else resolve();
    }
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    socket.onerror = socket.onclose = () => finish('Não foi possível conectar à TV.');
    socket.onmessage = ({ data }) => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message.event === 'ms.channel.unauthorized') return finish('A TV recusou a conexão.');
      if (message.event === 'ms.channel.timeOut') return finish('O tempo para aceitar na TV terminou.');
      if (message.event === 'ms.error') return finish('A TV não aceitou o comando.');
      if (sent || message.event !== 'ms.channel.connect') return;
      sent = true;
      socket.send(JSON.stringify({ method: 'ms.channel.emit', params: {
        event: 'ed.apps.launch', to: 'host',
        data: { appId: 'org.tizen.browser', action_type: 'NATIVE_LAUNCH', metaTag: url },
      } }));
      // Allow the TV to consume the frame. The handshake alone doesn't prove playback.
      clearTimeout(timer);
      timer = setTimeout(() => finish(), 500);
    };
  });
}

async function sendToTv(tv, url, signal) {
  const endpoint = new URL(`${tv.secure ? 'wss' : 'ws'}://${tv.ip}:${tv.secure ? 8002 : 8001}/api/v2/channels/samsung.remote.control`);
  endpoint.searchParams.set('name', Buffer.from('Surf ao vivo').toString('base64'));
  // Tizen issues its own certificate. Scope this dispatcher to this single TV socket.
  const dispatcher = new Agent({ connect: { rejectUnauthorized: false, timeout: 5000 } });
  try {
    await launchBrowser(new WebSocket(endpoint, { dispatcher }), url, signal);
  } finally {
    await dispatcher.destroy();
  }
}

export function tvService(port, find = discover, send = sendToTv) {
  let devices = [];
  let lastScan = 0;
  let scanning;
  return {
    async list() {
      if (Date.now() - lastScan > 3000) {
        scanning ??= find().then(found => {
          devices = found;
          lastScan = Date.now();
        }).finally(() => { scanning = null; });
        await scanning;
      }
      return devices.map(({ id, name }) => ({ id, name }));
    },
    async open(id, language, signal) {
      const tv = devices.find(d => d.id === id);
      if (!tv || Date.now() - lastScan > 120000) throw new Error('Busque os aparelhos novamente.');
      const url = new URL(`http://${tv.localAddress}:${port}/tv`);
      url.searchParams.set('language', language === 'en' ? 'en' : 'pt');
      await send(tv, url.href, signal);
    },
  };
}
