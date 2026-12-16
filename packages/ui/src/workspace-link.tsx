'use client';

import { createContext, useContext, type ComponentType, type ComponentPropsWithoutRef } from 'react';

type WorkspaceLinkProps = ComponentPropsWithoutRef<'a'> & {
  href: string;
  onNavigate?: () => void;
};

const LinkContext = createContext<ComponentType<WorkspaceLinkProps> | null>(null);
export const WorkspaceLinkProvider = LinkContext.Provider;

export function WorkspaceLink({ onNavigate, ...props }: WorkspaceLinkProps) {
  const Link = useContext(LinkContext);
  return Link ? <Link {...props} onNavigate={onNavigate} /> : <a {...props} />;
}
