export const sidebarPreferenceKey = 'plant-sidebar';
export const sidebarTabletQuery = '(max-width: 1279px)';

export function parseSidebarPreference(value: string | undefined) {
  return value === 'collapsed' || value === 'expanded' ? value : undefined;
}

export type SidebarPreference = NonNullable<ReturnType<typeof parseSidebarPreference>>;
