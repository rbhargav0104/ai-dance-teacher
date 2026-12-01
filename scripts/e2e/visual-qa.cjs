// Visual QA sweep: every studio page at desktop 1440x900 and iPhone 13, with real data
// (the licensed sample analysed by the real pipeline + one real attempt uploaded through the UI).
// Checks per page: no console errors, no horizontal overflow, main heading visible; library
// cards show the real poster frame. Screenshots go to [outdir] for a human to look at.
// Needs a READY stack on :3000, Playwright. Usage: node scripts/e2e/visual-qa.cjs [outdir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.status === 204 ? null : r.json(); };
  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const api = async (p) => j(await fetch(WEB + p, { headers: H }));
  const pid = (await j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: H, body: JSON.stringify({ sample_id: 'mixkit_girl_earphones_28306' }) }))).id;
  for (let i = 0; i < 180; i++) {
    const p = await api('/api/projects/' + pid);
    if (p.status === 'analyzed') break;
    if (p.status === 'failed') throw new Error('reference analysis failed');
    await new Promise((r) => setTimeout(r, 1000));
  }
  const failures = [];
  const errors = [];
  const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  async function open(ctxOpts, name) {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((t) => { if (!sessionStorage.getItem('adt.e2e.seeded')) { localStorage.setItem('adt.session.v1', t); sessionStorage.setItem('adt.e2e.seeded', '1'); } }, tok);
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && !/status of 401/.test(m.text()) && errors.push(name + ': ' + m.text()));
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    return { ctx, page };
  }
  const vis = (page, id) => page.locator(`[data-testid="${id}"]:visible`);

  // One real attempt, uploaded through the practice page.
  const d = await open({ viewport: { width: 1440, height: 900 } }, 'desktop');
  await d.page.goto(`${WEB}/studio/projects/${pid}/practice`);
  for (let i = 0; i < 10 && (await vis(d.page, 'attempt-file').count()) === 0; i++) {
    await vis(d.page, 'mode-upload').click();
    await d.page.waitForTimeout(500);
  }
  await vis(d.page, 'attempt-file').setInputFiles(path.join(ROOT, 'fixtures', 'attempts', 'girl_late_0_4s.mp4'));
  await vis(d.page, 'submit-file').click();
  await d.page.waitForURL(/\/studio\/practice\//, { timeout: 30000 });
  const aid = d.page.url().split('/').pop().split(/[?#]/)[0];
  for (let i = 0; i < 240; i++) {
    const a = await api('/api/practice-sessions/' + aid);
    if ((a.status === 'analyzed' && a.score) || a.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  const pages = [
    ['landing', '/'],
    ['studio', '/studio'],
    ['project', `/studio/projects/${pid}`],
    ['debug', `/studio/projects/${pid}/debug`],
    ['practice', `/studio/projects/${pid}/practice`],
    ['review', `/studio/practice/${aid}`],
  ];
  const m = await open({ ...devices['iPhone 13'] }, 'mobile');
  for (const [label, ctx] of [['desktop', d], ['mobile', m]]) {
    for (const [name, url] of pages) {
      const resp = await ctx.page.goto(WEB + url, { waitUntil: 'networkidle', timeout: 60000 }).catch((e) => ({ status: () => 'ERR ' + e.message }));
      await ctx.page.waitForTimeout(2500);
      const over = await ctx.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const h1 = await ctx.page.locator('h1:visible').first().textContent({ timeout: 10000 }).catch(() => null);
      check(resp && resp.status() === 200 && over <= 0 && !!h1, `${label} ${name}: HTTP ${resp && resp.status()}, overflow ${over}px, h1 "${(h1 || '').trim().slice(0, 50)}"`);
      if (name === 'studio') {
        const poster = vis(ctx.page, 'dance-card-poster').locator('img');
        await poster.first().waitFor({ timeout: 15000 }).catch(() => {});
        const ok = (await poster.count()) > 0 && (await poster.first().evaluate((img) => img.complete && img.naturalWidth > 0));
        check(ok, `${label} studio: library card shows the real poster frame`);
      }
      if (name === 'practice') {
        // The camera set-up card must fit its box: nothing clipped above or below (seen on phones).
        const fit = await vis(ctx.page, 'camera-recorder').first().evaluate((el) => {
          const overlay = el.querySelector('[data-testid="camera-on"]').closest('.absolute');
          const box = overlay.getBoundingClientRect();
          const parts = [...overlay.querySelectorAll('p, li, button')].map((n) => n.getBoundingClientRect()).filter((r) => r.height > 0);
          const top = Math.min(...parts.map((r) => r.top)), bottom = Math.max(...parts.map((r) => r.bottom));
          return { ok: top >= box.top - 1 && bottom <= box.bottom + 1, top: top - box.top, bottom: box.bottom - bottom };
        }).catch((e) => ({ ok: false, err: e.message }));
        check(fit.ok, `${label} practice: camera set-up card fits its box (${JSON.stringify(fit)})`);
      }
      try { await ctx.page.screenshot({ path: path.join(OUT, `${label}-${name}.png`), fullPage: true, timeout: 90000 }); }
      catch (e) { console.log(`note screenshot ${label}-${name} skipped: ${e.message.split('\n')[0]}`); }
    }
  }
  check(errors.length === 0, `no console errors (${errors.length})${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
  await browser.close();
  await fetch(WEB + '/api/me', { method: 'DELETE', headers: H }).catch(() => {});
  if (failures.length) { console.log(`VISUAL QA FAILED (${failures.length})`); process.exit(1); }
  console.log('VISUAL QA OK');
})().catch((e) => { console.error(e); process.exit(1); });
