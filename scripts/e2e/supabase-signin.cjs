// Supabase sign-in browser check (Outcome 10: production identity in the browser).
// Runs the real web app + API with AUTH_MODE=supabase against scripts/e2e/auth_standin.py, a local
// stand-in that speaks Supabase Auth's HTTP API (see that file for why). supabase-js, the API's JWT
// verification and the private studio are the real ones.
//  - signed out: /studio shows only the sign-in screen and makes no studio API call (no local session);
//  - bad email / wrong code → clear messages; the emailed code signs in; /api/me says "supabase";
//  - a second account (phone, iPhone 13) signs in through the emailed LINK (PKCE): the URL is
//    cleaned, its library is empty and the first account's dance is 404 for it;
//  - a used link → "expired"; a link opened in a different browser → "only works in the browser…";
//  - a rejected access token is renewed once with the refresh token and the page still works;
//  - Sign out → sign-in screen, survives reload; a revoked session lands on the sign-in screen;
//  - "Delete all my data" → signed out with a notice, the sign-in account is gone (admin API 404);
//  - no console errors except the expected 401s, no horizontal overflow on the phone.
// Needs: web on :3000 + API (AUTH_MODE=supabase, SUPABASE_* from `auth_standin.py --print-env`)
// + the stand-in on :54321. Env: SUPABASE_SERVICE_ROLE_KEY. Usage: node scripts/e2e/supabase-signin.cjs [outdir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const AUTH = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const STORAGE_KEY = 'adt.supabase.v1';

const failures = [];
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mail(email) {
  for (let i = 0; i < 50; i++) {
    const r = await fetch(`${AUTH}/__outbox?email=${encodeURIComponent(email)}`);
    const m = await r.json();
    if (m) return m;
    await sleep(100);
  }
  throw new Error('no email for ' + email);
}

function watch(page, label) {
  const log = { errors: [], studioCalls: [], refreshes: 0, sessionPosts: 0 };
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Expected: 401 from the API when a test deliberately breaks a token, 4xx from the auth server
    // for the wrong code / reused link / revoked refresh token.
    if (/status of 40[0-4]/.test(t)) return;
    log.errors.push(`${label}: ${t}`);
  });
  page.on('pageerror', (e) => log.errors.push(`${label}: ${e.message}`));
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname === '/api/session') log.sessionPosts++;
    if (u.pathname.startsWith('/api/') && u.pathname !== '/api/health') log.studioCalls.push(u.pathname);
    if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token') log.refreshes++;
  });
  return log;
}

async function signInWithCode(page, email, { wrongFirst = false } = {}) {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a sign-in code' }).click();
  await page.getByRole('heading', { name: 'Check your email' }).waitFor();
  const m = await mail(email);
  if (wrongFirst) {
    const wrong = m.code === '000000' ? '111111' : '000000';
    await page.getByLabel('Code').fill(wrong);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const alert = page.locator('#signin-error');
    await alert.waitFor();
    check(/wrong or has expired/.test(await alert.innerText()), 'wrong code → "wrong or has expired"');
  }
  await page.getByLabel('Code').fill(m.code);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('account-email').waitFor({ timeout: 15000 });
}

