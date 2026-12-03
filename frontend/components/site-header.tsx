import Link from "next/link";

import { StatusPill } from "./studio-status";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/60 bg-studio/75 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-8">
        <Link href="/" className="group flex min-w-0 shrink items-center gap-2.5" aria-label="AI Dance Teacher home">
          <Mark />
          <span className="whitespace-nowrap max-[379px]:sr-only font-display text-[12px] font-semibold uppercase tracking-[0.12em] text-ink sm:text-sm sm:tracking-[0.18em]">
            AI Dance <span className="text-lime">Teacher</span>
          </span>
        </Link>
        <nav aria-label="Main" className="flex shrink-0 items-center gap-2 sm:gap-3">
          <Link
            href="/studio"
            aria-label="Your dances"
            className="flex size-9 items-center justify-center rounded-full border border-line text-muted transition hover:border-lime hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime sm:size-auto sm:px-3.5 sm:py-1.5 sm:text-xs"
          >
            <LibraryIcon />
            <span className="hidden sm:inline">Your dances</span>
          </Link>
          <StatusPill />
        </nav>
      </div>
    </header>
  );
}

function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="hidden size-7 shrink-0 max-[379px]:block sm:block" aria-hidden>
      <rect width="32" height="32" rx="9" className="fill-raised" />
      <g stroke="var(--color-lime)" strokeWidth="2.2" strokeLinecap="round" fill="none">
        <path d="M16 11v8M16 13l-6-3M16 13l5 4M16 19l-4 7M16 19l6 5" />
      </g>
      <circle cx="16" cy="7.5" r="2.6" fill="var(--color-lime)" />
    </svg>
  );
}

function LibraryIcon() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 sm:hidden" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="2" y="2" width="5" height="5" rx="1.2" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" />
    </svg>
  );
}
