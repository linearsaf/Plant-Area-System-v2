import type { CasAreaId, CasEquipmentKind } from './compressed-air';
import type {
  CasAvailability,
  CasFinding,
  CasHeadroom,
  CasThresholdParameter,
  MeterInterval,
} from './compressed-air-analytics';

export type CasReadingOver = { field: string; limit: number };

export type CasReadingView = {
  id: string;
  date: string;
  measuredAt: string;
  sessionId: string;
  revision: number;
  submittedByName: string;
  status: string | null;
  pressureBar: string | null;
  elementOutletC: string | null;
  outputC: string | null;
  runningHours: string | null;
  pdpC: string | null;
  inletC: string | null;
  outletC: string | null;
  condensate: string | null;
  remarks: string | null;
};

export type CasReadingViewWithOver = CasReadingView & {
  over: CasReadingOver[];
};

export type CasEventView = {
  id: string;
  startedAt: string;
  endedAt: string | null;
  reason: string;
  pic: string;
};

export type CasDryerState = 'load' | 'no-load' | 'breakdown' | 'unknown';

export type CasUnitSummary = {
  id: string;
  sec: string;
  kind: CasEquipmentKind;
  state: string | null;
  current: boolean;
  last: CasReadingView | null;
  breakdown: CasEventView | null;
};

export type CasUnitSummaryWithOver = Omit<CasUnitSummary, 'last'> & {
  last: CasReadingViewWithOver | null;
};

export type CasPressureSummary = {
  id: string;
  sec: string;
  minimum: string | null;
  reference: string;
  reading: {
    value: string;
    date: string;
    measuredAt: string;
    current: boolean;
    margin: number | null;
    low: boolean | null;
    previous: { value: string; date: string; delta: number } | null;
  } | null;
};

export type CasSessionSummary = {
  status: string;
  ownerName: string | null;
  submittedAt: string | null;
};

export type CasAreaSummary = {
  id: CasAreaId;
  label: string;
  line: 1 | 2 | null;
  availability: CasAvailability;
  compressors: CasUnitSummary[];
  dryers: CasUnitSummary[];
  pressure: CasPressureSummary | null;
  breakdowns: { compressor: number; dryer: number };
};

export type CasFindingWithRegistered = CasFinding & {
  registeredId: string | null;
};

export type PlantDashboard = {
  date: string;
  today: string;
  totals: {
    availability: CasAvailability;
    units: { compressor: number; dryer: number; vessel: number };
    breakdowns: { compressor: number; dryer: number };
    coverage: { submitted: number; total: number };
    lowPressure: number;
    watchlist: { manual: number; findings: number };
    lastSubmittedAt: string | null;
  };
  areas: (CasAreaSummary & {
    session: CasSessionSummary | null;
    findings: number;
  })[];
  findings: CasFindingWithRegistered[];
  watchItems: {
    id: string;
    equipmentId: string;
    sec: string;
    areaId: string;
    parameter: string;
    finding: string;
    startedAt: string;
    pic: string;
  }[];
  headroom: CasHeadroom[];
};

export type AreaDetail = Omit<CasAreaSummary, 'compressors' | 'dryers'> & {
  date: string;
  today: string;
  compressors: CasUnitSummaryWithOver[];
  dryers: CasUnitSummaryWithOver[];
  vessel: string;
  session: CasSessionSummary | null;
  findings: CasFinding[];
  context:
    | {
        date: string;
        rawMill: string | null;
        coolingTower: string | null;
        flow: string | null;
        measuredAt: string;
      }[]
    | null;
  contextFrom: string;
};

export type CasEquipmentView = {
  id: string;
  areaId: string;
  areaLabel: string;
  sec: string;
  kind: string;
  name: string | null;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  installedOn: string | null;
  commissionedOn: string | null;
  specs: string | null;
  hostAssetId: string | null;
  effectiveFrom: string;
  retiredOn: string | null;
  version: number;
};

