// Honest-state browser check (spec non-negotiable: "unavailable inference → explicit LIMITED state,
// never a simulated result"; spec §25 READY / LIMITED / OFFLINE). Runs against a READY stack whose
// analysis worker and API can be stopped and started by shell commands:
//   STOP_WORKER / START_WORKER  — e.g. "docker compose stop worker" / "docker compose start worker"
//   STOP_API / START_API        — e.g. "docker compose stop api" / "docker compose start api"
// Phases (real footage only; desktop 1440x900 + iPhone 13):
//   READY    — pill READY, a sample dance analysed by the real worker.
//   LIMITED  — worker stopped: the already-open page flips to LIMITED without a reload; a dance and an
//              attempt uploaded now are stored but never analysed or scored (no numbers anywhere, the
//              API refuses analysis with 503); earlier real results stay visible; phone layout fits.
//   RECOVER  — worker started: pages flip back to READY by themselves; "Analyse now" / "Analyze
//              Choreography" then run the real pipeline on what was uploaded while LIMITED.
//   OFFLINE  — API stopped: OFFLINE pill + "studio is offline" panel with a retry; nothing invented;
//              API started → "Try again" → READY and the library is intact.
// Phases whose commands aren't set are skipped (printed as "skip"). Ends with HONEST STATES CHECK OK.
// Usage: STOP_WORKER=... START_WORKER=... [STOP_API=... START_API=...] node scripts/e2e/honest-states.cjs [outdir]
const { chromium, devices } = require('playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');
const REFERENCE = path.join(ROOT, 'fixtures', 'references', 'mixkit_boy_funny_28289.mp4');
const ATTEMPT = path.join(ROOT, 'fixtures', 'attempts', 'girl_good.mp4');
const SAMPLE = 'mixkit_girl_earphones_28306';
const POLL_SLACK_MS = 40000; // the studio polls health every 15 s

