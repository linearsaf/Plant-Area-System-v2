'use client';

import { Fragment, type MouseEvent, type ReactNode } from 'react';
import { resolveBreadcrumbs, shouldUseHistoryBack, type BreadcrumbItem } from './breadcrumbs-model';
import { useShowPortalHome } from './workspace-home-context';
import { WorkspaceLink } from './workspace-link';

export function Breadcrumbs({
  items,
  includeHome = true,
  fallback = null,
}: {
  items: readonly BreadcrumbItem[];
  includeHome?: boolean;
  fallback?: ReactNode;
}) {
  const showPortalHome = useShowPortalHome();
  const resolved = resolveBreadcrumbs(items, { showPortalHome, includeHome });
  if (resolved.length < 2) return <>{fallback}</>;
  return (
    <nav className="breadcrumbs" aria-label="Lokasi halaman">
      {resolved.map((item, index) => {
        const isCurrent = index === resolved.length - 1;
        const className = item.code ? 'breadcrumbs-label code-text' : 'breadcrumbs-label';
        const onClick =
          item.preferBack && item.href
            ? (event: MouseEvent<HTMLAnchorElement>) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
                  return;
                }
                if (!shouldUseHistoryBack(item.href!, document.referrer, location.origin)) return;
                event.preventDefault();
                history.back();
              }
            : undefined;
        return (
          <Fragment key={`${index}:${item.href ?? ''}:${item.label}`}>
            {index > 0 && (
              <span className="breadcrumbs-sep" aria-hidden="true">
                /
              </span>
            )}
            {isCurrent || !item.href ? (
              <strong className={className} aria-current={isCurrent ? 'page' : undefined} title={item.label}>
                {item.label}
              </strong>
            ) : (
              <WorkspaceLink className={className} href={item.href} onClick={onClick} title={item.label}>
                {item.label}
              </WorkspaceLink>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}