export type EquipmentDetail = {
  date: string;
  today: string;
  unit: CasEquipmentView;
  summary: CasUnitSummaryWithOver;
  pressure: CasPressureSummary | null;
  limits: Partial<Record<CasThresholdParameter, string>>;
  readings: CasReadingViewWithOver[];
  meter: {
    last: MeterInterval | null;
    flagged: MeterInterval[];
  };
  breakdowns: (CasEventView & {
    activeOnDate: boolean;
    resolutionAction: string | null;
    resolvedBy: string | null;
  })[];
  meterEvents: {
    id: string;
    type: string;
    occurredAt: string;
    meterBefore: string | null;
    meterAfter: string;
    notes: string;
    createdByName: string;
  }[];
  watchlist: {
    id: string;
    parameter: string;
    finding: string;
    status: string;
    startedAt: string;
    closedAt: string | null;
    pic: string;
  }[];
  related: (CasUnitSummary & { relationshipId: string })[];
  relationships: {
    id: string;
    otherId: string;
    otherSec: string | undefined;
    effectiveFrom: string;
    endedOn: string | null;
    createdByName: string;
  }[];
  canManage: boolean;
  canWatch: boolean;
};

export type HistoryPage = {
  from: string;
  to: string;
  total: number;
  truncated: boolean;
  items: {
    id: string;
    date: string;
    measuredAt: string;
    areaId: string;
    equipmentId: string;
    sec: string;
    kind: string;
    status: string | null;
    pressureBar: string | null;
    elementOutletC: string | null;
    outputC: string | null;
    runningHours: string | null;
    pdpC: string | null;
    inletC: string | null;
    outletC: string | null;
    condensate: string | null;
    remarks: string | null;
    sessionId: string;
    revision: number;
    submittedByName: string;
    over: CasReadingOver[];
  }[];
};

export type ThresholdList = {
  items: {
    id: string;
    scopeType: 'area' | 'equipment';
    scopeId: string;
    scopeLabel: string;
    areaId: string;
    parameter: CasThresholdParameter;
    value: string;
    unit: string;
    effectiveFrom: string;
    approvedBy: string;
    current: boolean;
    scheduled: boolean;
  }[];
};

export type TrendSeries = {
  id: string;
  label: string;
  role: 'unit' | 'area' | 'plant';
  values: (number | null)[];
  estimated: boolean[];
  coverage: { valid: number; applicable: number }[] | null;
  period: { value: number | null; valid: number; applicable: number };
  utilization: number | null;
};

export type TrendResult = {
  metric: string;
  label: string;
  unit: string;
  scope: string;
  from: string;
  to: string;
  dates: string[];
  areaId: string | null;
  equipmentId: string | null;
  notApplicable: boolean;
  series: TrendSeries[];
  reference: { label: string; values: (number | null)[] } | null;
  flagged: { equipmentId: string; sec: string; from: string; to: string; increment: number }[];
  units: { id: string; sec: string }[];
};

export type PressureMargins = {
  from: string;
  to: string;
  dates: string[];
  rows: {
    areaId: string;
    label: string;
    equipmentId: string;
    sec: string;
    values: (number | null)[];
    minimum: (number | null)[];
  }[];
};

export type CasWatchItemView = {
  id: string;
  equipmentId: string;
  sec: string;
  areaId: string;
  parameter: string;
  finding: string;
  startedAt: string;
  pic: string;
  recommendedAction: string | null;
  condition: string | null;
  status: 'open' | 'closed';
  closedAt: string | null;
  closeReason: string | null;
  closedByName: string | null;
  sourceRef: string | null;
  createdByName: string;
  version: number;
  updatedAt: string;
};

export type WatchlistView = {
  date: string;
  today: string;
  status: 'open' | 'closed' | 'all';
  breakdowns: {
    id: string;
    equipmentId: string;
    sec: string;
    kind: string;
    areaId: string;
    startedAt: string;
    reason: string;
    pic: string;
    ageDays: number;
  }[];
  findings: CasFindingWithRegistered[];
  items: (CasWatchItemView & { lastUpdateAt: string | null })[];
  truncated: boolean;
  canWatch: boolean;
};

export type WatchDetail = {
  item: CasWatchItemView;
  updates: {
    id: string;
    note: string;
    condition: string | null;
    actorName: string;
    createdAt: string;
  }[];
  canWatch: boolean;
};
