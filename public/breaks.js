// Read only explicit in-band break markers. A discontinuity can also be a
// camera/encoder change, so it is never enough to trigger a switch.
export function breakState(playlist) {
  let active = null;
  let after = 0;
  for (const line of playlist.split(/\r?\n/)) {
    if (/^#EXT-X-CUE-OUT(?:-CONT)?(?:$|:)/.test(line) ||
        /^#EXT-X-DATERANGE:.*\bSCTE35-OUT=/.test(line)) {
      active = true;
    }
    if (/^#EXT-X-CUE-IN(?:$|:)/.test(line) ||
        /^#EXT-X-DATERANGE:.*\bSCTE35-IN=/.test(line)) {
      active = false;
      after = 0;
    }
    if (active === false && line.startsWith('#EXTINF:')) after++;
  }
  // Allow the normal three-fragment live startup window to clear the ad.
  return active === false && after < 3 ? null : active;
}

// During an English cutaway only the PT text playlist is checked. Never
// download a second video or infer a return time from an unmarked playlist.
export function monitorPlaylist(url, report) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  async function check() {
    try {
      const response = await fetch(url, { cache: 'no-store', signal });
      if (!response.ok) return;
      const body = await response.text();
      if (signal.aborted || !body.startsWith('#EXTM3U')) return;
      // Native HLS starts from a master playlist. Follow one video variant.
      const variant = body.match(/^#EXT-X-STREAM-INF:.*\r?\n([^#\s]+)/m);
      if (variant) {
        const next = new URL(variant[1], response.url || url);
        if (next.protocol === 'https:') url = next.href;
      } else if (body.includes('#EXTINF:')) {
        report(breakState(body), url);
      }
    } catch {
      // A failed check says nothing about the broadcast. Keep playing.
    } finally {
      if (!signal.aborted) timer = setTimeout(check, 4000);
    }
  }
  check();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
