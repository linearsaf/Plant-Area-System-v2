'use client';

import { createContext, useContext } from 'react';

const WorkspaceHomeContext = createContext(false);
export const WorkspaceHomeProvider = WorkspaceHomeContext.Provider;

export function useShowPortalHome() {
  return useContext(WorkspaceHomeContext);
}
