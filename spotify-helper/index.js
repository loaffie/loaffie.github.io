// loaf's song card: tells loaffie.github.io what's playing on spotify (deployed from github).
// secrets (set in cloudflare, never in this code): SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
// kv binding: SONG
const SITE = 'https://loaffie.github.io';
const SCOPES = 'user-read-currently-playing user-read-recently-played user-top-read';
let access = { tok: null, exp: 0 }, last = { at: 0, o: null }, top = { at: 0, o: null };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), cb = url.origin + '/callback';
    if (url.pathname === '/login') {
      // only open while there is no link yet, or the saved link lacks a newer permission
      if (await env.SONG.get('refresh') && (await env.SONG.get('scope')) === SCOPES) return text('already set up', 403);
      const state = crypto.randomUUID();
      await env.SONG.put('state:' + state, '1', { expirationTtl: 600 });
      const q = new URLSearchParams({ client_id: env.SPOTIFY_CLIENT_ID, response_type: 'code', redirect_uri: cb, scope: SCOPES, state });
      return Response.redirect('https://accounts.spotify.com/authorize?' + q, 302);
    }
    if (url.pathname === '/callback') {
      const state = url.searchParams.get('state') || '', code = url.searchParams.get('code');
      if (!code || !(await env.SONG.get('state:' + state))) return text('that link expired, open /login again', 400);
      await env.SONG.delete('state:' + state);
      const t = await token(env, { grant_type: 'authorization_code', code, redirect_uri: cb });
      if (!t.refresh_token) return text('spotify said no, try /login again', 400);
      const who = await me(t.access_token);
      if (!who) return text('spotify said no, try /login again', 400);
      // re-linking: only the same spotify account that is already linked may replace the link
      if (await env.SONG.get('refresh')) {
        let owner = await env.SONG.get('owner');
        if (!owner) { const o = await spotify(env, '/me'); owner = o && o.id; }
        if (!owner || owner !== who) return text('already set up', 403);
      }
      await env.SONG.put('refresh', t.refresh_token);
      await env.SONG.put('owner', who);
      await env.SONG.put('scope', SCOPES);
      access = { tok: null, exp: 0 }; top = { at: 0, o: null };
      return text('all set! you can close this tab.');
    }
    if (url.pathname === '/now') {
      if (!last.o || Date.now() - last.at > 5000) last = { at: Date.now(), o: await now(env) };
      return json(last.o);
    }
    if (url.pathname === '/top') {
      if (!top.o || Date.now() - top.at > 600000) {
        const r = await spotify(env, '/me/top/tracks?time_range=short_term&limit=5');
        const o = r && r.items ? r.items.map(pick) : null;
        if (o) top = { at: Date.now(), o }; else if (!top.o) return json([]);
      }
      return json(top.o);
    }
    if (url.pathname === '/visit') {
      // a plain visitor count: one number, nothing about who visited
      let n = +(await env.SONG.get('visits')) || 0;
      if (req.method === 'POST') { n += 1; await env.SONG.put('visits', String(n)); }
      return json({ visits: n });
    }
    return text('nothing here', 404);
  }
};

async function now(env) {
  const c = await spotify(env, '/me/player/currently-playing');
  if (c && c.item && c.item.type === 'track')
    return { playing: c.is_playing, ...pick(c.item), progress: c.progress_ms, duration: c.item.duration_ms };
  const r = await spotify(env, '/me/player/recently-played?limit=1');
  const t = r && r.items && r.items[0];
  return t ? { playing: false, ...pick(t.track) } : {};
}

function pick(t) {
  if (!t) return {};
  const im = (t.album && t.album.images) || [];
  return { name: t.name, artists: (t.artists || []).map(a => a.name).join(', '),
    url: t.external_urls && t.external_urls.spotify, art: (im[1] || im[0] || {}).url };
}

async function me(tok) {
  const r = await fetch('https://api.spotify.com/v1/me', { headers: { Authorization: 'Bearer ' + tok } });
  return r.status === 200 ? (await r.json()).id : null;
}

async function spotify(env, path) {
  if (!access.tok || Date.now() > access.exp) {
    const r = await env.SONG.get('refresh');
    if (!r) return null;
    const t = await token(env, { grant_type: 'refresh_token', refresh_token: r });
    if (!t.access_token) return null;
    if (t.refresh_token && t.refresh_token !== r) await env.SONG.put('refresh', t.refresh_token);
    access = { tok: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
  }
  const res = await fetch('https://api.spotify.com/v1' + path, { headers: { Authorization: 'Bearer ' + access.tok } });
  if (res.status === 401 || res.status === 403) access.tok = null;
  return res.status === 200 ? res.json() : null;
}

async function token(env, body) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + btoa(env.SPOTIFY_CLIENT_ID + ':' + env.SPOTIFY_CLIENT_SECRET) },
    body: new URLSearchParams(body) });
  return r.json().catch(() => ({}));
}

const json = o => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': SITE, 'Cache-Control': 'no-store' } });
const text = (s, status = 200) => new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
