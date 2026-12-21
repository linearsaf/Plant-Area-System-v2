// Dashboard plant, detail area dan detail aset (PRD §9, CAS-DS-001..005, CAS-PV-003).
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  AppError,
  canCas,
  casArea,
  casAreaScope,
  casAvailability,
  casFindings,
  casHeadroom,
  casNumber,
  casPlantAvailability,
  casThresholdParameters,
  casUnitState,
  classifyPressure,
  meterIntervals,
  pressureMargin,
  wibDate,
  type CasAreaDefinition,
  type CasEquipmentKind,
  type CasFinding,
  type Identity,
} from '@plant/contracts';
import { activeAt, asOfDate } from './inspection';
import { equipmentView } from './master';
import {
  latestReadings,
  limitsAt,
  limitsResolver,
  overOf,
  unitsOn,
  type Limits,
  type Unit,
  type VerifiedReading,
} from './observations';
import { breakdowns, equipment, meterEvents, relationships, revisions, sessions, watchlist } from './schema';
import { dateParam, db, isUuid, iso, requireArea, requireCas, watchOpenAt } from './support';

type Event = typeof breakdowns.$inferSelect;

/** Tanggal dashboard: bawaan hari ini (WIB); tanggal yang belum berjalan ditolak. */
export function dashboardDate(input: string | null | undefined) {
  const today = wibDate();
  const date = input ? dateParam(input) : today;
  if (date > today) throw new AppError(400, 'Tanggal belum berjalan.');
  return { date, today, at: asOfDate(date) };
}

function dryerState(status: string | null | undefined, breakdown: boolean) {
  if (breakdown) return 'breakdown';
  return status === 'load' || status === 'no-load' || status === 'breakdown' ? status : 'unknown';
}
const values = (r: VerifiedReading) => ({
  status: r.status,
  pressureBar: r.pressureBar,
  elementOutletC: r.elementOutletC,
  outputC: r.outputC,
  runningHours: r.runningHours,
  pdpC: r.pdpC,
  inletC: r.inletC,
  outletC: r.outletC,
  condensate: r.condensate,
  remarks: r.remarks,
});
const readingView = (r: VerifiedReading) => ({
  id: r.id,
  date: r.businessDate,
  measuredAt: r.measuredAt.toISOString(),
  sessionId: r.sessionId,
  revision: r.revision,
  submittedByName: r.submittedByName,
  ...values(r),
});
const eventView = (e: Event) => ({
  id: e.id,
  startedAt: e.startedAt.toISOString(),
  endedAt: iso(e.endedAt),
  reason: e.reason,
  pic: e.pic,
});

/**
 * Ringkasan satu aset pada tanggal: status hanya dari bacaan tanggal itu (asumsi A-05), breakdown aktif
 * as-of menang, dan bacaan lama ditampilkan terpisah sebagai observasi terakhir (CAS-DS-003).
 */
