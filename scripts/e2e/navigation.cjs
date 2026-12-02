// Back/forward stale-state audit. Next keeps earlier pages mounted but hidden (cacheComponents),
// so a page you come back to with the browser's Back/Forward buttons — or through an in-app link
// — still has the React state it had when you left. This walks the studio with client-side
// navigation only (one page load per context) and checks every page shows what the API says *now*:
//  - dance A → library → dance B shows B, never A; Back/Forward flip between them correctly;
//  - a real attempt uploaded on the practice page → review; Back → practice page is clean (no
//    upload progress, picker reset) and lists the new attempt with its stored score; the library
//    and its progress totals count it;
//  - attempt deleted on its review page → practice list drops it; Back → "This attempt isn't here",
//    no score card, no video;
//  - dance deleted on its page → library without it; Back → "This dance isn't here", no title,
//    no video; Forward → library still without it; the library's delete notice doesn't follow you
//    around once you've been elsewhere;
//  - practice ?section= from a link, then Back to the plain practice page → full dance again;
//  - desktop 1440x900 and iPhone 13, no console errors.
// Needs a READY stack on :3000 and Playwright. Usage: node scripts/e2e/navigation.cjs [outdir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');
const ATTEMPTS = path.join(ROOT, 'fixtures', 'attempts');

const failures = [];
const errors = [];
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.status === 204 ? null : r.json(); };

async function newStudio() {
  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const api = async (p) => j(await fetch(WEB + p, { headers: H }));
  const status = async (p) => (await fetch(WEB + p, { headers: H })).status;
  const addSample = async (sample_id) =>
    j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: H, body: JSON.stringify({ sample_id }) }));
  const waitProject = async (pid) => {
    for (let i = 0; i < 240; i++) {
      const p = await api('/api/projects/' + pid);
      if (p.status === 'analyzed') return p;
      if (p.status === 'failed') throw new Error('reference analysis failed');
      await sleep(1000);
    }
    throw new Error('reference analysis timed out');
  };
  const waitAttempt = async (id) => {
    for (let i = 0; i < 240; i++) {
      const a = await api('/api/practice-sessions/' + id);
      if ((a.status === 'analyzed' && (a.score || i > 30)) || a.status === 'failed') return a;
      await sleep(1000);
    }
    throw new Error('attempt analysis timed out');
  };
  return { tok, api, status, addSample, waitProject, waitAttempt };
}

// Only what's visible counts: hidden (kept) pages are still in the DOM.
const vis = (page, sel) => page.locator(`${sel}:visible`);
const tid = (page, id) => vis(page, `[data-testid="${id}"]`);
const h1 = async (page) => {
  const l = vis(page, 'h1');
  await l.first().waitFor({ timeout: 20000 });
  return (await l.allInnerTexts()).map((s) => s.trim());
};
const panelTitle = (page, text) => page.getByText(text, { exact: true }).locator('visible=true');
const settle = (page) => page.waitForTimeout(1500);

