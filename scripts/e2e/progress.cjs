// Report → repeat → progress browser check (Outcome 9 exit gate: "a learner can practice,
// understand results, repeat the weakest section, and see improvement history").
//  - uploads two REAL full-dance attempts (girl_late_0_4s, then girl_good) of the Mixkit sample;
//  - the review page shows the AI-coach summary; the second one compares with the first
//    ("+N vs your last attempt"), from the stored scores;
//  - "Practise weakest section" opens the practice page with that section selected; a real cut
//    of that section is uploaded there and lands in the same history as a section attempt;
//  - the practice page's progress panel and the studio dashboard show latest/best/attempts and
//    a score line, equal to the API; the retention choice saves; "Delete all my data" empties it;
//  - desktop 1440x900 + iPhone 13, no console errors, no horizontal overflow.
// Needs a READY stack on :3000, Playwright and ffmpeg. Usage: node scripts/e2e/progress.cjs [outdir]
const { chromium, devices } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');
const ATTEMPTS = path.join(ROOT, 'fixtures', 'attempts');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.status === 204 ? null : r.json(); };
  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const api = async (p) => j(await fetch(WEB + p, { headers: H }));
  const project = await j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: H, body: JSON.stringify({ sample_id: 'mixkit_girl_earphones_28306' }) }));
  const pid = project.id;
  for (let i = 0; i < 180; i++) {
    const p = await api('/api/projects/' + pid);
    if (p.status === 'analyzed') break;
    if (p.status === 'failed') throw new Error('reference analysis failed');
    await new Promise((r) => setTimeout(r, 1000));
  }
  const sections = (await api(`/api/projects/${pid}/segments`)).sections;

  const failures = [];
  const errors = [];
  const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };
  const waitAttempt = async (id) => {
    for (let i = 0; i < 240; i++) {
      const a = await api('/api/practice-sessions/' + id);
      // The worker stores the score right after analysis; wait for it so pages are complete.
      if ((a.status === 'analyzed' && (a.score || i > 30)) || a.status === 'failed') return a;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('attempt analysis timed out');
  };
  const shot = async (target, file, opts = {}) => {
    try { await target.screenshot({ path: path.join(OUT, file), timeout: 90000, ...opts }); }
    catch (e) { console.log(`note screenshot ${file} skipped: ${e.message.split('\n')[0]}`); }
  };
  // Next keeps earlier routes mounted but hidden (cacheComponents): only look at what's visible.
  const vis = (page, id) => page.locator(`[data-testid="${id}"]:visible`);
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  async function open(ctxOpts, name) {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((t) => { if (!sessionStorage.getItem('adt.e2e.seeded')) { localStorage.setItem('adt.session.v1', t); sessionStorage.setItem('adt.e2e.seeded', '1'); } }, tok);
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && !/status of 401/.test(m.text()) && errors.push(name + ': ' + m.text()));
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    return { ctx, page };
  }
  async function uploadHere(page, file) {
    // A tap during hydration can be lost: retry the tab until the file picker is there.
    for (let i = 0; i < 10 && (await vis(page, 'attempt-file').count()) === 0; i++) {
      await vis(page, 'mode-upload').click();
      await page.waitForTimeout(500);
    }
    await vis(page, 'attempt-file').setInputFiles(file);
    await vis(page, 'submit-file').click();
    await page.waitForURL(/\/studio\/practice\//, { timeout: 30000 });
    const id = page.url().split('/').pop().split(/[?#]/)[0];
    const a = await waitAttempt(id);
    check(a.status === 'analyzed' && a.scored, `${path.basename(file)}: analysed and scored by the worker (${a.status}, ${a.score && a.score.overall})`);
    return id;
  }

  const { ctx, page } = await open({ viewport: { width: 1440, height: 900 } }, 'desktop');
  // ---- 1. Two full-dance attempts: the second compares with the first ------------------------
  await page.goto(`${WEB}/studio/projects/${pid}/practice`);
  const late = await uploadHere(page, path.join(ATTEMPTS, 'girl_late_0_4s.mp4'));
  await vis(page, 'coach-panel').waitFor({ timeout: 30000 });
  check((await vis(page, 'coach-compare').count()) === 0, 'first attempt: no comparison claimed');
  await page.goto(`${WEB}/studio/projects/${pid}/practice`);
  const good = await uploadHere(page, path.join(ATTEMPTS, 'girl_good.mp4'));
  const rg = await api(`/api/practice-sessions/${good}/report`);
  const rl = await api(`/api/practice-sessions/${late}/report`);
  await vis(page, 'coach-panel').waitFor({ timeout: 30000 });
  const headline = await vis(page, 'coach-headline').innerText();
  check(headline === rg.coach.headline && headline.length > 0, `coach headline from the stored report: "${headline}"`);
  const cmp = vis(page, 'coach-compare');
  const want = Math.round(rg.report.overall - rl.report.overall);
  check((await cmp.count()) === 1 && rg.coach.compare && rg.coach.compare.previous_id === late,
    `second attempt compares with the first (${(await cmp.count()) ? await cmp.innerText() : 'none'}; Δ ${want})`);
  if (rg.coach.compare && rg.coach.compare.direction !== 'same') {
    check((await cmp.innerText()).includes(`${want > 0 ? '+' : '−'}${Math.abs(want)}`), 'comparison shows the measured change');
  }
  check(rg.report.components.timing > rl.report.components.timing, `on-time attempt has better timing (${rg.report.components.timing} vs ${rl.report.components.timing})`);
  await shot(vis(page, 'coach-panel'), 'coach-desktop.png');

  // ---- 2. Practise the weakest section → practice page with that section selected ------------
  const next = vis(page, 'practice-next');
  const nextSection = await next.getAttribute('data-section');
  const reason = await next.getAttribute('data-reason');
  check(reason === rg.coach.practice_next.reason, `next step from the coach: ${reason} ${nextSection || ''}`);
  await next.click();
  await page.waitForURL(/\/practice(\?|$)/, { timeout: 15000 });
  let target = sections[0];
  if (nextSection) {
    target = sections.find((s) => s.id === nextSection);
    check(page.url().includes(`section=${nextSection}`), 'link preselects the weakest section');
    const chip = page.getByRole('radio', { name: new RegExp(target.title) });
    check((await chip.getAttribute('aria-checked')) === 'true', `"${target.title}" is the selected practice target`);
  } else {
    // No clear weakest section on this machine's measurements: practise the first one.
    await page.getByRole('radio', { name: new RegExp(target.title) }).click();
  }
  const cut = path.join(OUT, `section_${target.id}.mp4`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', target.start.toFixed(3), '-i', path.join(ATTEMPTS, 'girl_good.mp4'),
    '-t', (target.end - target.start).toFixed(3), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', cut]);
  const sec = await uploadHere(page, cut);
  const rs = await api(`/api/practice-sessions/${sec}/report`);
  check(rs.report.window.segment_id === target.id, 'section attempt scored against the section');
  await vis(page, 'coach-panel').waitFor({ timeout: 30000 });
  check((await vis(page, 'practice-next').getAttribute('data-section')) === target.id, 'after a section attempt the next step is that section again');

  // ---- 3. History on the practice page --------------------------------------------------------
  const prog = await api(`/api/projects/${pid}/progress`);
  check(prog.attempts_total === 3 && prog.history.map((e) => e.id).join() === [late, good, sec].join(), 'API history has all three attempts in order');
  await page.goto(`${WEB}/studio/projects/${pid}/practice#progress`);
  const panel = vis(page, 'project-progress');
  await panel.waitFor({ timeout: 30000 });
  const full = panel.getByTestId('progress-full');
  check((await full.getAttribute('data-attempts')) === '2', 'progress panel: 2 full-dance attempts');
  check((await full.getByTestId('score-spark').getAttribute('data-points')) === '2', 'progress panel: full-dance score line has 2 points');
  check((await full.getByTestId('progress-full-best').innerText()) === String(Math.round(prog.full_dance.best.overall)), 'progress panel: best equals the stored best');
  const secRow = panel.getByTestId(`progress-section-${target.id}`);
  check((await secRow.getAttribute('data-attempts')) === '1', `progress panel: 1 attempt at ${target.title}`);
  await shot(panel, 'progress-panel-desktop.png');
  check((await overflow(page)) <= 0, 'desktop practice page: no horizontal overflow');

  // ---- 4. Dashboard --------------------------------------------------------------------------
  await page.goto(`${WEB}/studio`);
  await vis(page, 'progress-totals').waitFor({ timeout: 30000 });
  check(/Practice attempts\s*3/i.test(await vis(page, 'progress-totals').innerText()), 'dashboard totals: 3 practice attempts');
  const card = vis(page, 'dance-progress').first();
  check((await card.getAttribute('data-attempts')) === '3', 'dance card: 3 attempts');
  check((await card.getByTestId('dance-latest').innerText()) === String(Math.round(prog.latest.overall)), 'dance card: latest equals the stored latest');
  check((await card.getByTestId('dance-best').innerText()) === String(Math.round(prog.best.overall)), 'dance card: best equals the stored best');
  check((await vis(page, 'dance-practice-next').count()) === 1, 'dance card: practise-next link');
  await shot(page, 'dashboard-desktop.png', { fullPage: true });
  check((await overflow(page)) <= 0, 'desktop dashboard: no horizontal overflow');

  // ---- 5. iPhone 13 ---------------------------------------------------------------------------
  {
    const m = await open({ ...devices['iPhone 13'] }, 'mobile');
    await m.page.goto(`${WEB}/studio/practice/${good}`);
    await vis(m.page, 'coach-panel').waitFor({ timeout: 30000 });
    await shot(vis(m.page, 'coach-panel'), 'coach-mobile.png');
    check((await overflow(m.page)) <= 0, 'mobile review: no horizontal overflow');
    await m.page.goto(`${WEB}/studio/projects/${pid}/practice#progress`);
    await vis(m.page, 'project-progress').waitFor({ timeout: 30000 });
    await shot(vis(m.page, 'project-progress'), 'progress-panel-mobile.png');
    check((await overflow(m.page)) <= 0, 'mobile progress: no horizontal overflow');
    await m.page.goto(`${WEB}/studio`);
    await vis(m.page, 'dance-progress').first().waitFor({ timeout: 30000 });
    await shot(m.page, 'dashboard-mobile.png', { fullPage: true });
    check((await overflow(m.page)) <= 0, 'mobile dashboard: no horizontal overflow');
    await m.ctx.close();
  }

  // ---- 6. Retention + delete everything --------------------------------------------------------
  await vis(page, 'privacy-panel').scrollIntoViewIfNeeded();
  await vis(page, 'retention-30_days').check({ force: true });
  await vis(page, 'privacy-note').waitFor({ timeout: 15000 });
  check((await api('/api/me')).preferences.retention === '30_days', 'retention choice saved (30 days)');
  await vis(page, 'delete-everything').click();
  await vis(page, 'delete-everything-confirm').click();
  await page.getByText('Everything was deleted').waitFor({ timeout: 30000 });
  const old = await fetch(WEB + '/api/projects/' + pid, { headers: H });
  check(old.status === 401, `old session is gone (${old.status})`);
  await page.getByText('No dances yet').waitFor({ timeout: 30000 });
  check(true, 'library is empty after deleting everything');
  await ctx.close();
  await browser.close();

  check(errors.length === 0, `no console errors (${errors.join(' | ')})`);
  if (failures.length) {
    console.error(`PROGRESS CHECK FAILED: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log('PROGRESS CHECK OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
