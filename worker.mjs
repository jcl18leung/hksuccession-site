import { handleSellerIntake } from './seller-intake-adapter.mjs';

const hostname = 'hksuccession.com';
const origin = 'https://' + hostname;

function ready(url, env) {
  return url.origin === origin && env.INTAKE_ENABLED === 'yes' &&
    env.INTAKE_ALLOWED_ORIGIN === origin && env.TURNSTILE_HOSTNAME === hostname &&
    Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY && env.NOTICE_VERSION) &&
    String(env.COMPOUND_INTAKE_SECRET || '').length >= 32;
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function handle(request, env, fetcher = fetch) {
  const url = new URL(request.url);
  if (url.pathname === '/api/intake-config') {
    if (request.method !== 'GET') return json({ enabled: false }, 405);
    return json(ready(url, env)
      ? { enabled: true, siteKey: env.TURNSTILE_SITE_KEY, noticeVersion: env.NOTICE_VERSION }
      : { enabled: false });
  }
  if (url.pathname === '/api/seller-intake') {
    if (!ready(url, env)) return json({ ok: false, code: 'intake_unavailable' }, 503);
    return handleSellerIntake(request, env, fetcher);
  }
  return env.ASSETS.fetch(request);
}

export default { fetch(request, env) { return handle(request, env); } };