async function run(browser, ctxOpts, name, samples) {
  const s = await newStudio();
  const A = await s.addSample('mixkit_girl_earphones_28306');
  // Three real samples: A is practised, B is deleted on its page, C from its library card.
  const B = await s.addSample('mixkit_boy_funny_28289');
  const C = samples.some((x) => x.id === 'pexels_man_dancing_7571381') ? await s.addSample('pexels_man_dancing_7571381') : null;
  await s.waitProject(A.id);
  await s.waitProject(B.id);
  const sectionsA = (await s.api(`/api/projects/${A.id}/segments`)).sections;

  const ctx = await browser.newContext(ctxOpts);
  await ctx.addInitScript((t) => { if (!sessionStorage.getItem('adt.e2e.seeded')) { localStorage.setItem('adt.session.v1', t); sessionStorage.setItem('adt.e2e.seeded', '1'); } }, s.tok);
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && !/status of 40[14]/.test(m.text()) && errors.push(name + ': ' + m.text()));
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  let loads = 0;
  page.on('load', () => { loads += 1; });
  const shot = (f) => page.screenshot({ path: path.join(OUT, `nav-${name}-${f}.png`) }).catch(() => {});
  const openCard = async (title) => {
    const card = page.getByRole('link', { name: `Open ${title}` }).locator('visible=true');
    await card.first().waitFor({ timeout: 20000 });
    await card.first().click();
  };
  const toLibrary = async () => {
    // Every studio page has a link back to the library ("All dances" / brand); use the visible one.
    // Practice/review pages link to their dance, the dance page links to the library.
    if ((await vis(page, 'a[href="/studio"]').count()) === 0) {
      await vis(page, 'a[href^="/studio/projects/"]:not([href*="/practice"]):not([href*="/debug"])').first().click();
      await page.waitForURL(/\/studio\/projects\/[^/?]+$/, { timeout: 15000 });
    }
    await vis(page, 'a[href="/studio"]').first().click();
    await page.waitForURL(/\/studio(\?|$)/, { timeout: 15000 });
  };
  const hist = async (dir, re) => {
    // Wait for each history step to land before the next one (fast steps can be coalesced).
    await (dir === 'back' ? page.goBack({ waitUntil: 'commit' }) : page.goForward({ waitUntil: 'commit' }));
    await page.waitForURL(re, { timeout: 15000, waitUntil: 'commit' });
    await page.waitForTimeout(300);
  };
  const expectTitle = async (want, other, what) => {
    let got = [];
    for (let i = 0; i < 20; i++) {
      got = await h1(page);
      if (got.includes(want) && !got.includes(other)) break;
      await sleep(250);
    }
    check(got.includes(want) && !got.includes(other), `${name}: ${what} shows "${want}" only (visible h1: ${JSON.stringify(got)})`);
  };

  await page.goto(`${WEB}/studio`);
  const firstLoads = loads;

  // ---- 1. Dance A → library → dance B → Back/Forward ------------------------------------------
  await openCard(A.title);
  await page.waitForURL(new RegExp(`/studio/projects/${A.id}$`), { timeout: 15000 });
  await expectTitle(A.title, B.title, 'dance A page');
  await toLibrary();
  await openCard(B.title);
  await page.waitForURL(new RegExp(`/studio/projects/${B.id}$`), { timeout: 15000 });
  await expectTitle(B.title, A.title, 'dance B page after A');
  await hist('back', /\/studio$/);
  await hist('back', new RegExp(`/studio/projects/${A.id}$`));
  await expectTitle(A.title, B.title, 'Back ×2 → dance A');
  await hist('forward', /\/studio$/);
  await hist('forward', new RegExp(`/studio/projects/${B.id}$`));
  await expectTitle(B.title, A.title, 'Forward ×2 → dance B');

  // ---- 2. Practice A: upload a real attempt → review → Back → clean practice page ------------
  await hist('back', /\/studio$/);
  await hist('back', new RegExp(`/studio/projects/${A.id}$`));
  await vis(page, `a[href="/studio/projects/${A.id}/practice"]`).first().click();
  await page.waitForURL(/\/practice$/, { timeout: 15000 });
  for (let i = 0; i < 10 && (await tid(page, 'attempt-file').count()) === 0; i++) {
    await tid(page, 'mode-upload').click();
    await page.waitForTimeout(500);
  }
  await tid(page, 'attempt-file').setInputFiles(path.join(ATTEMPTS, 'girl_good.mp4'));
  await tid(page, 'submit-file').click();
  await page.waitForURL(/\/studio\/practice\/[^/]+$/, { timeout: 60000 });
  const att = page.url().split('/').pop().split(/[?#]/)[0];
  const a = await s.waitAttempt(att);
  check(a.status === 'analyzed' && a.scored, `${name}: real attempt analysed and scored (${a.score && a.score.overall})`);
  const overall = Math.round(a.score.overall);
  await tid(page, 'score-overall').waitFor({ timeout: 60000 });
  check((await tid(page, 'score-overall').innerText()).includes(String(overall)), `${name}: review shows the stored score ${overall}`);

  await hist('back', new RegExp(`/studio/projects/${A.id}/practice$`));
  await settle(page);
  check((await tid(page, 'attempt-progress').count()) === 0, `${name}: Back → practice page shows no upload in progress`);
  check((await tid(page, 'take-preview').count()) === 0, `${name}: Back → no leftover take preview`);
  const fileInput = tid(page, 'attempt-file');
  const leftover = (await fileInput.count()) ? await fileInput.evaluate((el) => el.files.length) : 0;
  check(leftover === 0, `${name}: Back → file picker is empty (${leftover} file(s))`);
  const list = tid(page, 'attempt-list');
  await list.waitFor({ timeout: 20000 });
  let listed = false;
  for (let i = 0; i < 20 && !listed; i++) {
    listed = (await list.locator(`a[href="/studio/practice/${att}"]`).count()) > 0
      && (await list.innerText()).includes(String(overall));
    if (!listed) await sleep(500);
  }
  check(listed, `${name}: Back → practice history lists the new attempt with score ${overall}`);

  // Library counts it (the library was mounted before the attempt existed).
  await toLibrary();
  const prog = await s.api('/api/progress');
  const attemptsShown = async () => {
    const dd = tid(page, 'progress-totals').locator('div', { hasText: 'Practice attempts' }).locator('dd');
    return (await dd.count()) ? (await dd.first().innerText()).trim() : null;
  };
  let shown = null;
  for (let i = 0; i < 20 && shown !== String(prog.totals.attempts); i++) { shown = await attemptsShown(); if (shown !== String(prog.totals.attempts)) await sleep(500); }
  check(prog.totals.attempts === 1 && shown === '1', `${name}: library totals count the new attempt (API ${prog.totals.attempts}, UI ${shown})`);
  await shot('library-after-attempt');

  // ---- 3. Delete the attempt on its review page → Back shows it's gone -----------------------
  await hist('back', new RegExp(`/studio/projects/${A.id}$`));
  await hist('forward', /\/studio$/);
  await hist('back', new RegExp(`/studio/projects/${A.id}$`));
  await hist('back', new RegExp(`/studio/projects/${A.id}/practice$`));
  // (Opening the library from the practice page dropped the review from Forward history.)
  await tid(page, 'attempt-list').locator(`a[href="/studio/practice/${att}"]`).first().click();
  await page.waitForURL(new RegExp(`/studio/practice/${att}$`), { timeout: 15000 });
  await tid(page, 'score-overall').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Delete this attempt' }).locator('visible=true').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).locator('visible=true').click();
  await page.waitForURL(new RegExp(`/studio/projects/${A.id}/practice`), { timeout: 15000 });
  check((await s.status(`/api/practice-sessions/${att}`)) === 404, `${name}: attempt deleted in the API`);
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) {
    gone = (await vis(page, `a[href="/studio/practice/${att}"]`).count()) === 0;
    if (!gone) await sleep(500);
  }
  check(gone, `${name}: practice history no longer lists the deleted attempt`);
  await hist('back', new RegExp(`/studio/practice/${att}$`));
  let missing = false;
  for (let i = 0; i < 20 && !missing; i++) {
    missing = (await panelTitle(page, "This attempt isn't here").count()) > 0;
    if (!missing) await sleep(500);
  }
  check(missing, `${name}: Back to the deleted attempt → "This attempt isn't here"`);
  check((await tid(page, 'score-card').count()) === 0 && (await tid(page, 'score-overall').count()) === 0, `${name}: … and no score card`);
  check((await vis(page, 'video').count()) === 0, `${name}: … and no video`);
  check((await page.getByRole('button', { name: /Delete this attempt|^Delete$/ }).locator('visible=true').count()) === 0, `${name}: … and no delete prompt left over`);
  await shot('deleted-attempt');
  await hist('forward', new RegExp(`/studio/projects/${A.id}/practice`));

  // ---- 4. Learn Mode's "practise this section" link (?section=), then Back -------------------
  if (sectionsA.length > 1) {
    await hist('back', new RegExp(`/studio/practice/${att}$`));
    await hist('back', new RegExp(`/studio/projects/${A.id}/practice$`));
    await hist('back', new RegExp(`/studio/projects/${A.id}$`));
    const link = vis(page, `a[href*="/studio/projects/${A.id}/practice?section="]`).first();
    await link.waitFor({ timeout: 30000 });
    const sid = decodeURIComponent((await link.getAttribute('href')).split('section=')[1]);
    const target = sectionsA.find((x) => x.id === sid);
    check(Boolean(target), `${name}: Learn Mode links to practising a real section (${target && target.title})`);
    await link.click();
    await page.waitForURL(/section=/, { timeout: 15000 });
    const chip = page.getByRole('radio', { name: new RegExp(target.title) }).locator('visible=true').first();
    const checked = async (loc, want) => {
      let v = null;
      for (let i = 0; i < 20 && v !== want; i++) { v = await loc.getAttribute('aria-checked').catch(() => null); if (v !== want) await sleep(250); }
      return v === want;
    };
    check(await checked(chip, 'true'), `${name}: ?section= link selects "${target.title}" (page kept from before showed the full dance)`);
      await hist('back', new RegExp(`/studio/projects/${A.id}$`));
      await hist('forward', /section=/);
    check(await checked(chip, 'true'), `${name}: Back then Forward → "${target.title}" still selected`);
    await vis(page, `a[href="/studio/projects/${A.id}"]`).first().click();
    await page.waitForURL(new RegExp(`/studio/projects/${A.id}$`));
    await vis(page, `a[href="/studio/projects/${A.id}/practice"]`).first().click();
    await page.waitForURL(new RegExp(`/studio/projects/${A.id}/practice$`));
    const full = page.getByRole('radio', { name: /Full dance/ }).locator('visible=true').first();
    check(await checked(full, 'true'), `${name}: plain practice link → full dance selected again`);
  }

  // ---- 5. Delete dance B on its page → library; Back → "This dance isn't here" ---------------
  await toLibrary();
  await openCard(B.title);
  await page.waitForURL(new RegExp(`/studio/projects/${B.id}$`));
  await expectTitle(B.title, A.title, 'dance B before delete');
  await page.getByRole('button', { name: 'Delete this dance' }).locator('visible=true').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).locator('visible=true').click();
  await page.waitForURL(/\/studio$/, { timeout: 15000 });
  check((await s.status(`/api/projects/${B.id}`)) === 404, `${name}: dance B deleted in the API`);
  let off = false;
  for (let i = 0; i < 20 && !off; i++) {
    off = (await page.getByRole('link', { name: `Open ${B.title}` }).locator('visible=true').count()) === 0
      && (await page.getByRole('link', { name: `Open ${A.title}` }).locator('visible=true').count()) === 1;
    if (!off) await sleep(500);
  }
  check(off, `${name}: library lists A and no longer B`);
  await hist('back', new RegExp(`/studio/projects/${B.id}$`));
  let bGone = false;
  for (let i = 0; i < 20 && !bGone; i++) {
    bGone = (await panelTitle(page, "This dance isn't here").count()) > 0;
    if (!bGone) await sleep(500);
  }
  check(bGone, `${name}: Back to the deleted dance → "This dance isn't here"`);
  const titles = await h1(page).catch(() => []);
  check(!titles.includes(B.title), `${name}: … and its title is gone (${JSON.stringify(titles)})`);
  check((await vis(page, 'video').count()) === 0, `${name}: … and no video`);
  check((await page.getByRole('button', { name: /Delete this dance|^Delete$|Deleting/ }).locator('visible=true').count()) === 0, `${name}: … and no delete prompt left over`);
  await shot('deleted-dance');
  await hist('forward', /\/studio$/);
  await settle(page);
  check((await page.getByRole('link', { name: `Open ${B.title}` }).locator('visible=true').count()) === 0, `${name}: Forward → library still without B`);

  // ---- 6. A library notice belongs to its moment, not to every later return ------------------
  if (C) {
    await page.getByRole('button', { name: `Delete ${C.title}` }).locator('visible=true').click();
    await page.getByRole('button', { name: 'Delete', exact: true }).locator('visible=true').click();
    const note = page.getByRole('status').filter({ hasText: `Deleted “${C.title}”` }).locator('visible=true');
    await note.waitFor({ timeout: 15000 });
    check((await s.status(`/api/projects/${C.id}`)) === 404, `${name}: library card delete → "${(await note.innerText()).trim()}", gone in the API`);
    await openCard(A.title);
    await page.waitForURL(new RegExp(`/studio/projects/${A.id}$`));
    await hist('back', /\/studio$/);
    await settle(page);
    check((await note.count()) === 0, `${name}: Back to the library later → the old "Deleted" notice is gone`);
    check((await page.getByRole('link', { name: `Open ${C.title}` }).locator('visible=true').count()) === 0, `${name}: … and the deleted card stays gone`);
  }

  check(loads === firstLoads, `${name}: every step above was in-app navigation (page loads: ${loads - firstLoads + 1})`);
  await ctx.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const samples = await j(await fetch(WEB + '/api/samples'));
  const browser = await chromium.launch();
  try {
    await run(browser, { viewport: { width: 1440, height: 900 } }, 'desktop', samples);
    await run(browser, { ...devices['iPhone 13'] }, 'iphone13', samples);
  } finally {
    await browser.close();
  }
  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
  if (failures.length) {
    console.log(`NAVIGATION CHECK FAILED (${failures.length})`);
    process.exit(1);
  }
  console.log('NAVIGATION CHECK OK');
})().catch((e) => { console.error(e); process.exit(1); });
