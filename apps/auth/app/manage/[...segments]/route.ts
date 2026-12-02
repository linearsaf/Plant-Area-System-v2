import {
  identityForCookie,
  listUsers,
  createUser,
  updateUserAccess,
  setGrant,
  resetPassword,
  changePassword,
  updateProfile,
  updateUserProfile,
  authAudit,
  type AuthAuditScope,
  listApplications,
  setApplicationStatus,
  setAppGrant,
  requireYoloActor,
  yoloPreviewDeleteUsers,
  yoloDeleteUsers,
  yoloUpdateUser,
  yoloRevokeUserSessions,
  yoloClearLoginAttempts,
  authYoloUtilities,
  authYoloListTables,
  authYoloBrowseTable,
  authYoloUpdateTableRow,
  authYoloDeleteTableRows,
  authYoloRunUtility,
} from '@plant/auth-core';
import { AppError } from '@plant/contracts';
import { failure, readJson, verifyOrigin } from '@plant/server';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ segments: string[] }> };
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
function requireYoloHeader(request: Request) {
  if (request.headers.get('x-plant-yolo') !== '1') {
    throw new AppError(403, 'Aktifkan YOLO-MODE pada menu akun terlebih dahulu.', 'YOLO_MODE_REQUIRED');
  }
}
export async function GET(request: Request, context: Context) {
  try {
    const segments = (await context.params).segments,
      path = segments.join('/');
    const actor = await identityForCookie(request.headers.get('cookie') || '', path === 'me');
    if (path === 'me') return json({ identity: actor });
    if (path === 'admin/users') return json({ users: await listUsers(actor) });
    if (path === 'admin/applications') return json({ applications: await listApplications(actor) });
    if (path === 'admin/audit') {
      const sp = new URL(request.url).searchParams;
      const rows = await authAudit(actor, {
        before: sp.get('before') || undefined,
        beforeId: sp.get('beforeId') || undefined,
        scope: (sp.get('scope') || 'all') as AuthAuditScope,
        targetId: sp.get('targetId') || undefined,
        limit: 51,
      });
      const hasMore = rows.length > 50;
      const items = rows.slice(0, 50);
      const last = items.at(-1);
      return json({
        items,
        hasMore,
        nextBefore: hasMore && last ? last.createdAt.toISOString() : null,
        nextBeforeId: hasMore && last ? last.id : null,
      });
    }
    if (segments[0] === 'admin' && segments[1] === 'yolo') {
      requireYoloActor(actor);
      if (path === 'admin/yolo/tables') return json({ tables: await authYoloListTables(actor) });
      if (path === 'admin/yolo/utilities') return json({ utilities: authYoloUtilities });
      if (segments.length === 5 && segments[2] === 'tables' && segments[4] === 'rows') {
        const sp = new URL(request.url).searchParams;
        return json(
          await authYoloBrowseTable(actor, segments[3], {
            q: sp.get('q') || '',
            page: sp.has('page') ? Number(sp.get('page')) : 1,
            pageSize: sp.has('pageSize') ? Number(sp.get('pageSize')) : 25,
          }),
        );
      }
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    return failure(e);
  }
}
async function mutate(request: Request, context: Context) {
  try {
    verifyOrigin(request);
    const segments = (await context.params).segments,
      path = segments.join('/');
    const actor = await identityForCookie(request.headers.get('cookie') || '', path === 'password');
    if (segments[0] === 'admin' && segments[1] === 'yolo') {
      requireYoloActor(actor);
      requireYoloHeader(request);
      const body = await readJson(request, 65_536);
      if (request.method === 'POST') {
        if (path === 'admin/yolo/users/preview-delete')
          return json(await yoloPreviewDeleteUsers(actor, body.ids));
        if (path === 'admin/yolo/users/delete') return json(await yoloDeleteUsers(actor, body.ids));
        if (path === 'admin/yolo/users/revoke-sessions')
          return json(await yoloRevokeUserSessions(actor, body.ids));
        if (path === 'admin/yolo/login-attempts/clear')
          return json(
            await yoloClearLoginAttempts(actor, typeof body.key === 'string' ? body.key : undefined),
          );
        if (segments.length === 5 && segments[2] === 'tables') {
          if (segments[4] === 'update')
            return json(
              await authYoloUpdateTableRow(actor, segments[3], { key: body.key, patch: body.patch }),
            );
          if (segments[4] === 'delete')
            return json(await authYoloDeleteTableRows(actor, segments[3], { keys: body.keys }));
        }
        if (segments.length === 4 && segments[2] === 'utilities') {
          return json(await authYoloRunUtility(actor, segments[3]));
        }
      }
      if (request.method === 'PATCH' && segments.length === 4 && segments[2] === 'users') {
        return json(await yoloUpdateUser(actor, segments[3], body));
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    if (request.method !== 'POST') throw new AppError(404, 'Endpoint tidak ditemukan.');
    const body = await readJson(request, 8192);
    if (path === 'profile') await updateProfile(actor, body);
    else if (path === 'password') await changePassword(actor, body.currentPassword, body.newPassword);
    else if (path === 'admin/users') return json(await createUser(actor, body), 201);
    else if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'applications')
      await setApplicationStatus(actor, segments[2], body.status);
    else if (
      segments.length === 5 &&
      segments[0] === 'admin' &&
      segments[1] === 'users' &&
      segments[3] === 'grants'
    )
      await setAppGrant(actor, segments[2], segments[4], body.grant);
    else if (segments.length === 4 && segments[0] === 'admin' && segments[1] === 'users') {
      const id = segments[2];
      if (segments[3] === 'access') await updateUserAccess(actor, id, body);
      else if (segments[3] === 'grant') await setGrant(actor, id, body.grant);
      else if (segments[3] === 'password') await resetPassword(actor, id, body.password);
      else if (segments[3] === 'profile') await updateUserProfile(actor, id, body);
      else throw new AppError(404, 'Endpoint tidak ditemukan.');
    } else throw new AppError(404, 'Endpoint tidak ditemukan.');
    return json({ ok: true });
  } catch (e) {
    return failure(e);
  }
}
export const POST = mutate;
export const PATCH = mutate;
