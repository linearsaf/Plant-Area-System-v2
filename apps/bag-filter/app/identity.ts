import { headers } from 'next/headers';
import { fetchIdentity, pageIdentity } from '@plant/server';
import { cache } from 'react';

const readIdentity = cache(fetchIdentity);

export function bagPageIdentity(returnTo: string) {
  return pageIdentity(returnTo, false, readIdentity);
}

export async function bagShellIdentity() {
  try {
    return await readIdentity((await headers()).get('cookie') || '', false);
  } catch {
    // Each page handles authentication failures with its own return URL and error boundary.
    return null;
  }
}
