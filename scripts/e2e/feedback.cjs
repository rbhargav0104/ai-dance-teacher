// Feedback browser check (Outcome 8 exit gate: "known fixture errors generate the correct
// category/body part/time and can be replayed").
//  - uploads the REAL wrong-arm fixture danced as a mirror image (girl_left_arm_out_mirrored.mp4: the
//    dancer's left arm is spliced from 8 s earlier during 8.0–9.75 s, then the video is flipped);
//  - the Coach notes list a joint-angle correction on the learner's own RIGHT arm in that window;
//  - Replay seeks the attempt to the item's replay window, plays it and stops at its end; the
//    reference follows along the measured alignment; "Pause on it" holds the compared frame;
//  - the unflipped upload (girl_left_arm_out.mp4) is told about the LEFT arm — or, where this
//    machine's pose model can't track the spliced frames (the CI runner), they are "not judged";
//  - the learner skeleton is drawn in feedback colours (legend shown), desktop 1440x900 + iPhone 13
//    screenshots, no console errors, no horizontal overflow.
// Needs a READY stack on :3000 and Playwright. Usage: node scripts/e2e/feedback.cjs [outdir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');
const ATTEMPTS = path.join(ROOT, 'fixtures', 'attempts');
const SPLICE = [7.75, 10.0]; // reference seconds around the spliced 8.0–9.75 s window

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.status === 204 ? null : r.json(); };
  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const project = await j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: H, body: JSON.stringify({ sample_id: 'mixkit_girl_earphones_28306' }) }));
  const pid = project.id;
  for (let i = 0; i < 180; i++) {
    const p = await j(await fetch(WEB + '/api/projects/' + pid, { headers: H }));
    if (p.status === 'analyzed') break;
    if (p.status === 'failed') throw new Error('reference analysis failed');
    await new Promise((r) => setTimeout(r, 1000));
  }

  const failures = [];
  const errors = [];
  const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };
  const waitAttempt = async (id) => {
    for (let i = 0; i < 240; i++) {
      const a = await j(await fetch(WEB + '/api/practice-sessions/' + id, { headers: H }));
      if (a.status === 'analyzed' || a.status === 'failed') return a;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('attempt analysis timed out');
  };
  // Screenshots are evidence, not checks: a slow software-GL runner may take long on a tall
  // full page, so allow 90 s and log (don't fail) if one still can't be taken.
  const shot = async (target, file, opts = {}) => {
    try { await target.screenshot({ path: path.join(OUT, file), timeout: 90000, ...opts }); }
    catch (e) { console.log(`note screenshot ${file} skipped: ${e.message.split('\n')[0]}`); }
  };
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const overlaps = (span, lo, hi) => Math.min(span[1], hi) - Math.max(span[0], lo) > 0;
  // Same rule as frontend/lib/alignment.ts referenceTimeAt (as in practice.cjs).
  function expectedRef(frames, lt) {
    const p = frames.map((f, i) => ({ l: f.learner_t, r: f.ref_src_t, i })).sort((a, b) => a.l - b.l || a.i - b.i);
    if (lt <= p[0].l) return p[0].r;
    if (lt >= p[p.length - 1].l) return p[p.length - 1].r;
    let hi = p.findIndex((q) => q.l >= lt);
    while (hi > 0 && p[hi - 1].l === p[hi].l) hi--;
    const a = p[hi - 1], b = p[hi];
    return b.l === a.l ? b.r : a.r + ((lt - a.l) / (b.l - a.l)) * (b.r - a.r);
  }

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  async function open(ctxOpts, name) {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((t) => localStorage.setItem('adt.session.v1', t), tok);
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(name + ': ' + m.text()));
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    return { ctx, page };
  }
  async function upload(page, file) {
    await page.goto(`${WEB}/studio/projects/${pid}/practice`);
    await page.getByTestId('mode-upload').click();
    await page.getByTestId('attempt-file').setInputFiles(path.join(ATTEMPTS, file));
    await page.getByTestId('submit-file').click();
    await page.waitForURL(/\/studio\/practice\//, { timeout: 30000 });
    const id = page.url().split('/').pop();
    const a = await waitAttempt(id);
    check(a.status === 'analyzed', `${file}: analysed (${a.status})`);
    return id;
  }
  const learnerTime = (page) => page.getByTestId('review-learner').evaluate((v) => v.currentTime);
  const refTime = (page) => page.getByTestId('review-reference').evaluate((v) => v.currentTime);

  let wrongArmId = null;
  // ---- 1. Desktop: mirror-image learner, wrong arm → their own RIGHT arm, at the right time, replayable
  {
    const { ctx, page } = await open({ viewport: { width: 1440, height: 900 } }, 'desktop');
    const id = await upload(page, 'girl_left_arm_out_mirrored.mp4');
    wrongArmId = id;
    const rep = (await j(await fetch(WEB + `/api/practice-sessions/${id}/report`, { headers: H }))).report;
    const fb = rep.feedback;
    check(fb && fb.status === 'ready' && fb.version === 'feedback-2', `feedback ready (${fb && fb.status}, score ${rep.status} ${rep.overall})`);
    const hit = fb.items.find((it) => it.category === 'joint_angle' && overlaps(it.reference_span, ...SPLICE));
    check(Boolean(hit) && hit.body_part === 'right_arm' && hit.reference_body_part === 'left_arm' && hit.mirrored === true,
      `mirror-image learner told about their RIGHT arm inside ${SPLICE.join('–')} s (${fb.items.map((i) => `${i.category}/${i.body_part}@${i.reference_span}`).join(', ')})`);
    if (!hit) throw new Error('no wrong-arm item to replay');
    check(!fb.items.some((it) => ['high', 'medium', 'low'].includes(it.severity) && it.body_part === 'left_arm'), 'no left-arm corrections for the mirror-image learner');

    await page.getByTestId('feedback-panel').waitFor({ timeout: 30000 });
    await page.getByTestId('feedback-mirror-note').waitFor();
    const row = page.locator(`[data-testid="feedback-item"][data-id="${hit.id}"]`);
    await row.waitFor();
    const msg = await row.getByTestId('feedback-message').innerText();
    check(/right (elbow|arm)/i.test(msg), `row names the right arm: "${msg}"`);
    check(/Mirrors the dancer's left arm/.test(await row.innerText()), "row says it mirrors the dancer's left arm");
    check((await page.getByTestId('overlay-legend').count()) === 1, 'overlay colour legend shown');

    // Replay: plays the window and stops at its end; the reference follows the alignment.
    await row.getByTestId('feedback-replay').click();
    await page.waitForTimeout(400);
    const during = await learnerTime(page);
    check(during >= hit.replay.learner_start - 0.05 && during <= hit.replay.learner_end + 0.05,
      `replay starts in the window (${during.toFixed(2)} in ${hit.replay.learner_start}–${hit.replay.learner_end})`);
    await page.waitForFunction(() => document.querySelector('[data-testid="review-learner"]')?.paused === true, null, { timeout: 15000 });
    const end = await learnerTime(page);
    check(Math.abs(end - hit.replay.learner_end) <= 0.15, `replay stops at the window end (${end.toFixed(2)} vs ${hit.replay.learner_end})`);
    const rEnd = await refTime(page);
    const al = (await j(await fetch(WEB + `/api/practice-sessions/${id}/alignment`, { headers: H }))).alignment;
    const want = expectedRef(al.frames, end);
    check(Math.abs(rEnd - want) <= 0.25, `reference follows the matched move along the alignment (${rEnd.toFixed(2)} vs ${want.toFixed(2)})`);
    check(Math.abs(hit.replay.reference_end - want) <= 0.35, `item's reference replay window agrees with the alignment (${hit.replay.reference_end} vs ${want.toFixed(2)})`);
    check((await row.evaluate((el) => el.className)).includes('bg-lime'), 'replayed row is highlighted');
    await shot(page.getByTestId('side-by-side'), 'feedback-replay-end-desktop.png');

    // Pause on it: holds the compared frame.
    await row.getByTestId('feedback-freeze').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="review-learner"]')?.paused === true, null, { timeout: 15000 });
    await page.waitForTimeout(300);
    const frozen = await learnerTime(page);
    check(Math.abs(frozen - hit.learner_time) <= 0.15, `"Pause on it" holds the compared moment (${frozen.toFixed(2)} vs ${hit.learner_time})`);
    await shot(page.getByTestId('side-by-side'), 'feedback-moment-desktop.png');
    await shot(page.getByTestId('feedback-panel'), 'feedback-panel-desktop.png');
    check((await overflow(page)) <= 0, 'desktop: no horizontal overflow');
    await ctx.close();
  }

  // ---- 2. Same mistake danced as recorded → LEFT arm (or honestly "not judged") ------------
  {
    const { ctx, page } = await open({ viewport: { width: 1440, height: 900 } }, 'direct');
    const id = await upload(page, 'girl_left_arm_out.mp4');
    const fb = (await j(await fetch(WEB + `/api/practice-sessions/${id}/report`, { headers: H }))).report.feedback;
    const corr = fb.items.filter((it) => ['high', 'medium', 'low'].includes(it.severity));
    const hit = corr.find((it) => it.category === 'joint_angle' && overlaps(it.reference_span, ...SPLICE));
    const cover = fb.notes.filter((n) => n.category === 'tracking')
      .reduce((acc, n) => acc + Math.max(0, Math.min(n.reference_span[1], SPLICE[1]) - Math.max(n.reference_span[0], SPLICE[0])), 0);
    check(hit ? hit.body_part === 'left_arm' && hit.mirrored === false : cover >= 1.0,
      hit ? `told about the LEFT arm (${hit.message})` : `spliced frames not trackable here → honestly not judged (${cover.toFixed(2)} s)`);
    check(!corr.some((it) => it.body_part === 'right_arm'), 'never told about the right arm');
    await page.getByTestId('feedback-panel').waitFor({ timeout: 30000 });
    await ctx.close();
  }

  // ---- 3. iPhone 13 -------------------------------------------------------------------------
  {
    const m = await open({ ...devices['iPhone 13'] }, 'mobile');
    await m.page.goto(`${WEB}/studio/practice/${wrongArmId}`);
    await m.page.getByTestId('feedback-panel').waitFor({ timeout: 30000 });
    const first = m.page.getByTestId('feedback-item').first();
    await first.getByTestId('feedback-replay').click();
    await m.page.waitForFunction(() => document.querySelector('[data-testid="review-learner"]')?.paused === false, null, { timeout: 10000 }).catch(() => {});
    await m.page.waitForFunction(() => document.querySelector('[data-testid="review-learner"]')?.paused === true, null, { timeout: 15000 });
    check(true, 'mobile: replay plays and stops');
    await shot(m.page, 'feedback-mobile.png', { fullPage: false });
    await shot(m.page.getByTestId('feedback-panel'), 'feedback-panel-mobile.png');
    check((await overflow(m.page)) <= 0, 'mobile: no horizontal overflow');
    await m.ctx.close();
  }
  await browser.close();

  check(errors.length === 0, `no console errors (${errors.join(' | ')})`);
  if (failures.length) {
    console.error(`FEEDBACK CHECK FAILED: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log('FEEDBACK CHECK OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