const failures = [];
const errors = [];
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd) => { console.log(`$ ${cmd}`); execSync(cmd, { stdio: 'inherit', cwd: ROOT, shell: '/bin/bash' }); };
let phase = 'ready';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + (await r.text())); return r.status === 204 ? null : r.json(); };
  const health = async () => { try { return await j(await fetch(WEB + '/api/health')); } catch { return null; } };
  const waitHealth = async (want, ms) => {
    const end = Date.now() + ms;
    let h = null;
    while (Date.now() < end) { h = await health(); if ((h ? h.status : 'unreachable') === want) return h; await sleep(1000); }
    throw new Error(`studio did not become ${want} (last: ${h ? h.status + ' ' + h.message : 'unreachable'})`);
  };
  await waitHealth('ready', 120000);

  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const api = async (p) => j(await fetch(WEB + p, { headers: H }));
  const raw = (p, init = {}) => fetch(WEB + p, { ...init, headers: { ...H, ...(init.headers || {}) } });

  // ---- READY: a real analysed dance ------------------------------------------------------------
  const sample = await j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: H, body: JSON.stringify({ sample_id: SAMPLE }) }));
  let sp = sample;
  for (let i = 0; i < 240 && !['analyzed', 'failed'].includes(sp.status); i++) { await sleep(1000); sp = await api('/api/projects/' + sample.id); }
  check(sp.status === 'analyzed', `READY: sample dance analysed by the real worker (${sp.status})`);
  const sampleSections = (await api(`/api/projects/${sample.id}/segments`)).sections.length;

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const open = async (ctxOpts, name) => {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((t) => { if (!sessionStorage.getItem('adt.e2e.seeded')) { localStorage.setItem('adt.session.v1', t); sessionStorage.setItem('adt.e2e.seeded', '1'); } }, tok);
    const page = await ctx.newPage();
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (/status of 401/.test(t)) return;
      // Expected while a service is deliberately down: the browser logs the failed requests.
      if (phase === 'limited' && /status of 503/.test(t)) return;
      if (phase === 'offline' && /status of 50\d|Failed to load resource|net::ERR/.test(t)) return;
      errors.push(`${name} (${phase}): ${t}`);
    });
    page.on('pageerror', (e) => errors.push(`${name} (${phase}): ${e.message}`));
    return { ctx, page };
  };
  const shot = async (page, file) => {
    try { await page.screenshot({ path: path.join(OUT, file), timeout: 90000 }); }
    catch (e) { console.log(`note screenshot ${file} skipped: ${e.message.split('\n')[0]}`); }
  };
  const vis = (page, id) => page.locator(`[data-testid="${id}"]:visible`);
  const pillState = (page) => page.evaluate(() => document.querySelector('[role="status"][data-state]')?.getAttribute('data-state') || null);
  const waitPill = async (page, want, ms = POLL_SLACK_MS) => {
    const t = Date.now();
    await page.waitForFunction((w) => document.querySelector('[role="status"][data-state]')?.getAttribute('data-state') === w, want, { timeout: ms }).catch(() => {});
    return { state: await pillState(page), secs: ((Date.now() - t) / 1000).toFixed(0) };
  };
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const bodyText = (page) => page.evaluate(() => document.body.innerText);

  const { page } = await open({ viewport: { width: 1440, height: 900 } }, 'desktop');
  await page.goto(`${WEB}/studio`);
  await page.getByRole('heading', { name: 'Your dances' }).waitFor({ timeout: 30000 });
  let p = await waitPill(page, 'READY', 30000);
  check(p.state === 'READY', `READY: studio pill says ${p.state}`);
  check((await page.getByText('Limited mode — upload and manage only').count()) === 0, 'READY: no Limited panel');

  // ---- LIMITED -----------------------------------------------------------------------------------
  let limitedProject = null;
  let limitedAttempt = null;
  if (process.env.STOP_WORKER && process.env.START_WORKER) {
    phase = 'limited';
    run(process.env.STOP_WORKER);
    const h = await waitHealth('limited', 90000);
    check(h.analysis.available === false && Boolean(h.analysis.reason), `LIMITED: API health limited — "${h.analysis.reason}"`);
    p = await waitPill(page, 'LIMITED');
    check(p.state === 'LIMITED', `LIMITED: the open studio page flipped to ${p.state} by itself in ${p.secs} s (no reload)`);
    const panel = page.getByText('Limited mode — upload and manage only');
    check(await panel.isVisible(), 'LIMITED: studio shows the Limited panel');
    const txt = await bodyText(page);
    check(txt.includes(h.analysis.reason), 'LIMITED: the panel names the real reason from the API');
    await shot(page, 'limited-studio-desktop.png');

    // Upload a reference dance while LIMITED: stored, never analysed.
    await page.locator('section:has(h2:text-is("Add a reference dance")) input[type="file"]').setInputFiles(REFERENCE);
    await page.getByPlaceholder('e.g. Chorus combo').fill('Uploaded while limited');
    await page.getByRole('button', { name: 'Upload to studio' }).click();
    await page.waitForURL(/\/studio\/projects\/[^/?#]+$/, { timeout: 60000 });
    const lpid = page.url().split('/').pop();
    const analyze = page.getByRole('button', { name: 'Analyze Choreography' });
    await analyze.waitFor({ timeout: 30000 });
    check(await analyze.isDisabled(), 'LIMITED: uploaded dance → "Analyze Choreography" is disabled');
    const note = await page.locator('#analysis-note').innerText();
    check(/Limited mode/.test(note) && /made-up/.test(note) && !/\.\./.test(note), `LIMITED: says why in plain sentences ("${note}")`);
    check((await vis(page, 'section-chip').count()) === 0, 'LIMITED: no sections shown for the unanalysed dance');
    limitedProject = await api('/api/projects/' + lpid);
    check(!['queued', 'analyzing', 'analyzed'].includes(limitedProject.status), `LIMITED: dance stored as "${limitedProject.status}", no job queued`);
    const refused = await raw(`/api/projects/${lpid}/analysis`, { method: 'POST' });
    const rb = await refused.json().catch(() => ({}));
    check(refused.status === 503 && JSON.stringify(rb).includes('analysis_unavailable'), `LIMITED: API refuses analysis (${refused.status} ${JSON.stringify(rb).slice(0, 80)})`);
    await shot(page, 'limited-project-desktop.png');

    // The earlier real results stay available (manage + review work).
    await page.goto(`${WEB}/studio/projects/${sample.id}`);
    await vis(page, 'section-chip').first().waitFor({ timeout: 30000 }).catch(() => {});
    check((await vis(page, 'section-chip').count()) === sampleSections, `LIMITED: the dance analysed earlier still shows its ${sampleSections} real sections`);

    // Upload an attempt while LIMITED: stored privately, no score anywhere.
    await page.goto(`${WEB}/studio/projects/${sample.id}/practice`);
    await page.getByText(/Limited mode: attempts are stored/).first().waitFor({ timeout: 30000 }).catch(() => {});
    check(await page.getByText(/Limited mode: attempts are stored/).first().isVisible().catch(() => false), 'LIMITED: practice page says attempts are stored but not analysed');
    for (let i = 0; i < 10 && (await vis(page, 'attempt-file').count()) === 0; i++) { await vis(page, 'mode-upload').click().catch(() => {}); await page.waitForTimeout(500); }
    await vis(page, 'attempt-file').setInputFiles(ATTEMPT);
    await vis(page, 'submit-file').click();
    await page.waitForURL(/\/studio\/practice\//, { timeout: 60000 });
    const aid = page.url().split('/').pop().split(/[?#]/)[0];
    await vis(page, 'attempt-stored').waitFor({ timeout: 30000 }).catch(() => {});
    const stored = (await vis(page, 'attempt-stored').count()) ? await vis(page, 'attempt-stored').innerText() : '';
    check(/not analysed/i.test(stored) && /won't invent results/.test(stored), `LIMITED: attempt page says "${stored.replace(/\s+/g, ' ').slice(0, 120)}"`);
    for (const id of ['score-card', 'score-overall', 'score-components', 'score-moments', 'coach-panel']) {
      check((await vis(page, id).count()) === 0, `LIMITED: no ${id} on the unanalysed attempt`);
    }
    check((await page.getByRole('button', { name: 'Analyse now' }).count()) === 0, 'LIMITED: no "Analyse now" button while analysis is off');
    limitedAttempt = await api('/api/practice-sessions/' + aid);
    check(limitedAttempt.status !== 'analyzed' && !limitedAttempt.score && !limitedAttempt.scored, `LIMITED: attempt stored as "${limitedAttempt.status}", no score`);
    const rep = await raw(`/api/practice-sessions/${aid}/report`);
    check([409, 503].includes(rep.status), `LIMITED: report refused (${rep.status}), never simulated`);
    const ar = await raw(`/api/practice-sessions/${aid}/analysis`, { method: 'POST' });
    const arb = await ar.json().catch(() => ({}));
    check(ar.status === 503 && JSON.stringify(arb).includes('analysis_unavailable'), `LIMITED: API refuses attempt analysis (${ar.status})`);
    await shot(page, 'limited-attempt-desktop.png');

    // Phone layout in LIMITED.
    const phone = await open({ ...devices['iPhone 13'] }, 'iphone');
    for (const [url, label] of [[`${WEB}/studio`, 'studio'], [`${WEB}/studio/practice/${aid}`, 'attempt']]) {
      await phone.page.goto(url);
      const ps = await waitPill(phone.page, 'LIMITED', 30000);
      await phone.page.waitForTimeout(800);
      const o = await overflow(phone.page);
      check(ps.state === 'LIMITED' && o <= 0, `LIMITED on iPhone 13: ${label} page pill ${ps.state}, overflow ${o}px`);
      await shot(phone.page, `limited-${label}-iphone.png`);
    }
    await phone.ctx.close();

    // ---- RECOVER ---------------------------------------------------------------------------------
    run(process.env.START_WORKER);
    await waitHealth('ready', 180000);
    phase = 'ready';
    p = await waitPill(page, 'READY');
    check(p.state === 'READY', `RECOVER: the open attempt page flipped back to ${p.state} by itself in ${p.secs} s`);
    const again = page.getByRole('button', { name: 'Analyse now' });
    await again.waitFor({ timeout: 15000 }).catch(() => {});
    check(await again.isVisible().catch(() => false), 'RECOVER: "Analyse now" appears for the attempt stored while limited');
    await again.click();
    let a = null;
    for (let i = 0; i < 240; i++) { a = await api('/api/practice-sessions/' + aid); if ((a.status === 'analyzed' && a.score) || a.status === 'failed') break; await sleep(1000); }
    check(a.status === 'analyzed' && Boolean(a.score), `RECOVER: attempt analysed + scored by the real worker (${a.status}, ${a.score && a.score.overall})`);
    await vis(page, 'score-overall').waitFor({ timeout: 60000 }).catch(() => {});
    const shown = (await vis(page, 'score-overall').count()) ? (await vis(page, 'score-overall').innerText()).trim() : '';
    check(a.score && shown.includes(String(Math.round(a.score.overall))), `RECOVER: score on screen "${shown}" = stored ${a.score && a.score.overall}`);
    await shot(page, 'recover-attempt-desktop.png');

    await page.goto(`${WEB}/studio/projects/${limitedProject.id}`);
    const an = page.getByRole('button', { name: 'Analyze Choreography' });
    await an.waitFor({ timeout: 30000 });
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && x.textContent === 'Analyze Choreography'); return b && !b.disabled; }, null, { timeout: 30000 }).catch(() => {});
    check(await an.isEnabled(), 'RECOVER: "Analyze Choreography" enabled for the dance uploaded while limited');
    await an.click();
    let lp = null;
    for (let i = 0; i < 300; i++) { lp = await api('/api/projects/' + limitedProject.id); if (['analyzed', 'failed', 'needs_subject'].includes(lp.status)) break; await sleep(1000); }
    check(lp.status === 'analyzed', `RECOVER: that dance analysed by the real worker (${lp.status})`);
    await vis(page, 'section-chip').first().waitFor({ timeout: 60000 }).catch(() => {});
    check((await vis(page, 'section-chip').count()) >= 1, 'RECOVER: its sections appear without a reload');
  } else {
    console.log('skip LIMITED/RECOVER (STOP_WORKER / START_WORKER not set)');
  }

  // ---- OFFLINE -----------------------------------------------------------------------------------
  if (process.env.STOP_API && process.env.START_API) {
    const before = (await api('/api/projects')).projects.length;
    await page.goto(`${WEB}/studio`);
    await page.getByRole('heading', { name: 'Your dances' }).waitFor({ timeout: 30000 });
    phase = 'offline';
    run(process.env.STOP_API);
    p = await waitPill(page, 'OFFLINE');
    check(p.state === 'OFFLINE', `OFFLINE: the open studio page flipped to ${p.state} by itself in ${p.secs} s`);
    await page.reload();
    const off = page.getByRole('heading', { name: 'The studio is offline' });
    await off.waitFor({ timeout: 30000 }).catch(() => {});
    check(await off.isVisible().catch(() => false), 'OFFLINE: after a reload the page shows "The studio is offline"');
    const cards = await vis(page, 'dance-card-poster').count();
    const addForm = await page.getByRole('heading', { name: 'Add a reference dance' }).count();
    check(cards === 0 && addForm === 0 && (await vis(page, 'score-card').count()) === 0, `OFFLINE: no library, upload form or scores shown (${cards} cards, ${addForm} forms)`);
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    check(await tryAgain.isVisible().catch(() => false), 'OFFLINE: a "Try again" button is offered');
    await shot(page, 'offline-studio-desktop.png');
    run(process.env.START_API);
    await waitHealth('ready', 180000);
    phase = 'ready';
    await tryAgain.click();
    p = await waitPill(page, 'READY', 30000);
    await page.getByRole('heading', { name: 'Your dances' }).waitFor({ timeout: 30000 }).catch(() => {});
    const after = (await api('/api/projects')).projects.length;
    check(p.state === 'READY' && after === before, `OFFLINE → "Try again" → ${p.state}, library intact (${after}/${before} dances)`);
  } else {
    console.log('skip OFFLINE (STOP_API / START_API not set)');
  }

  await browser.close();
  check(errors.length === 0, `no unexpected console errors${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
  if (failures.length) { console.log(`\nHONEST STATES CHECK FAILED (${failures.length})`); process.exit(1); }
  console.log('\nHONEST STATES CHECK OK');
})().catch((e) => { console.error(e); process.exit(1); });
