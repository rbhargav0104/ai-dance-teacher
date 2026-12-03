# How to test AI Dance Teacher

You only need a GitHub account (the one that owns this repo). Nothing to install.

## Option A — GitHub Codespaces (2 clicks, recommended)

1. Open **https://codespaces.new/rbhargav0104/ai-dance-teacher?quickstart=1** and press **Create codespace**
   (the default 2-core machine is fine and is covered by the free monthly Codespaces hours).
2. Wait for the first build (a few minutes the first time: it installs everything, downloads and
   verifies the pose model, and builds the web app). When the app is up, a browser tab opens on port 3000.
   If it doesn't: **Ports** tab → port **3000 · AI Dance Teacher** → globe icon.

The URL is private to your GitHub account and uses HTTPS, so the camera works. Reopening a stopped codespace
starts the app again automatically. If anything looks stuck, run `scripts/start.sh` in the codespace terminal
(it restarts the app and prints the last log lines if it can't start). Logs: `/tmp/adt/api.log`, `/tmp/adt/web.log`.

Delete the codespace from https://github.com/codespaces when you're done; that deletes all its data.

## Option B — Docker on your own computer

```bash
git clone https://github.com/rbhargav0104/ai-dance-teacher.git && cd ai-dance-teacher
docker compose up --build        # first build ~5 minutes; then open http://localhost:3000
```

This runs the production layout: PostgreSQL, the API, a separate analysis worker and the web app.
`docker compose down -v` wipes everything. (On a phone use Option A — a phone camera needs HTTPS.)

## What to try (about 10 minutes)

The status pill (top right) must say **STUDIO READY**. **LIMITED** means analysis is unavailable and the app
refuses to score rather than invent anything; that is a bug worth reporting in a test environment.

1. **Add a dance** — Studio → **Use this sample** on a licensed sample clip (or drag in your own dance video,
   ≤ 2 minutes). Press **Analyze Choreography**; in well under a minute it shows the measured skeleton,
   quality warnings and the teachable sections. Try **Edit sections**.
2. **Learn** — open Teacher Mode: the 3D avatar dances the measured moves section by section, with voice cues,
   speed control, loop and mirror. Works on phone too.
3. **Practise** — Practice → choose the full dance or a section →
   **Record with camera** (stand back so your whole body is in frame) or **Upload a video**.
   No time to dance? Upload one of the generated test attempts from
   [`fixtures/attempts/`](../fixtures/attempts) (download a file from GitHub, then upload it): `girl_good.mp4`
   scores high, `girl_late_0_4s.mp4` loses timing points, `girl_left_arm_out.mp4` gets a left-elbow note at ~8 s,
   `boy_wrong_dance.mp4` (a different dance) scores low. These are attempts at the **Earphones groove** sample.
   For the **Full-body studio groove** sample: `man_good.mp4` scores high with no corrections, `man_knees_bent.mp4`
   gets "Straighten your left knee" at ~24 s.
4. **Review** — score with its confidence, the coach summary, timestamped notes with **Replay**, the colored
   side-by-side overlay. Press **Practise weakest section** to loop on what needs work.
   **Two people in the video?** Upload [`fixtures/multi/duo_girl_left.mp4`](../fixtures/multi/duo_girl_left.mp4) as a
   dance or as an attempt: the app stops at "Who should we follow?", and everything after follows the person you pick
   (**Follow someone else** switches).
5. **Progress** — the studio dashboard shows latest / best / history per dance and section.
6. **Privacy** — delete an attempt or a dance; **Your data** panel on the studio page → retention choice and **Delete all my data**.

Things that are *expected*: a score is withheld or marked "low confidence" when you are partly out of frame
or the light is poor (it says why); very small or cropped dancers measure less precisely.

Please report anything that breaks, looks wrong or feels confusing — with the page and roughly what you did.
