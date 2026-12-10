// Final acceptance test (docs/MASTER_PROMPT.md section 34, items 1-18), end to end in a real browser
// on a running stack, desktop 1440x900. Every user action goes through the UI; every claim is
// checked against the API. Real footage only:
//  - reference: fixtures/references/mixkit_boy_funny_28289.mp4 (15.97 s), uploaded via the studio;
//  - attempt:   fixtures/attempts/boy_late_0_4s.mp4 (the same dance starting 0.4 s late);
//  - section:   a real FFmpeg cut of fixtures/attempts/boy_good.mp4 for the weakest section.
// Prints one "ok   [n] ..." / "FAIL [n] ..." line per check (n = acceptance item) and ends with
// ACCEPTANCE CHECK OK, or exits 1. Needs a READY stack, Playwright and ffmpeg.
// Usage: node scripts/e2e/acceptance.cjs [outdir]   (WEB=http://localhost:3000 by default)
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || '.');
const WEB = process.env.WEB || 'http://localhost:3000';
const ROOT = path.resolve(__dirname, '..', '..');
const REFERENCE = path.join(ROOT, 'fixtures', 'references', 'mixkit_boy_funny_28289.mp4');
const LATE = path.join(ROOT, 'fixtures', 'attempts', 'boy_late_0_4s.mp4');
const GOOD = path.join(ROOT, 'fixtures', 'attempts', 'boy_good.mp4');
const CORRECTION = ['high', 'medium', 'low'];

