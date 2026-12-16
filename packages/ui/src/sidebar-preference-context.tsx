'use client';

import { createContext } from 'react';
import type { SidebarPreference } from './sidebar-preference';

export const SidebarPreferenceContext = createContext<SidebarPreference | undefined>(undefined);
export const SidebarPreferenceProvider = SidebarPreferenceContext.Provider;
