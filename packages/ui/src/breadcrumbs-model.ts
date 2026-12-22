export type BreadcrumbItem = {
  label: string;
  href?: string;
  code?: boolean;
  /** Uses history.back() when document.referrer matches href on the same origin. */
  preferBack?: boolean;
};

export function resolveBreadcrumbs(
  items: readonly BreadcrumbItem[],
  options?: { showPortalHome?: boolean; includeHome?: boolean },
): BreadcrumbItem[] {
  const cleaned = items.filter((item) => item.label.trim().length > 0);
  if (!cleaned.length) return [];
  const includeHome = options?.includeHome !== false && !!options?.showPortalHome;
  const withHome =
    includeHome && cleaned[0].href !== '/' ? [{ label: 'Beranda', href: '/' }, ...cleaned] : cleaned;
  if (withHome.length < 2) return [];
  return withHome.map((item, index) => {
    if (index === withHome.length - 1 && 'href' in item) {
      const { href: _href, preferBack: _preferBack, ...rest } = item;
      return rest;
    }
    return item;
  });
}

export function shouldUseHistoryBack(href: string, referrer: string, origin: string): boolean {
  if (!referrer || !origin) return false;
  try {
    const from = new URL(referrer);
    const target = new URL(href, origin);
    return from.origin === origin && from.pathname === target.pathname;
  } catch {
    return false;
  }
}
