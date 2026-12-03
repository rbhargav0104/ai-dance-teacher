// "Who should we follow?" browser check (spec amendment A2 exit gate, browser half).
//  - a real two-dancer video (fixtures/multi/duo_girl_left.mp4: girl left, boy right) is uploaded
//    and analysed by the real worker → the dance stops at the picker (no failure);
//  - desktop 1440x900: the picker shows the real frame with both detections outlined, the user
//    picks person 1 (left) → analysis re-runs → Learn Mode opens, "Following person 1 (left)",
//    and every measured frame's hips are on the left half;
//  - iPhone 13: "Follow someone else" → person 2 (right) → every measured frame on the right half;
//  - practice attempt (session 19): the same duo uploaded as an attempt on the girl's sample dance
//    through the practice page's file picker → the review page shows the picker; desktop picks
//    person 1 (the girl) → every attempt frame on the left, the score card shows the stored
//    report; iPhone 13 "Follow someone else" → person 2 (the boy) → every frame on the right, and
//    the boy (a different dance) scores lower than the girl on the stored reports;
//  - no console errors and no horizontal overflow anywhere.
// Needs a READY stack on :3000 and Playwright. Usage: node scripts/e2e/choose-dancer.cjs [outdir]
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const WEB = process.env.WEB || 'http://localhost:3000';
const OUT = path.resolve(process.argv[2] || '.');
const ROOT = path.resolve(__dirname, '..', '..');
const DUO = path.join(ROOT, 'fixtures', 'multi', 'duo_girl_left.mp4');
const GIRL_SAMPLE = 'mixkit_girl_earphones_28306';

