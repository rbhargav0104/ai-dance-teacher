"use client";

import { useState } from "react";

import { ApiError, deleteEverything, setRetention } from "@/lib/api";
import { RETENTION_OPTIONS } from "@/lib/progress";
import type { Retention } from "@/lib/types";

/** Retention choice + delete-everything (spec 26: clear delete actions, documented retention). */
export function PrivacyPanel({ retention, onChanged }: { retention: Retention; onChanged: () => void }) {
  const [value, setValue] = useState<Retention>(retention);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const choose = async (v: Retention) => {
    const before = value;
    setValue(v);
    setSaving(true);
    setNote(null);
    try {
      const res = await setRetention(v);
      setNote(
        res.videos_removed > 0
          ? `Saved. Removed the videos of ${res.videos_removed} older attempt${res.videos_removed === 1 ? "" : "s"}; their scores stay.`
          : "Saved.",
      );
      onChanged();
    } catch (err) {
      setValue(before);
      setNote(err instanceof ApiError ? err.message : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="privacy-title" className="mt-14 rounded-3xl border border-line p-5 sm:p-8" data-testid="privacy-panel">
      <h2 id="privacy-title" className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
        Your data
      </h2>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        Your videos, landmarks and scores are private to this browser&apos;s session and are never used for training. Dances keep their video until
        you delete them; for practice attempts you can choose how long videos are kept.
      </p>
      <fieldset className="mt-5" disabled={saving}>
        <legend className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Keep attempt videos</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Keep attempt videos">
          {RETENTION_OPTIONS.map((o) => (
            <label
              key={o.value}
              className={`flex cursor-pointer flex-col rounded-2xl border px-4 py-3 transition has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-lime ${
                value === o.value ? "border-lime bg-lime/10" : "border-line hover:border-lime/50"
              }`}
            >
              <input
                type="radio"
                name="retention"
                value={o.value}
                checked={value === o.value}
                onChange={() => void choose(o.value)}
                className="sr-only"
                data-testid={`retention-${o.value}`}
              />
              <span className={`text-sm font-semibold ${value === o.value ? "text-lime" : "text-ink"}`}>{o.label}</span>
              <span className="mt-0.5 text-xs text-muted">{o.detail}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {note && (
        <p className="mt-3 text-sm text-ink" role="status" data-testid="privacy-note">
          {note}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line/70 pt-5">
        {confirm ? (
          <>
            <span className="text-sm text-ink">Delete every dance, attempt, score and video? This can&apos;t be undone.</span>
            <button type="button" onClick={() => setConfirm(false)} className="rounded-full px-4 py-2 text-sm text-muted hover:text-ink">
              Keep my data
            </button>
            <button
              type="button"
              disabled={deleting}
              data-testid="delete-everything-confirm"
              onClick={async () => {
                setDeleting(true);
                try {
                  await deleteEverything();
                  setConfirm(false);
                  setNote("Everything was deleted. You're starting fresh.");
                  setValue("keep_until_deleted");
                  onChanged();
                } catch (err) {
                  setNote(err instanceof ApiError ? err.message : "Delete failed. Try again.");
                } finally {
                  setDeleting(false);
                }
              }}
              className="rounded-full bg-danger px-4 py-2 text-sm font-semibold text-studio disabled:opacity-60"
            >
              {deleting ? "Deleting…" : "Delete everything"}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirm(true)} className="text-sm text-muted underline-offset-4 hover:text-danger hover:underline" data-testid="delete-everything">
            Delete all my data
          </button>
        )}
      </div>
    </section>
  );
}
