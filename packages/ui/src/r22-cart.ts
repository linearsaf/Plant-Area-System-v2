'use client';
import type { MaterialSearchResult } from '@plant/contracts';
export type CartLine = {
  material: MaterialSearchResult;
  quantity: string;
  mode?: 'base' | 'sap' | 'custom';
  sapUnit?: string;
  packSize?: string;
  r22Unit?: string;
};
export type CartDraft = {
  hec: string;
  wo: string;
  note: string;
  sourceRef: string;
  onbehalf: boolean;
  requesterName: string;
  requesterNik: string;
  reservationNo: string;
  equipmentNo: string;
  functionalLocation: string;
  costCenter: string;
  requiredDate: string;
  lines: CartLine[];
  pending?: { fingerprint: string; key: string };
};
export const emptyCart = (type?: 'consume' | 'return' | 'picklist'): CartDraft => ({
  hec: '',
  wo: '',
  note: '',
  sourceRef: '',
  onbehalf: type === 'consume' || type === 'return',
  requesterName: '',
  requesterNik: '',
  reservationNo: '',
  equipmentNo: '',
  functionalLocation: '',
  costCenter: '',
  requiredDate: '',
  lines: [],
});
export const cartLineKey = (line: Pick<CartLine, 'material'>) => line.material.id;
export const cartKey = (userId: string, type: string) => `r22-cart:${userId}:${type}`;
const memory = new Map<string, CartDraft>();
export function readCart(key: string): CartDraft {
  const defaultType = key.endsWith(':consume') ? 'consume' : key.endsWith(':return') ? 'return' : undefined;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (
      value &&
      typeof value === 'object' &&
      Array.isArray(value.lines) &&
      value.lines.length <= 100 &&
      value.lines.every(
        (l: CartLine) => typeof l?.material?.id === 'string' && typeof l.quantity === 'string',
      )
    ) {
      const { workArea: _discardWorkArea, ...rest } = value as Record<string, unknown>;
      const draft: CartDraft = {
        ...emptyCart(defaultType),
        ...rest,
        lines: (value.lines as Array<CartLine & { borrowedFromArea?: unknown }>).map(
          ({ borrowedFromArea: _discardBorrow, mode, sapUnit, packSize, r22Unit, ...line }) => ({
            ...line,
            ...(mode === 'base' || mode === 'sap' || mode === 'custom' ? { mode } : {}),
            ...(typeof sapUnit === 'string' ? { sapUnit } : {}),
            ...(typeof packSize === 'string' ? { packSize } : {}),
            ...(typeof r22Unit === 'string' ? { r22Unit } : {}),
          }),
        ),
      };
      memory.set(key, draft);
      return draft;
    }
  } catch {}
  return memory.get(key) || emptyCart(defaultType);
}
export function writeCart(key: string, draft: CartDraft) {
  memory.set(key, draft);
  try {
    sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {}
  window.dispatchEvent(new Event('r22-cart-change'));
}
export function removeCart(key: string) {
  memory.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {}
  window.dispatchEvent(new Event('r22-cart-change'));
}
export function clearR22Carts() {
  memory.clear();
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith('r22-cart:')) sessionStorage.removeItem(key);
  } catch {}
  window.dispatchEvent(new Event('r22-cart-change'));
}
export function cartCount(userId: string, type: string) {
  // Old location-specific drafts are deliberately excluded.
  return readCart(cartKey(userId, type)).lines.length;
}
