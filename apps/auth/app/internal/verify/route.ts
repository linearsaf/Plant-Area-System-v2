import { identityForCookie } from '@plant/auth-core';
import {
  AppError,
  hasPermission,
  canCas,
  canConsume,
  canDraw,
  safeReturnTo,
  passwordChangePath,
} from '@plant/contracts';
import { failure, verifyInternal } from '@plant/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    verifyInternal(request);
    const identity = await identityForCookie(request.headers.get('cookie') || '');
    const app = request.headers.get('x-plant-app');
    if (
      app !== 'portal' &&
      app !== 'bag-filter' &&
      app !== 'consumables' &&
      app !== 'drawings' &&
      app !== 'compressed-air'
    )
      throw new AppError(403, 'Aplikasi tidak dikenal.');
    if (app === 'compressed-air' && !canCas(identity, 'read'))
      throw new AppError(403, 'Akses Compressed Air Supply belum diberikan.');
    if (app === 'consumables' && !canConsume(identity, 'read'))
      throw new AppError(403, 'Akses Consumable Room belum diberikan.');
    if (app === 'drawings' && !canDraw(identity, 'read'))
      throw new AppError(403, 'Akses Drawing Control belum diberikan.');
    if (app === 'bag-filter' && !hasPermission(identity, 'read'))
      throw new AppError(403, 'Akses Bag Filter belum diberikan.');
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError && e.code === 'PASSWORD_CHANGE_REQUIRED')
      return new Response(null, {
        status: 401,
        headers: { 'X-Auth-Redirect': passwordChangePath(request.headers.get('x-original-uri')) },
      });
    if (e instanceof AppError && e.status === 401)
      return new Response(null, {
        status: 401,
        headers: {
          'X-Auth-Redirect': `/auth/login?returnTo=${encodeURIComponent(safeReturnTo(request.headers.get('x-original-uri')))}`,
        },
      });
    return failure(e);
  }
}
