// Not deployed. Boots the REAL Petali Cloud backend (against TEST_DATABASE_URL), seeds one account with a computer and some synchronised data,
// and serves the REAL web app files on the same origin, so a headless browser can walk every Petali ID screen with real payloads.
//   cd cloud && TEST_DATABASE_URL=... npx tsx ../id-dev/tools/audit-server.ts [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestEnv } from '../../cloud/test/helpers';

const port = Number(process.argv[2] || 8099);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../id');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

async function main() {
  const origin = `http://127.0.0.1:${port}`;
  const env = await createTestEnv({ WEB_ALLOWED_ORIGINS: origin, WEB_COOKIE_SECURE: 'false' });
  const a = await env.register('audit@example.com', 'correct horse battery staple', { displayName: 'Audit User' });
  const t = a.tokens.accessToken;
  const iso = new Date().toISOString();
  for (const [name, hw] of [['Desk PC', { cpu: 'Test CPU', threads: 16, ramGb: 32 }], ['Laptop', { cpu: 'Mobile CPU', threads: 8, ramGb: 16 }]] as const) {
    const reg = await env.call('POST', '/v1/sync/devices/register', { token: t, body: { clientDeviceId: randomUUID(), name, platform: 'win32', appVersion: '1.6.0', hardware: hw } });
    if (reg.status !== 200) throw new Error('device register failed ' + reg.text);
    const d = { id: reg.json.device.id as string, epoch: reg.json.device.epoch as number };
    const day = iso.slice(0, 10);
    await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: d.id, epoch: d.epoch, ops: [
      { kind: 'setting', key: 'ui.lang', scope: 'account', clientUpdatedAt: iso, data: 'en' },
      { kind: 'rollup', key: iso.slice(0, 7), scope: 'device', clientUpdatedAt: iso, data: { version: 1, days: { [day]: { activeMs: 5 * 3600_000, sessions: 3 } } } }] } });
  }
  // a second session so the "other sign-ins" list has content
  await env.call('POST', '/v1/auth/login', { body: { email: a.email, password: a.password } });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', origin);
    if (url.pathname.startsWith('/id/api/')) {   // same-origin proxy, exactly like the production site (Netlify) does
      const target = env.base + url.pathname.slice('/id/api'.length) + url.search;
      const body = ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : await new Promise<Buffer>((r) => { const c: Buffer[] = []; req.on('data', (x) => c.push(x)); req.on('end', () => r(Buffer.concat(c))); });
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
      const up = await fetch(target, { method: req.method, headers, ...(body ? { body } : {}), redirect: 'manual' });
      const out: Record<string, string | string[]> = {};
      up.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length', 'set-cookie'].includes(k)) out[k] = v; });
      const sc = (up.headers as any).getSetCookie?.() as string[] | undefined; if (sc?.length) out['set-cookie'] = sc;
      res.writeHead(up.status, out); res.end(Buffer.from(await up.arrayBuffer())); return;
    }
    let rel = url.pathname.replace(/^\/id\/?/, '');
    let file = path.join(ROOT, rel);
    if (!url.pathname.startsWith('/id') || !file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html');   // SPA fallback
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(file));
  });
  server.listen(port, '127.0.0.1', () => console.log(`READY ${origin}/id/ email=${a.email} password=${a.password} petaliId=${a.user.petaliId}`));
  process.on('SIGTERM', async () => { server.close(); await env.close(); process.exit(0); });
}
main().catch((e) => { console.error(e); process.exit(1); });
