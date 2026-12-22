import { canConsume, canDraw, type AppId, type Identity, type PortalSummary } from '@plant/contracts';
import type { IconName } from './icon';

export type PortalQuickActionItem =
  | {
      id: string;
      kind: 'search';
      scope: 'drawing' | 'material';
      label: string;
      appId: AppId;
      appName: string;
      icon: IconName;
    }
  | {
      id: string;
      kind: 'link';
      label: string;
      href: string;
      appId: AppId;
      appName: string;
      icon: IconName;
      context?: string;
    };

export function extractBagEquipmentCode(href?: string): string | undefined {
  if (!href) return undefined;
  const match = href.match(/\/bag-filter\/equipment\/([a-z0-9-]+)(?:[/?#]|$)/i);
  return match ? match[1].toUpperCase() : undefined;
}

export function buildPortalQuickActions({
  identity,
  apps,
  states,
  writable,
  hasFixtureGrants = false,
}: {
  identity: Identity;
  apps: ReadonlyArray<{ id: AppId; name: string }>;
  states: Record<string, { status: 'loading' | 'ready' | 'error'; summary?: PortalSummary }>;
  writable: ReadonlySet<AppId>;
  hasFixtureGrants?: boolean;
}): PortalQuickActionItem[] {
  const byId = new Map(apps.map((app) => [app.id, app]));
  const items: PortalQuickActionItem[] = [];

  // 1. Cari Drawing (read access is enough)
  const drawingsApp = byId.get('drawings');
  if (drawingsApp) {
    items.push({
      id: 'search-drawing',
      kind: 'search',
      scope: 'drawing',
      label: 'Cari Drawing',
      appId: 'drawings',
      appName: drawingsApp.name,
      icon: 'drawing',
    });
  }

  // 2. Cari Material (read access is enough)
  const consumablesApp = byId.get('consumables');
  if (consumablesApp) {
    items.push({
      id: 'search-material',
      kind: 'search',
      scope: 'material',
      label: 'Cari Material',
      appId: 'consumables',
      appName: consumablesApp.name,
      icon: 'handTruck',
    });
  }

  // 3. Catat penggantian (Bag Filter write access)
  const bagApp = byId.get('bag-filter');
  if (bagApp && writable.has('bag-filter')) {
    const summaryAction = states['bag-filter']?.summary?.action;
    const bagGrant = identity.grants.find((g) => g.appId === 'bag-filter');
    const firstCode = bagGrant?.equipment[0];
    const href =
      summaryAction?.href ?? (firstCode ? `/bag-filter/equipment/${firstCode.toLowerCase()}` : '/bag-filter');
    const context = summaryAction?.context ?? extractBagEquipmentCode(summaryAction?.href);
    items.push({
      id: 'bag-replacement',
      kind: 'link',
      label: summaryAction?.label ?? 'Catat penggantian',
      href,
      appId: 'bag-filter',
      appName: bagApp.name,
      icon: summaryAction?.icon ?? 'plus',
      ...(context ? { context } : {}),
    });
  }

  // 4. Daily Inspection (Compressed Air Supply inspect access)
  const casApp = byId.get('compressed-air');
  if (casApp && writable.has('compressed-air')) {
    const summaryAction = states['compressed-air']?.summary?.action;
    items.push({
      id: 'cas-inspection',
      kind: 'link',
      label: summaryAction?.label ?? 'Daily Inspection',
      href: summaryAction?.href ?? '/compressed-air/inspection',
      appId: 'compressed-air',
      appName: casApp.name,
      icon: summaryAction?.icon ?? 'air',
      ...(summaryAction?.context ? { context: summaryAction.context } : {}),
    });
  }

  // Fill remaining slots (max 4) with relevant R22 / Drawing write actions when Bag/CAS are absent
  if (items.length < 4 && consumablesApp && writable.has('consumables')) {
    const summaryAction = states['consumables']?.summary?.action;
    const fallback: PortalSummary['action'] = canConsume(identity, 'issue')
      ? { label: 'Consume Order', href: '/consumables/consume', icon: 'issue' }
      : canConsume(identity, 'receive')
        ? { label: 'Penerimaan Picklist', href: '/consumables/picklist', icon: 'receipt' }
        : hasFixtureGrants
          ? { label: 'Consume Order', href: '/consumables/consume', icon: 'issue' }
          : undefined;
    const chosen = summaryAction ?? fallback;
    if (chosen) {
      items.push({
        id: 'consumables-write',
        kind: 'link',
        label: chosen.label,
        href: chosen.href,
        appId: 'consumables',
        appName: consumablesApp.name,
        icon: chosen.icon,
        ...(chosen.context ? { context: chosen.context } : {}),
      });
    }
  }

  if (items.length < 4 && drawingsApp && writable.has('drawings')) {
    const drawingsGrant = identity.grants.find((g) => g.appId === 'drawings');
    const isDrawingViewer = !hasFixtureGrants && drawingsGrant?.role === 'viewer';
    if (!isDrawingViewer) {
      const summaryAction = states['drawings']?.summary?.action;
      const fallback: PortalSummary['action'] = canDraw(identity, 'drawing.create')
        ? { label: 'Buat drawing', href: '/drawings/new', icon: 'plus' }
        : canDraw(identity, 'request.create')
          ? { label: 'Drawing Request', href: '/drawings/requests/new', icon: 'drawing' }
          : canDraw(identity, 'tasks')
            ? { label: 'Tugas saya', href: '/drawings/tasks', icon: 'drawing' }
            : hasFixtureGrants
              ? { label: 'Buat drawing', href: '/drawings/new', icon: 'plus' }
              : undefined;
      const chosen = summaryAction ?? fallback;
      if (chosen) {
        items.push({
          id: 'drawings-write',
          kind: 'link',
          label: chosen.label,
          href: chosen.href,
          appId: 'drawings',
          appName: drawingsApp.name,
          icon: chosen.icon,
          ...(chosen.context ? { context: chosen.context } : {}),
        });
      }
    }
  }

  return items.slice(0, 4);
}
