import { AppError } from '@plant/contracts';
import { failure, proxyAuthManagement } from '@plant/server';
export const dynamic = 'force-dynamic';
async function handler(request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    const path = (await context.params).path.join('/');
    if (
      !/^(users|audit|applications|applications\/(bag-filter|consumables|drawings|compressed-air)|users\/[a-zA-Z0-9-]{1,36}\/(access|grant|password|profile|grants\/(bag-filter|consumables|drawings|compressed-air))|yolo\/(tables|tables\/[a-z_]{1,64}\/(rows|update|delete)|utilities|utilities\/[a-z0-9-]{1,64}|users\/(preview-delete|delete|revoke-sessions|[a-zA-Z0-9-]{1,36})|login-attempts\/clear))$/.test(
        path,
      )
    )
      throw new AppError(404, 'Endpoint tidak tersedia.');
    return await proxyAuthManagement(request, `admin/${path}`);
  } catch (e) {
    return failure(e);
  }
}
export const GET = handler;
export const POST = handler;
export const PATCH = handler;