const failures = [];
const errors = [];
const check = (n, ok, msg) => {
  console.log(`${ok ? 'ok   ' : 'FAIL '}[${n}] ${msg}`);
  if (!ok) failures.push(`[${n}] ${msg}`);
  return ok;
};
const note = (n, msg) => console.log(`note [${n}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Same rule as frontend/lib/alignment.ts referenceTimeAt (as in practice.cjs / feedback.cjs).
function expectedRef(frames, lt) {
  const p = frames.map((f, i) => ({ l: f.learner_t, r: f.ref_src_t, i })).sort((a, b) => a.l - b.l || a.i - b.i);
  if (lt <= p[0].l) return p[0].r;
  if (lt >= p[p.length - 1].l) return p[p.length - 1].r;
  let hi = p.findIndex((q) => q.l >= lt);
  while (hi > 0 && p[hi - 1].l === p[hi].l) hi--;
  const a = p[hi - 1], b = p[hi];
  return b.l === a.l ? b.r : a.r + ((lt - a.l) / (b.l - a.l)) * (b.r - a.r);
}
// frontend/lib/sections.ts formatClock (section chip labels).
const clock = (t) => { const s = Math.max(0, t); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const scoreText = (v) => (v == null || !Number.isFinite(v) ? '—' : String(Math.round(v)));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  let phase = 'live'; // after deliberate deletions, 404s from still-mounted hidden routes are expected

  const browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/status of 401/.test(t)) return;
    if (phase === 'deleted' && /status of (404|410)/.test(t)) return;
    errors.push(t);
  });
  page.on('pageerror', (e) => errors.push(e.message));

  const shot = async (target, file, opts = {}) => {
    try { await target.screenshot({ path: path.join(OUT, file), timeout: 90000, ...opts }); }
    catch (e) { console.log(`note screenshot ${file} skipped: ${e.message.split('\n')[0]}`); }
  };
  // Next keeps earlier routes mounted but hidden: only look at what's visible.
  const vis = (id) => page.locator(`[data-testid="${id}"]:visible`);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const overflows = [];
  const noteOverflow = async (label) => { const o = await overflow(); if (o > 0) overflows.push(`${label} ${o}px`); };

  // ---- 1. Open the app: landing loads, studio READY --------------------------------------------
  await page.goto(WEB);
  await page.getByRole('heading', { name: /Learn any dance/ }).waitFor({ timeout: 30000 });
  check(1, true, `landing page loads at ${WEB}`);
  const pill = page.locator('[role="status"][data-state]').first();
  await page.waitForFunction(() => document.querySelector('[role="status"][data-state]')?.getAttribute('data-state') !== 'LOADING', null, { timeout: 30000 });
  const state = await pill.getAttribute('data-state');
  const health = await (await fetch(WEB + '/api/health')).json();
  check(1, state === 'READY', `status pill says ${state} (health: analysis ${health.analysis && health.analysis.pipeline_implemented ? 'on' : 'off'}, auth ${health.auth_mode})`);
  await shot(page, '01-landing.png');
  await noteOverflow('landing');

  // ---- 2. Enter the private studio (the browser creates its own local session) ------------------
  await page.getByRole('link', { name: /Learn a Dance/ }).click();
  await page.waitForURL(/\/studio$/, { timeout: 30000 });
  await page.getByRole('heading', { name: 'Your dances' }).waitFor({ timeout: 30000 });
  await page.getByRole('heading', { name: 'Add a reference dance' }).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => Boolean(localStorage.getItem('adt.session.v1')), null, { timeout: 30000 });
  const tok = await page.evaluate(() => localStorage.getItem('adt.session.v1'));
  const H = { Authorization: 'Bearer ' + tok };
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + (await r.text())); return r.status === 204 ? null : r.json(); };
  const api = async (p) => j(await fetch(WEB + p, { headers: H }));
  const me = await api('/api/me');
  check(2, Boolean(tok) && Boolean(me), `entered the private studio with a fresh ${health.auth_mode} session`);
  const lib0 = await api('/api/projects');
  check(2, (lib0.items || lib0.projects || []).length === 0, 'the new session starts with an empty private library');
  await noteOverflow('studio');

  // ---- 3. Upload a real 15-30 s dance through the studio upload UI ------------------------------
  const fileInput = page.locator('section:has(h2:text-is("Add a reference dance")) input[type="file"]');
  await fileInput.setInputFiles(REFERENCE);
  await page.getByPlaceholder('e.g. Chorus combo').fill('Acceptance — boy funny');
  // The browser preview reads the length before the upload (client-side pre-check).
  await page.waitForFunction(() => /0:1[5-6]|15|16/.test(document.body.innerText.match(/Length\s*\n?\s*([^\n]+)/)?.[1] || ''), null, { timeout: 15000 }).catch(() => {});
  await shot(page, '03-upload-selected.png');
  await page.getByRole('button', { name: 'Upload to studio' }).click();
  await page.waitForURL(/\/studio\/projects\/[^/?#]+$/, { timeout: 60000 });
  const pid = page.url().split('/').pop();
  let project = await api('/api/projects/' + pid);
  const ref = project.reference;
  check(3, ref && ref.duration >= 15 && ref.duration <= 30, `real ${ref && ref.duration}s dance uploaded through the UI → project ${pid} (${ref && ref.width}x${ref && ref.height}, ${ref && ref.codec})`);

  // ---- 4. Validated, then analysed by the real pipeline -----------------------------------------
  check(4, ['uploaded', 'validated', 'ready', 'queued', 'analyzing'].includes(project.status) || project.status === 'analyzed',
    `server validated the upload (status ${project.status}, source ${ref && ref.source_fps} fps, warnings [${ref ? ref.warnings.join(',') : ''}])`);
  const analyze = page.getByRole('button', { name: 'Analyze Choreography' });
  if (project.status !== 'analyzed' && !['queued', 'analyzing'].includes(project.status)) {
    await analyze.waitFor({ timeout: 30000 });
    await analyze.click();
  }
  const tA = Date.now();
  for (let i = 0; i < 300; i++) {
    project = await api('/api/projects/' + pid);
    if (['analyzed', 'failed', 'needs_subject'].includes(project.status)) break;
    await sleep(1000);
  }
  check(4, project.status === 'analyzed', `analysis finished: ${project.status} in ${((Date.now() - tA) / 1000).toFixed(0)} s (${project.reference && project.reference.model_version})`);
  if (project.status !== 'analyzed') throw new Error('reference analysis did not finish: ' + project.status + ' ' + (project.error_code || ''));
  await vis('section-chip').first().waitFor({ timeout: 60000 });
  check(4, true, 'project page switched to Learn Mode on its own (sections shown)');
  await shot(page, '04-learn.png');
  await noteOverflow('project');

  // ---- 5. Real skeleton + debug data -------------------------------------------------------------
  const poses = await api(`/api/projects/${pid}/poses`);
  const q = poses.quality;
  // The debugger link lives in the collapsed "Video details" section (redesign 2026-12-11).
  await page.locator('[data-testid="video-details"]:visible summary').click();
  await page.getByRole('link', { name: 'Open pose debugger' }).click();
  await page.waitForURL(/\/debug$/, { timeout: 30000 });
  const stage = page.locator('section[aria-label="Video with measured skeleton"]:visible');
  await stage.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="Video with measured skeleton"] video')].some((v) => v.offsetParent && v.readyState >= 2), null, { timeout: 30000 });
  const vf = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('span')].filter((s) => s.offsetParent && s.textContent === 'Valid / analysed frames');
    return spans.length ? spans[0].nextElementSibling.textContent : null;
  });
  check(5, vf === `${q.valid_frames} / ${q.analyzed_frames}` && q.analyzed_frames === poses.frames.length && q.valid_frames === poses.frames.filter((f) => f.valid).length,
    `debugger shows "${vf}" valid/analysed frames = API /poses (${poses.frames.length} frames, ${q.valid_frames} valid, coverage ${q.coverage})`);
  check(5, q.coverage >= 0.8, `real tracking coverage ${pct(q.coverage)} on the uploaded dance`);
  const K = Math.min(6, poses.frames.length - 1);
  const nextBtn = page.getByRole('button', { name: 'Next analysed frame' });
  for (let i = 0; i < K; i++) { await nextBtn.click(); await page.waitForTimeout(150); }
  const want = poses.frames[K];
  const badge = stage.getByText(/^t \d+\.\d{3} s · frame \d+$/);
  await page.waitForFunction((t) => [...document.querySelectorAll('section[aria-label="Video with measured skeleton"] div')].some((d) => d.offsetParent && d.textContent === t),
    `t ${want.t.toFixed(3)} s · frame ${want.frame}`, { timeout: 15000 }).catch(() => {});
  const badgeText = await badge.first().innerText().catch(() => '');
  check(5, badgeText === `t ${want.t.toFixed(3)} s · frame ${want.frame}`, `stepping ${K} analysed frames lands on API frame ${want.frame} at ${want.t.toFixed(3)} s (badge "${badgeText}")`);
  await page.waitForTimeout(400);
  const ink = await stage.locator('canvas').first().evaluate((c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  check(5, !want.valid || ink > 200, `measured skeleton drawn over the video at that frame (${ink} painted px, frame ${want.valid ? 'valid' : 'excluded'})`);
  await shot(page, '05-debug.png');
  await noteOverflow('debug');

  // ---- 6. Automatically suggested sections ------------------------------------------------------
  await page.getByRole('link', { name: /Back to dance/ }).click();
  await page.waitForURL(/\/studio\/projects\/[^/]+$/, { timeout: 30000 });
  await vis('section-chip').first().waitFor({ timeout: 30000 });
  let seg = await api(`/api/projects/${pid}/segments`);
  const chipLabels = await vis('section-chip').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  const want6 = seg.sections.map((s) => `${s.title}, ${clock(s.start)} to ${clock(s.end)}`);
  check(6, seg.sections.length >= 2 && seg.sections.every((s) => s.boundary_source === 'automatic'), `${seg.sections.length} automatically suggested sections (${seg.sections.map((s) => `${s.start}-${s.end}`).join(', ')})`);
  check(6, chipLabels.length === want6.length && chipLabels.every((l, i) => l.startsWith(want6[i])), `section chips equal the API (${chipLabels.join(' | ')})`);

  // ---- 7. Edit a boundary in the UI, reload, persisted ---------------------------------------------
  const before = seg.sections[0].end;
  await page.getByRole('button', { name: 'Edit sections' }).click();
  const handle = vis('boundary-handle').first();
  await handle.waitFor({ timeout: 10000 });
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight'); // +0.5 s
  const shown = Number(await handle.getAttribute('aria-valuenow'));
  await page.getByRole('button', { name: 'Save sections' }).click();
  await page.getByText('Sections saved').first().waitFor({ timeout: 30000 });
  await page.reload();
  await vis('section-chip').first().waitFor({ timeout: 30000 });
  seg = await api(`/api/projects/${pid}/segments`);
  const s0 = seg.sections[0], s1 = seg.sections[1];
  check(7, near(shown, before + 0.5, 0.01) && near(s0.end, shown, 0.01) && near(s1.start, s0.end, 1e-6),
    `boundary moved ${before} → ${s0.end} s and persisted after reload (handle showed ${shown})`);
  check(7, s0.boundary_source === 'manual' && s1.boundary_source === 'manual', `edited sections stored as manual (${s0.boundary_source}/${s1.boundary_source})`);
  const reloaded = await vis('section-chip').first().getAttribute('aria-label');
  check(7, reloaded.startsWith(`${s0.title}, ${clock(s0.start)} to ${clock(s0.end)}`), `reloaded page shows the edited boundary ("${reloaded}")`);
  await shot(page, '07-edited.png');

  // ---- 8. Loop, slow, mirror, step frames (Learn/Teacher Mode) -------------------------------------
  {
    // Shortest section keeps the loop test quick; it must not be the last (that one ends at the clip end).
    const cands = seg.sections.slice(0, -1).map((s, i) => ({ s, i })).sort((a, b) => (a.s.end - a.s.start) - (b.s.end - b.s.start));
    const { s: sec, i: idx } = cands[0];
    await vis('section-chip').nth(idx).click();
    await page.waitForFunction(() => document.querySelector('[data-testid=learn-video]').readyState >= 2, null, { timeout: 30000 });
    // Slow: switch to 1x and back to 0.5x through the speed radios.
    await page.getByRole('radio', { name: '1×' }).click();
    const r1 = await vis('learn-video').evaluate((v) => v.playbackRate);
    await page.getByRole('radio', { name: '0.5×' }).click();
    const r05 = await vis('learn-video').evaluate((v) => v.playbackRate);
    check(8, r1 === 1 && r05 === 0.5, `speed radios set the video rate (1× → ${r1}, 0.5× → ${r05})`);
    const loopOn = await page.getByRole('button', { name: 'Loop', exact: true }).getAttribute('aria-pressed');
    if (loopOn !== 'true') await page.getByRole('button', { name: 'Loop', exact: true }).click();
    await page.getByRole('button', { name: 'Play section' }).click();
    const len = sec.end - sec.start;
    const samples = await vis('learn-video').evaluate(async (v, { len }) => {
      const out = [];
      const tStart = performance.now();
      const limit = 6000 + (len / 0.5) * 2.4 * 1000; // count-in + two-plus loops at 0.5x
      await new Promise((res) => {
        const f = () => {
          out.push({ t: v.currentTime, w: performance.now(), r: v.playbackRate, p: v.paused });
          // Done once the playhead has wrapped and then played on for a third of the section.
          const wrapAt = out.findIndex((o, i) => i > 0 && o.t < out[i - 1].t - len / 2);
          const el = performance.now() - tStart;
          if ((wrapAt > 0 && out.at(-1).t - out[wrapAt].t > len / 3) || el > limit) res();
          else requestAnimationFrame(f);
        };
        f();
      });
      return out;
    }, { len });
    await page.getByRole('button', { name: 'Pause' }).click().catch(() => {});
    const playing = samples.filter((o) => !o.p);
    const ts = playing.map((o) => o.t);
    let wraps = 0;
    for (let i = 1; i < playing.length; i++) if (playing[i].t < playing[i - 1].t - len / 2) wraps++;
    const max = Math.max(...ts), min = Math.min(...ts);
    // The loop jumps back on the first video-frame callback at/after the end; on a loaded CI runner a
    // callback can arrive a frame or two late (seen: +0.074 s). Allow at most one analysed frame (1/12 s).
    check(8, playing.length > 30 && wraps >= 1 && max < sec.end + 1 / 12 && min >= sec.start - 0.05,
      `"${sec.title}" (${sec.start}-${sec.end} s) loops: ${wraps} wrap(s), playhead ${min.toFixed(3)}–${max.toFixed(3)} s, never more than one analysed frame past the end (${Math.max(0, max - sec.end).toFixed(3)} s over)`);
    // Media clock vs wall clock over a stretch without a wrap: ~0.5 s of video per second.
    let best = null;
    for (let i = 0, k = 0; i < playing.length; i = k) {
      k = i + 1;
      while (k < playing.length && playing[k].t >= playing[k - 1].t - 0.01) k++;
      const a = playing[i], b = playing[k - 1];
      if (!best || b.w - a.w > best.w) best = { w: b.w - a.w, m: b.t - a.t };
    }
    const rate = best && best.w > 0 ? best.m / (best.w / 1000) : 0;
    check(8, playing.every((o) => o.r === 0.5) && best.w > 1000 && rate > 0.38 && rate < 0.62, `slowed playback runs at ${rate.toFixed(2)}× real time over ${(best.w / 1000).toFixed(1)} s (playbackRate 0.5)`);

    // Mirror on/off.
    const mirror = page.getByRole('button', { name: 'Mirror', exact: true });
    const m0 = await vis('mirror-surface').getAttribute('data-mirrored');
    await mirror.click();
    const m1 = await vis('mirror-surface').getAttribute('data-mirrored');
    const tf1 = await vis('mirror-surface').evaluate((el) => `${getComputedStyle(el).scale} ${getComputedStyle(el).transform}`);
    await mirror.click();
    const m2 = await vis('mirror-surface').getAttribute('data-mirrored');
    const tf2 = await vis('mirror-surface').evaluate((el) => `${getComputedStyle(el).scale} ${getComputedStyle(el).transform}`);
    const flipped = (s) => /^-1 1\b|matrix\(-1/.test(s);
    check(8, m0 === 'true' && m1 === 'false' && m2 === 'true' && !flipped(tf1) && flipped(tf2), `mirror toggles the video (data-mirrored ${m0} → ${m1} → ${m2}; flipped ${flipped(tf2)})`);
    await shot(page, '08-learn-mirror.png');

    // Frame step: one analysed frame forward and back.
    const fstep = 1 / (poses.analysis_fps || 12);
    await page.getByLabel('Playhead').fill(String((sec.start + 0.5).toFixed(2)));
    await page.waitForTimeout(400);
    const tB = await vis('learn-video').evaluate((v) => v.currentTime);
    await page.getByRole('button', { name: 'Next analysed frame' }).click();
    await page.waitForTimeout(400);
    const tN = await vis('learn-video').evaluate((v) => v.currentTime);
    await page.getByRole('button', { name: 'Previous analysed frame' }).click();
    await page.waitForTimeout(400);
    const tP = await vis('learn-video').evaluate((v) => v.currentTime);
    const paused = await vis('learn-video').evaluate((v) => v.paused);
    check(8, paused && near(tN - tB, fstep, 0.01) && near(tN - tP, fstep, 0.01),
      `frame step ›/‹ moves exactly one analysed frame (${tB.toFixed(3)} → ${tN.toFixed(3)} → ${tP.toFixed(3)} s; 1/${poses.analysis_fps || 12} s = ${fstep.toFixed(3)})`);
  }

  // ---- 9-10. Upload a real learner attempt; real pose extraction ------------------------------------
  const waitAttempt = async (id) => {
    for (let i = 0; i < 300; i++) {
      const a = await api('/api/practice-sessions/' + id);
      if ((a.status === 'analyzed' && (a.score || i > 30)) || a.status === 'failed') return a;
      await sleep(1000);
    }
    throw new Error('attempt analysis timed out');
  };
  async function uploadHere(file) {
    // A click during hydration can be lost: retry the tab until the file picker is there.
    for (let i = 0; i < 10 && (await vis('attempt-file').count()) === 0; i++) {
      await vis('mode-upload').click();
      await page.waitForTimeout(500);
    }
    await vis('attempt-file').setInputFiles(file);
    await vis('submit-file').click();
    await page.waitForURL(/\/studio\/practice\/[^/?#]+$/, { timeout: 60000 });
    const id = page.url().split('/').pop().split(/[?#]/)[0];
    return { id, a: await waitAttempt(id) };
  }
  await vis('practice-full').click();
  await page.waitForURL(/\/practice$/, { timeout: 30000 });
  const { id: late, a: la } = await uploadHere(LATE);
  check(9, la.capture_source === 'upload' && la.target.segment_id === null && la.duration > 16 && la.duration < 17, `real learner attempt uploaded via the practice page (${path.basename(LATE)}, ${la.duration}s, full dance)`);
  check(10, la.status === 'analyzed', `attempt analysed by the worker (${la.status} ${la.error_code || ''}, tracking ${la.tracking_coverage})`);
  const lp = await api(`/api/practice-sessions/${late}/poses`);
  const lvalid = lp.frames.filter((f) => f.valid).length;
  check(10, lp.frames.length >= 150 && lvalid / lp.frames.length >= 0.8 && la.model_version === project.reference.model_version,
    `real learner pose: ${lp.frames.length} frames, ${lvalid} valid, same model as the reference (${la.model_version})`);

  // ---- 11. Align + play in sync ------------------------------------------------------------------
  await vis('side-by-side').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => {
    const r = [...document.querySelectorAll('[data-testid="review-reference"]')].find((v) => v.offsetParent);
    const l = [...document.querySelectorAll('[data-testid="review-learner"]')].find((v) => v.offsetParent);
    return r && l && r.readyState >= 2 && l.readyState >= 2;
  }, null, { timeout: 30000 });
  const al = (await api(`/api/practice-sessions/${late}/alignment`)).alignment;
  check(11, al.status === 'aligned' && al.frames.length > 50, `alignment computed: ${al.status}, ${al.frames.length} paired frames, mirror ${al.mirror && al.mirror.chosen}`);
  const follow = vis('review-follow-path');
  await follow.waitFor({ timeout: 30000 }).catch(() => {});
  check(11, (await follow.count()) === 1 && (await follow.getAttribute('aria-pressed')) === 'true', 'review plays along the matched moves by default');
  await vis('review-play').click();
  await page.waitForTimeout(1200);
  const syncs = [];
  for (let i = 0; i < 6; i++) {
    syncs.push(await page.evaluate(() => {
      const r = [...document.querySelectorAll('[data-testid="review-reference"]')].find((v) => v.offsetParent);
      const l = [...document.querySelectorAll('[data-testid="review-learner"]')].find((v) => v.offsetParent);
      return { ref: r.currentTime, learner: l.currentTime, playing: !r.paused && !l.paused };
    }));
    await page.waitForTimeout(500);
  }
  await vis('review-play').click();
  const errs = syncs.map((s) => Math.abs(s.ref - expectedRef(al.frames, s.learner)));
  const offs = syncs.map((s) => s.learner - s.ref);
  check(11, syncs.every((s) => s.playing) && syncs.at(-1).learner - syncs[0].learner > 2 && Math.max(...errs) < 0.25,
    `both videos play in sync along the alignment (${syncs.length} samples, max error ${Math.max(...errs).toFixed(3)} s)`);
  check(11, offs.every((o) => o > 0.2 && o < 0.6), `learner runs ~0.4 s behind the reference while playing (offsets ${offs.map((o) => o.toFixed(2)).join(', ')} s)`);
  await shot(vis('side-by-side'), '11-side-by-side.png');
  await vis('alignment-link').click();
  await page.waitForURL(/\/alignment$/, { timeout: 30000 });
  await vis('alignment-report').waitFor({ timeout: 30000 });
  const dots = await page.locator('[data-testid="alignment-path"]:visible circle').count();
  check(11, (await vis('alignment-report').getAttribute('data-status')) === al.status && dots === al.frames.length, `alignment page: status ${al.status}, path draws all ${dots} paired frames`);
  await shot(page, '11-alignment.png', { fullPage: true });
  await noteOverflow('alignment');
  await page.goBack();
  await page.waitForURL(/\/studio\/practice\/[^/]+$/, { timeout: 30000 });

  // ---- 12. Deterministic scores with confidence/coverage ---------------------------------------
  await vis('score-card').waitFor({ timeout: 60000 });
  const rep1 = await api(`/api/practice-sessions/${late}/report`);
  const rep2 = await api(`/api/practice-sessions/${late}/report`);
  const rl = rep1.report;
  check(12, ['scored', 'qualified'].includes(rl.status) && rl.overall != null, `attempt scored: ${rl.status} ${rl.overall} (${rl.version})`);
  check(12, JSON.stringify(rep1.report) === JSON.stringify(rep2.report) && rep1.cached && rep2.cached, 'report fetched twice is identical (stored, deterministic)');
  const shownOverall = (await vis('score-overall').innerText()).split('/')[0].trim();
  check(12, (await vis('score-card').getAttribute('data-status')) === rl.status && shownOverall === scoreText(rl.overall), `overall shown ${shownOverall} = report ${rl.overall}`);
  // The breakdown lives in the collapsed "How this score was worked out" section (redesign 2026-12-11).
  await vis('score-details').locator('summary').click();
  const comps = {};
  for (const key of Object.keys(rl.components)) {
    comps[key] = (await vis(`score-${key}`).locator('div').first().locator('span').last().innerText()).trim();
  }
  check(12, Object.entries(rl.components).every(([k, v]) => comps[k] === scoreText(v)), `component scores shown = report (${Object.entries(comps).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  const cov = await vis('score-coverage').evaluate((dl) => Object.fromEntries([...dl.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent])));
  check(12, cov['Confidence'] === pct(rl.coverage.confidence) && cov['Moments compared'] === `${rl.coverage.compared_frames}/${rl.coverage.reference_frames}` && cov['You tracked'] === pct(rl.coverage.learner_tracking),
    `confidence ${cov['Confidence']} and coverage (${cov['Moments compared']} moments, you tracked ${cov['You tracked']}) shown = report`);
  await shot(vis('score-card'), '12-score.png');

  // ---- 13. Real movement differences at the right times ------------------------------------------
  await vis('feedback-panel').waitFor({ timeout: 30000 });
  const fb = rl.feedback;
  const rows = vis('feedback-item');
  const nRows = await rows.count();
  const corrections = fb.items.filter((it) => CORRECTION.includes(it.severity));
  check(13, fb.status === 'ready' && nRows === fb.items.length && nRows >= 1, `${nRows} feedback items listed = report (${corrections.length} corrections: ${corrections.map((it) => `${it.category}/${it.body_part || '-'}@${it.learner_span[0]}s`).join(', ')})`);
  const rowData = await rows.evaluateAll((els) => els.map((e) => ({ id: e.dataset.id, start: Number(e.dataset.start), moment: Number(e.dataset.moment) })));
  check(13, rowData.every((r) => { const it = fb.items.find((x) => x.id === r.id); return it && near(it.replay.learner_start, r.start, 1e-6) && near(it.learner_time, r.moment, 1e-6); }), 'every listed item carries its report timestamp');
  // fixtures/fixture_manifest.json feedback_relations "fb-boy-late": a timing correction of +0.3..0.55 s.
  const timing = corrections.find((it) => it.category === 'timing' && it.measured_delta >= 0.3 && it.measured_delta <= 0.55);
  let timingMsg = '';
  if (timing) timingMsg = await page.locator(`[data-testid="feedback-item"][data-id="${timing.id}"]:visible`).getByTestId('feedback-message').innerText();
  check(13, Boolean(timing) && /behind/.test(timingMsg), `timing item says the learner is late by ${timing && timing.measured_delta} s: "${timingMsg}" (manifest fb-boy-late)`);
  if (corrections.length < 2) note(13, `only ${corrections.length} correction(s) on this attempt; the manifest guarantees just the timing one for boy_late_0_4s`);
  await shot(vis('feedback-panel'), '13-feedback.png');

  // ---- 14. Replay a difference --------------------------------------------------------------------
  {
    const pick = [...fb.items].sort((a, b) => (CORRECTION.includes(b.severity) - CORRECTION.includes(a.severity)) || ((a.replay.learner_end - a.replay.learner_start) - (b.replay.learner_end - b.replay.learner_start)))[0];
    const row = page.locator(`[data-testid="feedback-item"][data-id="${pick.id}"]:visible`);
    const win = pick.replay.learner_end - pick.replay.learner_start;
    await row.getByTestId('feedback-replay').click();
    await page.waitForTimeout(400);
    const learnerT = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="review-learner"]')].find((v) => v.offsetParent).currentTime);
    const during = await learnerT();
    const wasPlaying = await page.evaluate(() => ![...document.querySelectorAll('[data-testid="review-learner"]')].find((v) => v.offsetParent).paused);
    check(14, during >= pick.replay.learner_start - 0.05 && during <= pick.replay.learner_end + 0.05 && (wasPlaying || win < 0.5),
      `Replay "${pick.message}" plays the attempt inside ${pick.replay.learner_start}–${pick.replay.learner_end} s (at ${during.toFixed(2)} s)`);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="review-learner"]')].find((v) => v.offsetParent).paused, null, { timeout: (win + 15) * 1000 });
    const end = await learnerT();
    check(14, near(end, pick.replay.learner_end, 0.15), `replay stops at the window end (${end.toFixed(2)} vs ${pick.replay.learner_end})`);
    await shot(vis('side-by-side'), '14-replay-end.png');
  }
  await noteOverflow('review');

  // ---- 15. Practise the weakest section again -----------------------------------------------------
  const next = vis('practice-next');
  const nextSection = await next.getAttribute('data-section');
  const reason = await next.getAttribute('data-reason');
  const nextLabel = (await next.innerText()).replace(/\s*→\s*$/, '');
  check(15, reason === rep1.coach.practice_next.reason && (nextSection || null) === (rep1.coach.practice_next.segment_id || null), `coach's next step "${nextLabel}" = report (${reason} ${nextSection || ''})`);
  // Lowest-scoring section of this attempt, as the score card's per-section breakdown shows it.
  const scoredSecs = (rl.sections || []).filter((s) => s.status === 'scored' && s.overall != null);
  const lowest = scoredSecs.reduce((a, b) => (b.overall < a.overall ? b : a), scoredSecs[0]);
  let uiWeakest = null;
  if ((await vis('score-sections').count()) === 1) {
    const li = vis('score-sections').locator('li', { hasText: 'weakest' });
    if ((await li.count()) === 1) uiWeakest = (await li.innerText()).split('\n')[0];
  }
  await next.click();
  await page.waitForURL(/\/practice(\?|$)/, { timeout: 30000 });
  let target;
  if (nextSection) {
    target = seg.sections.find((s) => s.id === nextSection);
    const chip = page.getByRole('radio', { name: new RegExp(target.title) });
    await page.waitForFunction((t) => [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].some((e) => e.offsetParent && e.textContent.includes(t)), target.title, { timeout: 15000 }).catch(() => {});
    check(15, Boolean(uiWeakest) && uiWeakest.startsWith(target.title), `score card marks the same weakest section as the coach ("${uiWeakest}")`);
    check(15, page.url().includes(`section=${nextSection}`) && (await chip.getAttribute('aria-checked')) === 'true', `"Practise weakest section" opens the practice page with "${target.title}" selected`);
  } else {
    // The coach only names a weakest section when it clearly trails the strongest (SECTION_GAP);
    // otherwise its button offers the full dance. Open the lowest-scoring section the score card
    // marks as weakest, by hand.
    target = seg.sections.find((s) => lowest && s.id === lowest.id);
    note(15, `coach named no clearly weakest section (section scores ${scoredSecs.map((s) => `${s.title} ${s.overall}`).join(', ')}); opening the lowest-scoring one from the practice page`);
    // The score card uses the coach's gap too: with no clear weakest section it must name none.
    check(15, Boolean(target) && uiWeakest === null, `score card, like the coach, names no weakest section (shown: ${uiWeakest}; lowest ${target && target.title} ${lowest && lowest.overall})`);
    if (!target) throw new Error('no scored section to practise');
    await page.getByRole('radio', { name: new RegExp(target.title) }).click();
    check(15, (await page.getByRole('radio', { name: new RegExp(target.title) }).getAttribute('aria-checked')) === 'true', `practice page: "${target.title}" selected`);
  }
  const cut = path.join(OUT, `section_${target.id}.mp4`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', target.start.toFixed(3), '-i', GOOD,
    '-t', (target.end - target.start).toFixed(3), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', cut]);
  const { id: sec, a: sa } = await uploadHere(cut);
  const rs = (await api(`/api/practice-sessions/${sec}/report`)).report;
  check(15, sa.status === 'analyzed' && sa.target.segment_id === target.id && rs.window.segment_id === target.id && rs.overall != null,
    `real cut of "${target.title}" analysed and scored against that section (${rs.status} ${rs.overall})`);
  await vis('coach-panel').waitFor({ timeout: 30000 });

  // ---- 16. History shows the new attempt and the comparison -----------------------------------------
  const prog = await api(`/api/projects/${pid}/progress`);
  check(16, prog.attempts_total === 2 && prog.history.map((e) => e.id).join() === [late, sec].join(), `API history: ${prog.history.map((e) => `${e.target_title} ${e.overall}`).join(' → ')}`);
  const before16 = (rl.sections || []).find((s) => s.id === target.id);
  const secBlock = prog.sections.find((s) => s.id === target.id);
  if (before16 && before16.overall != null) note(16, `"${target.title}": ${Math.round(before16.overall)} inside the full-dance attempt → ${Math.round(rs.overall)} practised alone (Δ ${(rs.overall - before16.overall).toFixed(1)}, from stored scores)`);
  await page.goto(`${WEB}/studio/projects/${pid}/practice#progress`);
  const panel = vis('project-progress');
  await panel.waitFor({ timeout: 30000 });
  const full = panel.getByTestId('progress-full');
  const secRow = panel.getByTestId(`progress-section-${target.id}`);
  check(16, (await full.getAttribute('data-attempts')) === '1' && (await secRow.getAttribute('data-attempts')) === '1', 'progress panel: 1 full-dance attempt and 1 attempt at the section');
  check(16, (await secRow.getByTestId(`progress-section-${target.id}-best`).innerText()) === scoreText(secBlock.best.overall) && (await full.getByTestId('progress-full-best').innerText()) === scoreText(prog.full_dance.best.overall),
    `progress panel scores = API (full ${scoreText(prog.full_dance.best.overall)}, section ${scoreText(secBlock.best.overall)})`);
  await shot(panel, '16-progress.png');
  await page.goto(`${WEB}/studio`);
  await vis('progress-totals').waitFor({ timeout: 30000 });
  const card = vis('dance-progress').first();
  check(16, /Practice attempts\s*2/i.test(await vis('progress-totals').innerText()) && (await card.getAttribute('data-attempts')) === '2' &&
    (await card.getByTestId('dance-latest').innerText()) === scoreText(prog.latest.overall) && (await card.getByTestId('dance-best').innerText()) === scoreText(prog.best.overall),
  `dashboard: 2 attempts, latest ${scoreText(prog.latest.overall)}, best ${scoreText(prog.best.overall)} = API`);
  await shot(page, '16-dashboard.png', { fullPage: true });
  await noteOverflow('dashboard');

  // ---- 18 (before deletion). Another session can't see this user's private data --------------------
  const other = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H2 = { Authorization: 'Bearer ' + other };
  const status = async (p, h, init = {}) => (await fetch(WEB + p, { headers: h, ...init })).status;
  const mediaStatus = async (url) => (await fetch(WEB + url, { headers: { Range: 'bytes=0-99' } })).status;
  const media = {
    projectSource: (await api(`/api/projects/${pid}/media/source`)).url,
    projectCanonical: (await api(`/api/projects/${pid}/media/canonical`)).url,
    lateSource: (await api(`/api/practice-sessions/${late}/media/source`)).url,
    secSource: (await api(`/api/practice-sessions/${sec}/media/source`)).url,
  };
  const liveMedia = await Promise.all(Object.values(media).map(mediaStatus));
  check(17, liveMedia.every((s) => s === 200 || s === 206), `owner's signed media links work before deletion (${liveMedia.join(', ')})`);
  const privatePaths = [`/api/projects/${pid}`, `/api/projects/${pid}/poses`, `/api/projects/${pid}/segments`, `/api/projects/${pid}/media/source`, `/api/projects/${pid}/progress`,
    `/api/practice-sessions/${late}`, `/api/practice-sessions/${late}/poses`, `/api/practice-sessions/${late}/report`, `/api/practice-sessions/${late}/alignment`, `/api/practice-sessions/${late}/media/source`];
  const otherLive = await Promise.all(privatePaths.map((p) => status(p, H2)));
  check(18, otherLive.every((s) => s === 404), `another session gets 404 for the live dance, attempt, poses, report and media links (${otherLive.join(',')})`);
  const otherDel = await status(`/api/practice-sessions/${late}`, H2, { method: 'DELETE' });
  const otherList = await j(await fetch(WEB + '/api/projects', { headers: H2 }));
  check(18, otherDel === 404 && (await status(`/api/practice-sessions/${late}`, H)) === 200 && (otherList.items || otherList.projects || []).length === 0,
    `another session can't delete the attempt (${otherDel}) or list the dance; the owner still can`);
  note(18, 'a signed /api/media/<token> link is a short-lived (15 min) capability by design (spec section 23); other sessions cannot obtain one (404 above)');

  // ---- 17. Delete the section attempt and the project via the UI -----------------------------------
  await page.goto(`${WEB}/studio/projects/${pid}/practice`);
  const item = page.locator('[data-testid="attempt-list"]:visible li', { has: page.locator(`a[href="/studio/practice/${sec}"]`) });
  await item.waitFor({ timeout: 30000 });
  phase = 'deleted';
  await item.getByRole('button', { name: /^Delete attempt:/ }).click();
  await item.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForFunction((s) => !document.querySelector(`[data-testid="attempt-list"] a[href="/studio/practice/${s}"]`), sec, { timeout: 15000 });
  const secGone = await Promise.all([`/api/practice-sessions/${sec}`, `/api/practice-sessions/${sec}/poses`, `/api/practice-sessions/${sec}/report`].map((p) => status(p, H)));
  const secMedia = await mediaStatus(media.secSource);
  check(17, secGone.every((s) => s === 404) && [403, 404, 410].includes(secMedia), `section attempt deleted in the UI: API ${secGone.join(',')}, earlier media link ${secMedia}`);
  check(17, (await status(`/api/practice-sessions/${late}`, H)) === 200, 'the other attempt is untouched');

  await page.goto(`${WEB}/studio/projects/${pid}`);
  await page.getByRole('button', { name: 'Delete this dance' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForURL(/\/studio$/, { timeout: 30000 });
  await page.getByText('No dances yet').first().waitFor({ timeout: 30000 }).catch(() => {});
  const projGone = await Promise.all([...privatePaths, `/api/projects/${pid}/media/canonical`].map((p) => status(p, H)));
  const mediaGone = await Promise.all(Object.values(media).map(mediaStatus));
  check(17, projGone.every((s) => s === 404), `project deleted in the UI: dance, poses, sections, attempt, report, alignment all 404 (${projGone.join(',')})`);
  check(17, mediaGone.every((s) => [403, 404, 410].includes(s)), `media links fetched before deletion now fail (${mediaGone.join(', ')})`);
  const lib1 = await api('/api/projects');
  check(17, (lib1.items || lib1.projects || []).length === 0 && (await api('/api/progress')).totals.attempts === 0, 'library and progress are empty');

  // ---- 18 (after deletion). Deleted media stays unreachable for anyone ------------------------------
  const otherAfter = await Promise.all(privatePaths.map((p) => status(p, H2)));
  const otherMedia = await Promise.all(Object.values(media).map((u) => fetch(WEB + u, { headers: { ...H2, Range: 'bytes=0-99' } }).then((r) => r.status)));
  check(18, otherAfter.every((s) => s === 404) && otherMedia.every((s) => [403, 404, 410].includes(s)), `another session still gets 404 for the deleted data, and the old media links fail (${otherMedia.join(', ')})`);

  // ---- Finally ----------------------------------------------------------------------------------
  check('*', overflows.length === 0, `no horizontal overflow at 1440x900${overflows.length ? ': ' + overflows.join(', ') : ''}`);
  check('*', errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await browser.close();
  console.log(`run took ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (failures.length) {
    console.error(`ACCEPTANCE CHECK FAILED: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log('ACCEPTANCE CHECK OK');
})().catch((e) => {
  console.error('FAIL aborted: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