function unitSummary(
  u: Unit,
  readings: VerifiedReading[] | undefined,
  event: Event | undefined,
  date: string,
) {
  const last = readings?.[0] ?? null;
  const current = last && last.businessDate === date ? last : null;
  const kind = u.kind as CasEquipmentKind;
  return {
    id: u.id,
    sec: u.displaySec,
    kind,
    state:
      kind === 'compressor'
        ? casUnitState(current?.status, !!event)
        : kind === 'dryer'
          ? dryerState(current?.status, !!event)
          : null,
    current: !!current,
    last: last ? readingView(last) : null,
    breakdown: event ? eventView(event) : null,
  };
}
export type UnitSummary = ReturnType<typeof unitSummary>;
type Resolve = Awaited<ReturnType<typeof limitsResolver>>;
/** Bacaan terakhir diberi tanda field yang melewati threshold pada tanggal bacaan itu (audit X-02). */
function flagLast<S extends { last: ReturnType<typeof readingView> | null }>(
  u: Unit,
  s: S,
  resolve: Resolve,
) {
  return { ...s, last: s.last ? { ...s.last, over: overOf(u, s.last, resolve(u, s.last.date)) } : null };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
/** PV: bacaan terverifikasi terakhir, minimum, margin, delta dari bacaan sebelumnya dan kesegaran. */
function pressureSummary(
  area: CasAreaDefinition,
  vessel: Unit | undefined,
  readings: VerifiedReading[] | undefined,
  limits: Limits | undefined,
  date: string,
) {
  if (!vessel) return null;
  const minimum = limits?.pv_min_bar ?? null;
  const [last, prev] = (readings ?? []).filter((r) => r.pressureBar !== null);
  const value = casNumber(last?.pressureBar),
    m = casNumber(minimum),
    before = casNumber(prev?.pressureBar);
  return {
    id: vessel.id,
    sec: vessel.displaySec,
    minimum,
    /** Referensi tanpa tanggal dari PRD §6; tidak pernah ditampilkan sebagai bacaan inspeksi. */
    reference: area.referenceBar,
    reading:
      last && value !== null
        ? {
            value: last.pressureBar!,
            date: last.businessDate,
            measuredAt: last.measuredAt.toISOString(),
            current: last.businessDate === date,
            margin: m === null ? null : pressureMargin(value, m),
            low: m === null ? null : classifyPressure(value, m) === 'low',
            previous:
              prev && before !== null
                ? { value: prev.pressureBar!, date: prev.businessDate, delta: round3(value - before) }
                : null,
          }
        : null,
  };
}

/** Bacaan terverifikasi tanggal terpilih saja (bacaan lama tidak dianggap terkini) dalam bentuk temuan. */
function currentInputs(u: Unit, latest: Map<string, VerifiedReading[]>, date: string) {
  const last = latest.get(u.id)?.[0];
  const reading = last && last.businessDate === date ? last : null;
  return [
    { id: u.id, sec: u.displaySec, kind: u.kind as CasEquipmentKind, areaId: u.areaId },
    reading ? { ...values(reading), id: reading.id, measuredAt: reading.measuredAt.toISOString() } : null,
  ] as const;
}
export function currentFindings(
  units: Unit[],
  latest: Map<string, VerifiedReading[]>,
  limits: Map<string, Limits>,
  date: string,
): CasFinding[] {
  return units.flatMap((u) => casFindings(...currentInputs(u, latest, date), limits.get(u.id) ?? {}));
}

async function activeEvents(unitIds: string[], at: Date) {
  if (!unitIds.length) return [] as Event[];
  return db()
    .select()
    .from(breakdowns)
    .where(and(inArray(breakdowns.equipmentId, unitIds), activeAt(at)));
}

function areaSummary(
  def: CasAreaDefinition,
  units: Unit[],
  latest: Map<string, VerifiedReading[]>,
  events: Event[],
  limits: Map<string, Limits>,
  date: string,
) {
  const summary = (u: Unit) =>
    unitSummary(
      u,
      latest.get(u.id),
      events.find((e) => e.equipmentId === u.id),
      date,
    );
  const compressors = units.filter((u) => u.kind === 'compressor').map(summary);
  const dryers = units.filter((u) => u.kind === 'dryer').map(summary);
  const vessel = units.find((u) => u.kind === 'vessel');
  return {
    id: def.id,
    label: def.label,
    line: def.line,
    availability: casAvailability(compressors.map((c) => c.state!)),
    compressors,
    dryers,
    pressure: pressureSummary(
      def,
      vessel,
      vessel && latest.get(vessel.id),
      vessel && limits.get(vessel.id),
      date,
    ),
    breakdowns: {
      compressor: compressors.filter((c) => c.breakdown).length,
      dryer: dryers.filter((d) => d.breakdown).length,
    },
  };
}

/** Dashboard plant: availability tertimbang, PV per area, breakdown, cakupan inspeksi dan Watchlist (CAS-DS-001/002). */
export async function plantDashboard(actor: Identity, dateInput: string | null) {
  requireCas(actor);
  const { date, today, at } = dashboardDate(dateInput);
  const scope = casAreaScope(actor);
  const units = await unitsOn(scope, date);
  const ids = units.map((u) => u.id);
  const [events, latest, limits, daySessions, open] = await Promise.all([
    activeEvents(ids, at),
    latestReadings(ids, { to: date }, 2),
    limitsAt(units, at),
    db()
      .select()
      .from(sessions)
      .where(and(eq(sessions.businessDate, date), inArray(sessions.areaId, scope))),
    db()
      .select({ item: watchlist, sec: equipment.displaySec })
      .from(watchlist)
      .innerJoin(equipment, eq(equipment.id, watchlist.equipmentId))
      .where(and(inArray(watchlist.areaId, scope), watchOpenAt(at)))
      .orderBy(watchlist.startedAt),
  ]);
  const findings = currentFindings(units, latest, limits, date).map((f) => ({
    ...f,
    registeredId:
      open.find((o) => o.item.equipmentId === f.equipmentId && o.item.parameter === f.parameter)?.item.id ??
      null,
  }));
  const areas = scope.map((id) => {
    const s = daySessions.find((r) => r.areaId === id);
    return {
      ...areaSummary(
        casArea(id)!,
        units.filter((u) => u.areaId === id),
        latest,
        events,
        limits,
        date,
      ),
      session: s ? { status: s.status, ownerName: s.ownerName, submittedAt: iso(s.submittedAt) } : null,
      findings: findings.filter((f) => f.areaId === id).length,
    };
  });
  const submitted = daySessions.filter((s) => s.status === 'submitted');
  return {
    date,
    today,
    totals: {
      availability: casPlantAvailability(areas.map((a) => a.availability)),
      units: {
        compressor: units.filter((u) => u.kind === 'compressor').length,
        dryer: units.filter((u) => u.kind === 'dryer').length,
        vessel: units.filter((u) => u.kind === 'vessel').length,
      },
      breakdowns: {
        compressor: areas.reduce((n, a) => n + a.breakdowns.compressor, 0),
        dryer: areas.reduce((n, a) => n + a.breakdowns.dryer, 0),
      },
      coverage: { submitted: submitted.length, total: scope.length },
      lowPressure: areas.filter((a) => a.pressure?.reading?.current && a.pressure.reading.low).length,
      watchlist: { manual: open.length, findings: findings.length },
      lastSubmittedAt: iso(
        submitted.reduce<Date | null>(
          (m, s) => (s.submittedAt && (!m || s.submittedAt > m) ? s.submittedAt : m),
          null,
        ),
      ),
    },
    areas,
    /** Temuan tanggal terpilih; `registeredId` = item Watchlist terbuka untuk aset + parameter yang sama. */
    findings,
    watchItems: open.map(({ item: w, sec }) => ({
      id: w.id,
      equipmentId: w.equipmentId,
      sec,
      areaId: w.areaId,
      parameter: w.parameter,
      finding: w.finding,
      startedAt: w.startedAt.toISOString(),
      pic: w.pic,
    })),
    /** Jarak bacaan tanggal terpilih ke threshold suhu/PDP yang berlaku, paling dekat atau sudah lewat dulu. */
    headroom: units
      .filter((u) => u.kind !== 'vessel')
      .flatMap((u) => casHeadroom(...currentInputs(u, latest, date), limits.get(u.id) ?? {}))
      .sort((a, b) => a.margin - b.margin),
  };
}

function resolveArea(actor: Identity, areaId: string) {
  requireArea(actor, areaId);
  const def = casArea(areaId);
  if (!def) throw new AppError(404, 'Area tidak ditemukan.');
  return def;
}

/** Detail area: roster lengkap, bacaan terakhir per aset, PV dan konteks RMK (CAS-DS-004/005). */
export async function areaDetail(actor: Identity, areaId: string, dateInput: string | null) {
  requireCas(actor);
  const def = resolveArea(actor, areaId);
  const { date, today, at } = dashboardDate(dateInput);
  const units = await unitsOn([def.id], date);
  const ids = units.map((u) => u.id);
  const from = wibDate(new Date(`${date}T00:00:00+07:00`).getTime() - 29 * 86_400_000);
  const [events, latest, limits, [session], context] = await Promise.all([
    activeEvents(ids, at),
    latestReadings(ids, { to: date }, 2),
    limitsAt(units, at),
    db()
      .select()
      .from(sessions)
      .where(and(eq(sessions.areaId, def.id), eq(sessions.businessDate, date))),
    def.line
      ? db()
          .select({
            date: sql<string>`to_char(${sessions.businessDate}::timestamp, 'YYYY-MM-DD')`,
            rawMill: revisions.rawMill,
            coolingTower: revisions.coolingTower,
            flow: revisions.flow,
            measuredAt: revisions.measuredAt,
          })
          .from(sessions)
          .innerJoin(
            revisions,
            and(eq(revisions.sessionId, sessions.id), eq(revisions.revision, sessions.currentRevision)),
          )
          .where(
            and(
              eq(sessions.areaId, def.id),
              eq(sessions.status, 'submitted'),
              sql`${sessions.businessDate} BETWEEN ${from} AND ${date}`,
            ),
          )
          .orderBy(desc(sessions.businessDate))
      : Promise.resolve([]),
  ]);
  const summary = areaSummary(def, units, latest, events, limits, date);
  const resolve = await limitsResolver(units);
  const unitOf = (id: string) => units.find((u) => u.id === id)!;
  return {
    date,
    today,
    ...summary,
    compressors: summary.compressors.map((c) => flagLast(unitOf(c.id), c, resolve)),
    dryers: summary.dryers.map((d) => flagLast(unitOf(d.id), d, resolve)),
    vessel: def.vessel,
    session: session
      ? { status: session.status, ownerName: session.ownerName, submittedAt: iso(session.submittedAt) }
      : null,
    findings: currentFindings(units, latest, limits, date),
    /** Konteks Raw Mill / Cooling Tower hanya untuk RMK1/RMK2 Process; 30 hari terakhir, celah tetap terlihat. */
    context: def.line
      ? context.map((c) => ({
          date: c.date,
          rawMill: c.rawMill,
          coolingTower: c.coolingTower,
          flow: c.flow === null ? null : String(Number(c.flow)),
          measuredAt: c.measuredAt.toISOString(),
        }))
      : null,
    contextFrom: from,
  };
}

const HISTORY = 30;
/** Detail aset: bacaan terakhir dan riwayat, breakdown, meter event, Watchlist dan aset terkait (CAS-DS-005). */
export async function equipmentDetail(actor: Identity, id: string, dateInput: string | null) {
  requireCas(actor);
  if (!isUuid(id)) throw new AppError(404, 'Aset tidak ditemukan.');
  const [unit] = await db().select().from(equipment).where(eq(equipment.id, id));
  if (!unit) throw new AppError(404, 'Aset tidak ditemukan.');
  requireArea(actor, unit.areaId, 'Aset');
  const { date, today, at } = dashboardDate(dateInput);
  const links = await db()
    .select()
    .from(relationships)
    .where(
      unit.kind === 'dryer' ? eq(relationships.dryerId, unit.id) : eq(relationships.compressorId, unit.id),
    )
    .orderBy(desc(relationships.effectiveFrom));
  const activeLinks = links.filter((l) => l.effectiveFrom <= date && (!l.endedOn || l.endedOn > date));
  const relatedIds = activeLinks.map((l) => (unit.kind === 'dryer' ? l.compressorId : l.dryerId));
  const allLinkedIds = [...new Set(links.map((l) => (unit.kind === 'dryer' ? l.compressorId : l.dryerId)))];
  const [history, events, meters, items, linkedUnits, limits, resolve] = await Promise.all([
    latestReadings([unit.id], { to: date }, HISTORY),
    db()
      .select()
      .from(breakdowns)
      .where(eq(breakdowns.equipmentId, unit.id))
      .orderBy(desc(breakdowns.startedAt))
      .limit(20),
    db()
      .select()
      .from(meterEvents)
      .where(eq(meterEvents.equipmentId, unit.id))
      .orderBy(desc(meterEvents.occurredAt)),
    db()
      .select()
      .from(watchlist)
      .where(eq(watchlist.equipmentId, unit.id))
      .orderBy(desc(watchlist.startedAt))
      .limit(20),
    allLinkedIds.length
      ? db().select().from(equipment).where(inArray(equipment.id, allLinkedIds))
      : Promise.resolve([] as Unit[]),
    limitsAt([unit], at),
    limitsResolver([unit]),
  ]);
  const readings = history.get(unit.id) ?? [];
  const active = events.find((e) => e.startedAt <= at && (!e.endedAt || e.endedAt > at));
  const [relatedLatest, relatedEvents] = await Promise.all([
    latestReadings(relatedIds, { to: date }, 1),
    activeEvents(relatedIds, at),
  ]);
  const intervals =
    unit.kind === 'compressor'
      ? meterIntervals(
          readings
            .filter((r) => r.runningHours !== null)
            .map((r) => ({ at: r.measuredAt, value: Number(r.runningHours) })),
          meters.map((m) => ({
            at: m.occurredAt,
            before: m.meterBefore === null ? null : Number(m.meterBefore),
            after: Number(m.meterAfter),
          })),
        )
      : [];
  const def = casArea(unit.areaId)!;
  return {
    date,
    today,
    unit: equipmentView(unit),
    summary: flagLast(unit, unitSummary(unit, readings, active, date), resolve),
    pressure: unit.kind === 'vessel' ? pressureSummary(def, unit, readings, limits.get(unit.id), date) : null,
    /** Hanya threshold yang berlaku untuk jenis aset ini; threshold area mencakup semua jenis. */
    limits: Object.fromEntries(
      Object.entries(limits.get(unit.id) ?? {}).filter(
        ([p]) => casThresholdParameters[p as keyof typeof casThresholdParameters]?.kind === unit.kind,
      ),
    ) as Limits,
    readings: readings.map((r) => ({
      ...readingView(r),
      over: overOf(unit, r, resolve(unit, r.businessDate)),
    })),
    meter: {
      last: intervals.at(-1) ?? null,
      flagged: intervals.filter((i) => i.flagged),
    },
    breakdowns: events.map((e) => ({
      ...eventView(e),
      activeOnDate: e.startedAt <= at && (!e.endedAt || e.endedAt > at),
      resolutionAction: e.resolutionAction,
      resolvedBy: e.resolvedBy,
    })),
    meterEvents: meters.map((m) => ({
      id: m.id,
      type: m.type,
      occurredAt: m.occurredAt.toISOString(),
      meterBefore: m.meterBefore === null ? null : String(Number(m.meterBefore)),
      meterAfter: String(Number(m.meterAfter)),
      notes: m.notes,
      createdByName: m.createdByName,
    })),
    watchlist: items.map((w) => ({
      id: w.id,
      parameter: w.parameter,
      finding: w.finding,
      status: w.status,
      startedAt: w.startedAt.toISOString(),
      closedAt: iso(w.closedAt),
      pic: w.pic,
    })),
    /** Aset terkait hanya bila relasi dikonfigurasi; tidak ada pasangan yang ditebak (UAT-55). */
    related: activeLinks.map((l) => {
      const other = linkedUnits.find((u) => u.id === (unit.kind === 'dryer' ? l.compressorId : l.dryerId))!;
      return {
        relationshipId: l.id,
        ...unitSummary(
          other,
          relatedLatest.get(other.id),
          relatedEvents.find((e) => e.equipmentId === other.id),
          date,
        ),
      };
    }),
    relationships: links.map((l) => ({
      id: l.id,
      otherId: unit.kind === 'dryer' ? l.compressorId : l.dryerId,
      otherSec: linkedUnits.find((u) => u.id === (unit.kind === 'dryer' ? l.compressorId : l.dryerId))
        ?.displaySec,
      effectiveFrom: l.effectiveFrom,
      endedOn: l.endedOn,
      createdByName: l.createdByName,
    })),
    canManage: canCas(actor, 'manage'),
    canWatch: canCas(actor, 'watch'),
  };
}

// Dipakai summary Portal: availability plant hari ini.
export async function plantAvailabilityToday(actor: Identity, dateInput: string | null = null) {
  const scope = casAreaScope(actor);
  const { date, at } = dashboardDate(dateInput);
  const units = (await unitsOn(scope, date)).filter((u) => u.kind === 'compressor');
  const ids = units.map((u) => u.id);
  const [events, latest] = await Promise.all([activeEvents(ids, at), latestReadings(ids, { to: date }, 1)]);
  const states = units.map((u) =>
    casUnitState(
      latest.get(u.id)?.[0]?.businessDate === date ? latest.get(u.id)![0].status : null,
      events.some((e) => e.equipmentId === u.id),
    ),
  );
  return {
    availability: casAvailability(states),
    activeBreakdowns: events.length,
    unknown: states.filter((state) => state === 'unknown').length,
    breakdown: states.filter((state) => state === 'breakdown').length,
  };
}
export type PlantDashboard = Awaited<ReturnType<typeof plantDashboard>>;
export type AreaDetail = Awaited<ReturnType<typeof areaDetail>>;
export type EquipmentDetail = Awaited<ReturnType<typeof equipmentDetail>>;