async function apiAs(page, p, init = {}) {
  return page.evaluate(async ({ p, init, key }) => {
    const s = JSON.parse(localStorage.getItem(key) || 'null');
    const r = await fetch(p, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + (s ? s.access_token : '') } });
    return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
  }, { p, init, key: STORAGE_KEY });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const run = Date.now();
  const emailA = `dancer.a.${run}@example.test`;
  const emailB = `dancer.b.${run}@example.test`;
  const emailC = `dancer.c.${run}@example.test`;

  // ---- A: desktop, signs in with the code -------------------------------------------------
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await ctxA.newPage();
  const logA = watch(a, 'A');
  await a.goto(WEB + '/studio');
  await a.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 20000 });
  await sleep(500);
  check(logA.sessionPosts === 0, 'signed out: no local session is created');
  check(logA.studioCalls.length === 0, `signed out: no studio API call (${logA.studioCalls.join(', ') || 'none'})`);
  await a.screenshot({ path: path.join(OUT, 'signin-desktop.png') });

  await a.getByLabel('Email').fill('not-an-email');
  await a.getByRole('button', { name: 'Email me a sign-in code' }).click();
  check(/doesn't look right/.test(await a.locator('#signin-error').innerText()), 'bad email → "doesn\'t look right"');

  await signInWithCode(a, emailA, { wrongFirst: true });
  check((await a.getByTestId('account-email').innerText()) === emailA, 'signed in: account bar shows the email');
  await a.getByRole('heading', { name: 'Your dances' }).waitFor();
  const meA = await apiAs(a, '/api/me');
  check(meA.status === 200 && meA.body.auth_provider === 'supabase', `/api/me → supabase account (${meA.status})`);
  check(logA.sessionPosts === 0, 'still no local session after sign-in');
  await a.screenshot({ path: path.join(OUT, 'signed-in-desktop.png') });

  // A adds a dance (the licensed sample, through the real upload checks).
  const added = await apiAs(a, '/api/projects/sample', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sample_id: 'mixkit_girl_earphones_28306' }) });
  check(added.status === 201 || added.status === 200, `A added a dance (${added.status})`);
  const projectA = added.body && added.body.id;
  await a.reload();
  await a.getByRole('heading', { name: 'Your dances' }).waitFor();
  await a.getByText(added.body.title).first().waitFor({ timeout: 15000 });
  check(true, 'A sees the dance in the library after reload (session persisted)');

  // ---- token renewal: break the access token, keep the refresh token ----------------------
  await a.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key));
    s.access_token = s.access_token.slice(0, -4) + 'AAAA'; // bad signature, not expired locally
    localStorage.setItem(key, JSON.stringify(s));
  }, STORAGE_KEY);
  const refreshesBefore = logA.refreshes;
  await a.reload();
  await a.getByText(added.body.title).first().waitFor({ timeout: 15000 });
  check(logA.refreshes > refreshesBefore, `rejected token → renewed with the refresh token (${logA.refreshes - refreshesBefore} refresh)`);
  check(await a.getByTestId('account-email').isVisible(), 'still signed in after renewal');

  // ---- B: phone, signs in with the LINK ---------------------------------------------------
  const ctxB = await browser.newContext({ ...devices['iPhone 13'] });
  const b = await ctxB.newPage();
  const logB = watch(b, 'B');
  await b.goto(WEB + '/studio');
  await b.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 20000 });
  await b.screenshot({ path: path.join(OUT, 'signin-mobile.png'), fullPage: true });
  await b.getByLabel('Email').fill(emailB);
  await b.getByRole('button', { name: 'Email me a sign-in code' }).click();
  await b.getByRole('heading', { name: 'Check your email' }).waitFor();
  await b.screenshot({ path: path.join(OUT, 'code-mobile.png'), fullPage: true });
  const mailB = await mail(emailB);
  await b.goto(mailB.link);
  await b.getByTestId('account-email').waitFor({ timeout: 20000 });
  check(!new URL(b.url()).searchParams.has('code'), `link sign-in: URL cleaned (${new URL(b.url()).pathname}${new URL(b.url()).search})`);
  await b.getByRole('heading', { name: 'Your dances' }).waitFor();
  const listB = await apiAs(b, '/api/projects');
  check(listB.status === 200 && listB.body.projects.length === 0, `B's library is empty (${listB.body && listB.body.projects.length})`);
  const peek = await apiAs(b, `/api/projects/${projectA}`);
  check(peek.status === 404, `A's dance is 404 for B (${peek.status})`);
  const overflow = await b.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `phone: no horizontal overflow (${overflow}px)`);
  await b.screenshot({ path: path.join(OUT, 'signed-in-mobile.png'), fullPage: true });

  // ---- links: reused, and opened in another browser ---------------------------------------
  const ctxC = await browser.newContext();
  const c = await ctxC.newPage();
  const logC = watch(c, 'C');
  await c.goto(mailB.link); // already used by B
  const usedAlert = c.locator('#signin-error');
  await usedAlert.waitFor({ timeout: 20000 });
  check(/expired/.test(await usedAlert.innerText()), 'reused link → "expired"');

  const ctxD = await browser.newContext();
  const d = await ctxD.newPage();
  const logD = watch(d, 'D');
  await d.goto(WEB + '/studio');
  await d.getByLabel('Email').fill(emailC);
  await d.getByRole('button', { name: 'Email me a sign-in code' }).click();
  await d.getByRole('heading', { name: 'Check your email' }).waitFor();
  const mailC = await mail(emailC);
  const ctxE = await browser.newContext();
  const e = await ctxE.newPage();
  const logE = watch(e, 'E');
  await e.goto(mailC.link); // a browser that never asked: no PKCE verifier
  const otherAlert = e.locator('#signin-error');
  await otherAlert.waitFor({ timeout: 20000 });
  check(/only works in the browser where you asked/.test(await otherAlert.innerText()), 'link in another browser → explained, not signed in');
  check(!(await e.getByTestId('account-email').isVisible().catch(() => false)), 'other browser stays signed out');

  // ---- sign out, reload, sign back in; then a revoked session ------------------------------
  await a.getByRole('button', { name: 'Sign out' }).click();
  await a.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 10000 });
  await a.reload();
  await a.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 20000 });
  check((await a.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)) === null, 'sign out: no session left in storage, survives reload');
  await sleep(2100); // the stand-in, like Supabase, rate-limits repeated emails to one address
  await signInWithCode(a, emailA);
  await a.getByText(added.body.title).first().waitFor({ timeout: 15000 });
  check(true, 'signed back in: the same studio (the dance is still there)');
  await a.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key));
    s.access_token = s.access_token.slice(0, -4) + 'AAAA';
    s.refresh_token = 'revoked-' + s.refresh_token;
    localStorage.setItem(key, JSON.stringify(s));
  }, STORAGE_KEY);
  await a.reload();
  await a.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 20000 });
  check(true, 'revoked session → sign-in screen (no error page, no local session)');
  check(logA.sessionPosts === 0, 'A never created a local session');

  // ---- B deletes everything: data and the sign-in account ----------------------------------
  const meB = await apiAs(b, '/api/me');
  const userB = await b.evaluate((k) => JSON.parse(localStorage.getItem(k)).user.id, STORAGE_KEY);
  await b.getByTestId('delete-everything').scrollIntoViewIfNeeded();
  await b.getByTestId('delete-everything').click();
  await b.getByTestId('delete-everything-confirm').click();
  await b.getByRole('heading', { name: 'Sign in to dance' }).waitFor({ timeout: 15000 });
  check(/Everything in your studio was deleted/.test(await b.getByRole('status').last().innerText()), 'delete everything → signed out with a notice');
  if (SERVICE) {
    const r = await fetch(`${AUTH}/auth/v1/admin/users/${userB}`, { headers: { Authorization: 'Bearer ' + SERVICE, apikey: SERVICE } });
    check(r.status === 404, `B's sign-in account removed (admin lookup ${r.status})`);
  } else {
    console.log('skip account-removal check (no SUPABASE_SERVICE_ROLE_KEY)');
  }
  check(meB.status === 200, 'B was a real account before deletion');

  const errors = [...logA.errors, ...logB.errors, ...logC.errors, ...logD.errors, ...logE.errors];
  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await browser.close();
  if (failures.length) {
    console.error(`SUPABASE SIGN-IN CHECK FAILED (${failures.length})`);
    process.exit(1);
  }
  console.log('SUPABASE SIGN-IN CHECK OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