const check = (ok, msg) => {
  if (!ok) throw new Error('FAILED: ' + msg);
  console.log('ok -', msg);
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const j = async (r) => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.json(); };
  const tok = (await j(await fetch(WEB + '/api/session', { method: 'POST' }))).token;
  const H = { Authorization: 'Bearer ' + tok };
  const waitStatus = async (id, wanted) => {
    for (let i = 0; i < 180; i++) {
      const p = await j(await fetch(WEB + '/api/projects/' + id, { headers: H }));
      if (wanted.includes(p.status)) return p;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('timed out waiting for ' + wanted.join('/'));
  };
  const sideOfFrames = async (id) => {
    const poses = await j(await fetch(WEB + `/api/projects/${id}/poses`, { headers: H }));
    const xs = poses.frames.filter((f) => f.valid).map((f) => {
      const lm = f.data.landmarks;
      return (lm[23][0] + lm[24][0]) / 2;
    });
    return { n: xs.length, left: xs.filter((x) => x < 0.5).length, right: xs.filter((x) => x >= 0.5).length };
  };

  // Upload + first analysis (real worker, real MediaPipe).
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(DUO)], { type: 'video/mp4' }), 'duo_girl_left.mp4');
  form.append('title', 'Two dancers');
  const created = await j(await fetch(WEB + '/api/projects', { method: 'POST', headers: H, body: form }));
  const id = created.id;
  await j(await fetch(WEB + `/api/projects/${id}/analysis`, { method: 'POST', headers: H }));
  const stopped = await waitStatus(id, ['needs_subject', 'analyzed', 'failed']);
  check(stopped.status === 'needs_subject' && stopped.error_code === 'choose_dancer', `two dancers → "Who should we follow?" (status ${stopped.status})`);
  check(stopped.reference.subject.candidates.length === 2, '2 real candidates offered');

  const browser = await chromium.launch();
  const errors = [];
  async function open(ctxOpts, name) {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((t) => localStorage.setItem('adt.session.v1', t), tok);
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(name + ': ' + m.text()));
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    await page.goto(`${WEB}/studio/projects/${id}`);
    return { ctx, page };
  }
  const noOverflow = async (page, label) => {
    const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(o <= 1, `${label}: no horizontal overflow (${o}px)`);
  };

  // ---- Desktop: pick the left dancer -----------------------------------------------------------
  {
    const { ctx, page } = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'desktop');
    await page.waitForSelector('[data-testid=subject-picker]');
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid=subject-picker] img');
      return img && img.complete && img.naturalWidth > 0;
    });
    check(await page.getByRole('heading', { name: 'Who should we follow?' }).isVisible(), 'picker heading visible');
    check((await page.locator('[data-testid^=subject-person-]').count()) === 2, 'two person buttons');
    await noOverflow(page, 'desktop picker');
    await page.screenshot({ path: path.join(OUT, 'desktop-picker.png'), fullPage: true });
    await page.getByTestId('subject-person-1').click();
    const p = await waitStatus(id, ['analyzed', 'failed']);
    check(p.status === 'analyzed', `left dancer analysed (${p.status} ${p.error_code || ''})`);
    check(p.reference.subject.choice.person === 1, 'choice stored: person 1');
    const side = await sideOfFrames(id);
    check(side.n > 40 && side.right === 0, `every measured frame follows the left dancer (${side.left} left / ${side.right} right)`);
    await page.reload();
    await page.waitForSelector('[data-testid=section-chip]');
    const following = await page.getByTestId('subject-following').textContent();
    check(/person 1 \(left\)/.test(following), `page says whom it follows: "${following.trim().slice(0, 80)}"`);
    await page.waitForTimeout(800);
    await noOverflow(page, 'desktop learn');
    await page.screenshot({ path: path.join(OUT, 'desktop-following-left.png'), fullPage: true });
    await ctx.close();
  }

  // ---- iPhone 13: follow someone else (the right dancer) ---------------------------------------
  {
    const { ctx, page } = await open({ ...devices['iPhone 13'] }, 'mobile');
    await page.waitForSelector('[data-testid=section-chip]');
    await page.getByTestId('follow-someone-else').click();
    await page.waitForSelector('[data-testid=subject-picker]');
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid=subject-picker] img');
      return img && img.complete && img.naturalWidth > 0;
    });
    check((await page.getByTestId('subject-person-1').getAttribute('aria-pressed')) === 'true', 'current choice marked');
    await noOverflow(page, 'mobile picker');
    await page.getByTestId('subject-picker').screenshot({ path: path.join(OUT, 'mobile-picker.png') });
    await page.getByTestId('subject-person-2').click();
    const p = await waitStatus(id, ['analyzed', 'failed']);
    // waitStatus may see the previous "analyzed" before the new job is queued: wait for person 2.
    let fresh = p;
    for (let i = 0; i < 120 && !(fresh.status === 'analyzed' && fresh.reference.subject.choice.person === 2 && fresh.reference.subject.followed); i++) {
      await new Promise((r) => setTimeout(r, 1000));
      fresh = await j(await fetch(WEB + '/api/projects/' + id, { headers: H }));
    }
    check(fresh.status === 'analyzed' && fresh.reference.subject.choice.person === 2, 'right dancer analysed');
    const side = await sideOfFrames(id);
    check(side.n > 40 && side.left === 0, `every measured frame follows the right dancer (${side.left} left / ${side.right} right)`);
    await page.reload();
    await page.waitForSelector('[data-testid=section-chip]');
    const following = await page.getByTestId('subject-following').textContent();
    check(/person 2 \(right\)/.test(following), 'mobile page follows person 2 (right)');
    await noOverflow(page, 'mobile learn');
    await page.screenshot({ path: path.join(OUT, 'mobile-following-right.png'), fullPage: true });
    await ctx.close();
  }

  // ---- Practice attempt with two people (A2 on the learner side) ------------------------------
  // The girl's sample dance, analysed by the real pipeline; the duo clip is uploaded as an attempt.
  const girl = await j(await fetch(WEB + '/api/projects/sample', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ sample_id: GIRL_SAMPLE }) }));
  const girlReady = await waitStatus(girl.id, ['analyzed', 'failed']);
  check(girlReady.status === 'analyzed', `girl sample analysed (${girlReady.status})`);
  const attempt = async (aid) => j(await fetch(WEB + '/api/practice-sessions/' + aid, { headers: H }));
  const waitAttempt = async (aid, done) => {
    let a;
    for (let i = 0; i < 240; i++) {
      a = await attempt(aid);
      if (done(a)) return a;
      if (a.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`attempt ${aid} stuck: ${a && a.status} ${a && a.error_code}`);
  };
  const attemptSide = async (aid) => {
    const poses = await j(await fetch(WEB + `/api/practice-sessions/${aid}/poses`, { headers: H }));
    const xs = poses.frames.filter((f) => f.valid).map((f) => (f.data.landmarks[23][0] + f.data.landmarks[24][0]) / 2);
    return { n: xs.length, left: xs.filter((x) => x < 0.5).length, right: xs.filter((x) => x >= 0.5).length };
  };
  const report = async (aid) => (await j(await fetch(WEB + `/api/practice-sessions/${aid}/report`, { headers: H }))).report;
  const pickerReady = async (page) => {
    await page.waitForSelector('[data-testid=subject-picker]', { timeout: 120000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid=subject-picker] img');
      return img && img.complete && img.naturalWidth > 0;
    });
  };
  const scoreShown = async (page, rep, label) => {
    await page.waitForSelector('[data-testid=score-overall], [data-testid=score-withheld]', { timeout: 90000 });
    if (rep.status === 'scored' || rep.status === 'qualified') {
      const shown = await page.getByTestId('score-overall').innerText();
      check(shown.includes(String(Math.round(rep.overall))), `${label}: score card shows the stored ${Math.round(rep.overall)} (${rep.status})`);
    } else {
      check(await page.getByTestId('score-withheld').isVisible(), `${label}: score withheld on screen as stored (${rep.status})`);
    }
  };
  let attemptId;
  let girlReport;
  {
    const { ctx, page } = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'desktop-attempt');
    await page.goto(`${WEB}/studio/projects/${girl.id}/practice`);
    for (let i = 0; i < 20 && (await page.locator('[data-testid=attempt-file]').count()) === 0; i++) {
      await page.getByTestId('mode-upload').click().catch(() => {});
      await page.waitForTimeout(500);
    }
    await page.getByTestId('attempt-file').setInputFiles(DUO);
    await page.getByTestId('submit-file').click();
    await page.waitForURL(/\/studio\/practice\/[^/]+$/, { timeout: 60000 });
    attemptId = page.url().split('/').pop().split(/[?#]/)[0];
    const stoppedA = await waitAttempt(attemptId, (a) => a.status === 'needs_subject');
    check(stoppedA.subject && stoppedA.subject.candidates.length === 2, 'two-person attempt → "Who should we follow?" with 2 candidates, nothing scored');
    const early = await fetch(WEB + `/api/practice-sessions/${attemptId}/report`, { headers: H });
    check(early.status === 409, `no report before a dancer is chosen (${early.status})`);
    await pickerReady(page);
    check((await page.locator('[data-testid=score-overall]').count()) === 0, 'no score on screen while the choice is open');
    await noOverflow(page, 'desktop attempt picker');
    await page.screenshot({ path: path.join(OUT, 'desktop-attempt-picker.png'), fullPage: true });
    await page.getByTestId('subject-person-1').click();
    const a1 = await waitAttempt(attemptId, (a) => a.status === 'analyzed' && a.subject && a.subject.choice && a.subject.choice.person === 1 && a.subject.followed);
    const side = await attemptSide(attemptId);
    check(side.n > 40 && side.right === 0, `attempt follows the girl on the left (${side.left} left / ${side.right} right, ${a1.status})`);
    girlReport = await report(attemptId);
    await scoreShown(page, girlReport, 'desktop, person 1');
    const following = await page.getByTestId('subject-following').textContent();
    check(/person 1 \(left\)/.test(following), `attempt page says whom it follows: "${following.trim().slice(0, 80)}"`);
    await noOverflow(page, 'desktop attempt review');
    await page.screenshot({ path: path.join(OUT, 'desktop-attempt-following-left.png'), fullPage: true });
    await ctx.close();
  }
  {
    const { ctx, page } = await open({ ...devices['iPhone 13'] }, 'mobile-attempt');
    await page.goto(`${WEB}/studio/practice/${attemptId}`);
    await page.getByTestId('follow-someone-else').click({ timeout: 60000 });
    await pickerReady(page);
    check((await page.getByTestId('subject-person-1').getAttribute('aria-pressed')) === 'true', 'attempt: current choice marked');
    await noOverflow(page, 'mobile attempt picker');
    await page.getByTestId('subject-person-2').click();
    await waitAttempt(attemptId, (a) => a.status === 'analyzed' && a.subject && a.subject.choice && a.subject.choice.person === 2 && a.subject.followed);
    const side = await attemptSide(attemptId);
    check(side.n > 40 && side.left === 0, `attempt now follows the boy on the right (${side.left} left / ${side.right} right)`);
    const boyReport = await report(attemptId);
    await scoreShown(page, boyReport, 'mobile, person 2');
    const g = girlReport.overall;
    const b = boyReport.overall;
    if (g != null && b != null) {
      check(g > b, `the boy (another dance) scores lower than the girl on the girl's dance (${b.toFixed(1)} < ${g.toFixed(1)})`);
    } else {
      console.log(`note - a score was withheld (girl ${girlReport.status}, boy ${boyReport.status}); relation not compared`);
    }
    await noOverflow(page, 'mobile attempt review');
    await page.screenshot({ path: path.join(OUT, 'mobile-attempt-following-right.png'), fullPage: true });
    await ctx.close();
  }

  await browser.close();
  check(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('CHOOSE DANCER CHECK OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
