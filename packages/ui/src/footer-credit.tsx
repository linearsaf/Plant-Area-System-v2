'use client';

function LinearSafMark() {
  return (
    <svg
      className="footer-credit-mark"
      width="17"
      height="17"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
    >
      <rect x="1" y="1" width="16" height="16" rx="4.25" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M4.7 5.5V12.5H8.1"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13.2 6.8C13.2 5.95 12.45 5.5 11.5 5.5C10.55 5.5 9.85 6.02 9.85 6.88C9.85 7.75 10.45 8.15 11.6 8.55C12.75 8.95 13.35 9.4 13.35 10.45C13.35 11.65 12.5 12.5 11.4 12.5C10.35 12.5 9.65 11.95 9.6 11.1"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FooterCredit() {
  const year = new Date(Date.now() + 7 * 3_600_000).getUTCFullYear();
  return (
    <a
      href="https://linearsaf.com"
      target="_blank"
      rel="noopener noreferrer"
      className="footer-credit"
      aria-label="Crafted by LinearSAF (buka di tab baru)"
    >
      <LinearSafMark />
      <span className="footer-credit-reveal" aria-hidden="true">
        <span className="footer-credit-reveal-inner">Crafted by</span>
      </span>
      <span className="footer-credit-brand">LinearSAF</span>
      <span className="footer-credit-sep" aria-hidden="true">
        ·
      </span>
      <span className="footer-credit-year" suppressHydrationWarning>
        {year}
      </span>
    </a>
  );
}
