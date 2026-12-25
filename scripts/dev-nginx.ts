// Dev Nginx routing helper used by scripts/dev.ts.
// Since Phase 6D, 100% of API routes (/api/*, /auth/api/*, /auth/manage/*, and all /<app>/api/*
// including YOLO workbenches) are served natively by plant_worker_upstream and legacy Next.js
// API routes have been retired.

export function devRustDirectRoutesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.DEV_RUST_DIRECT_ROUTES?.trim().toLowerCase();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') {
    throw Error(
      'DEV_RUST_DIRECT_ROUTES=off tidak lagi didukung sejak Phase 6D karena seluruh API Next.js telah dipensiunkan ke plant-worker.',
    );
  }
  throw Error('DEV_RUST_DIRECT_ROUTES harus on.');
}

export function applyDevDirectRoutes(template: string, enabled: boolean): string {
  if (!enabled) {
    throw Error(
      'DEV_RUST_DIRECT_ROUTES=off tidak lagi didukung sejak Phase 6D karena seluruh API Next.js telah dipensiunkan ke plant-worker.',
    );
  }
  return template.replace(/\r\n/g, '\n');
}
