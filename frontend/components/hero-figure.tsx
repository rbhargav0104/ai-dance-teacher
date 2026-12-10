/**
 * Illustrative stage dancer (owner redesign 2026-12-11). Purely decorative: it is not pose
 * output and carries no scores. Real movement comes from MediaPipe landmarks in the studio.
 */
export function HeroFigure() {
  return (
    <svg viewBox="0 0 400 480" className="h-full w-full" aria-hidden focusable="false">
      <defs>
        <radialGradient id="hero-spot" cx="50%" cy="42%" r="62%">
          <stop offset="0%" stopColor="#3d2f6e" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#3d2f6e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="hero-skin" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f3eeff" />
          <stop offset="100%" stopColor="#9483f0" />
        </linearGradient>
        <linearGradient id="hero-cloth" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ff8a6a" />
          <stop offset="100%" stopColor="#e0472a" />
        </linearGradient>
      </defs>
      <rect width="400" height="480" fill="url(#hero-spot)" />
      <ellipse cx="200" cy="436" rx="104" ry="14" fill="#000" opacity="0.45" />
      <ellipse cx="200" cy="436" rx="150" ry="22" fill="none" stroke="var(--color-lime)" strokeOpacity="0.4" strokeDasharray="3 7" />
      <g className="origin-center animate-drift">
        <g transform="translate(90 80) scale(1.1)" strokeLinecap="round" strokeLinejoin="round" fill="none">
          {/* motion trail of the raised arm */}
          <path d="M82 80 L52 86 L30 66" stroke="#c9beff" strokeWidth="16" opacity="0.14" />
          <path d="M82 80 L54 64 L36 36" stroke="#c9beff" strokeWidth="16" opacity="0.26" />
          <path d="M82 80 L56 50 L40 16" stroke="url(#hero-skin)" strokeWidth="17" />
          <path d="M90 154 L80 222 L74 320" stroke="url(#hero-skin)" strokeWidth="21" />
          <path d="M74 320 L58 323" stroke="#e0472a" strokeWidth="12" />
          <path d="M110 154 L138 230 L150 318" stroke="url(#hero-skin)" strokeWidth="21" />
          <path d="M150 318 L166 319" stroke="#e0472a" strokeWidth="12" />
          <path d="M76 74 Q100 63 124 74 L118 152 Q100 163 82 152 Z" fill="url(#hero-cloth)" stroke="none" />
          <path d="M118 80 L146 106 L170 88" stroke="url(#hero-skin)" strokeWidth="17" />
          <path d="M100 56 L100 70" stroke="url(#hero-skin)" strokeWidth="13" />
          <circle cx="100" cy="37" r="21" fill="url(#hero-skin)" stroke="none" />
        </g>
      </g>
    </svg>
  );
}
