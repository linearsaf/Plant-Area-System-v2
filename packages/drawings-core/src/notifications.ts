// Notifikasi in-app per penerima (PRD §4.8). Ditulis dalam transaksi kejadian; `source_key` unik
// membuat retry tidak menggandakan. Status dibaca disimpan di server.
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  AppError,
  canDraw,
  notificationReadSchema,
  type Identity,
  type NotificationItem,
  type TaskItem,
} from '@plant/contracts';
import { notifications } from './postgres-schema';
import { before, db, decodeCursor, encodeCursor, parse, type Tx } from './support';

export type NotificationInput = {
  recipientId: string;
  kind: string;
  title: string;
  body: string;
  href: string;
  sourceKey: string;
};
/** Menyisipkan notifikasi; kejadian yang sama (source_key) tidak pernah tercatat dua kali. */
export async function notify(tx: Tx, actor: Pick<Identity, 'id'>, n: NotificationInput, at = new Date()) {
  if (!n.recipientId || n.recipientId === actor.id) return; // Tidak memberi tahu pelaku sendiri.
  await tx
    .insert(notifications)
    .values({
      id: randomUUID(),
      recipientId: n.recipientId,
      kind: n.kind,
      title: n.title.slice(0, 200),
      body: n.body.slice(0, 500),
      href: n.href.slice(0, 300),
      sourceKey: n.sourceKey.slice(0, 191),
      createdAt: at,
    })
    .onConflictDoNothing({ target: notifications.sourceKey });
}

const toItem = (r: typeof notifications.$inferSelect): NotificationItem => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  body: r.body,
  href: r.href,
  read: !!r.readAt,
  createdAt: r.createdAt.toISOString(),
});

export type TaskEntry = { task: TaskItem; notificationKeys?: string[] };

export async function taskNotifications(tx: Tx, actor: Identity, tasks: TaskEntry[]) {
  const keys = tasks.flatMap(({ notificationKeys }) => notificationKeys ?? []);
  if (!keys.length) return [];
  const rows = await tx
    .select()
    .from(notifications)
    .where(and(eq(notifications.recipientId, actor.id), inArray(notifications.sourceKey, keys)));
  const byKey = new Map(rows.map((row) => [row.sourceKey, row]));
  return tasks.flatMap(({ notificationKeys }) => {
    for (const key of notificationKeys ?? []) {
      const row = byKey.get(key);
      if (row) return [toItem(row)];
    }
    return [];
  });
}

export async function notificationPage(actor: Identity, params: URLSearchParams, defaultLimit = 50) {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const filter = params.get('filter') || 'all';
  if (filter !== 'all' && filter !== 'unread') throw AppError.technical(400, 'Filter tidak dikenal.');
  const cursor = decodeCursor(params.get('cursor'));
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(params.get('limit'))) || defaultLimit));
  const rows = await db()
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.recipientId, actor.id),
        filter === 'unread' ? isNull(notifications.readAt) : undefined,
        cursor ? before(notifications.createdAt, notifications.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toItem),
    nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

export async function listNotifications(actor: Identity, params: URLSearchParams) {
  const page = await notificationPage(actor, params);
  const [unread] = await db()
    .select({ n: sql<number>`COUNT(*)` })
    .from(notifications)
    .where(and(eq(notifications.recipientId, actor.id), isNull(notifications.readAt)));
  return { ...page, unread: Number(unread.n) };
}
/** Menandai notifikasi milik actor sebagai dibaca (ID tertentu atau semuanya). */
export async function markNotificationsRead(actor: Identity, input: unknown) {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const data = parse(notificationReadSchema, input);
  const result = await db()
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.recipientId, actor.id),
        isNull(notifications.readAt),
        data.all ? undefined : inArray(notifications.id, data.ids!),
      ),
    );
  return { updated: result.rowCount ?? 0 };
}
