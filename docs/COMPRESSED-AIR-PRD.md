# Compressed Air Supply — Product Requirements Document (PRD)

> **Status implementasi.** Modul Compressed Air Supply berjalan pada `/compressed-air` sebagai stateless Next.js UI shell (`apps/compressed-air`, `@plant/compressed-air`, port dev 3005) dengan backend Rust di `services/crates/plant-cas` & `plant-worker` serta database PostgreSQL 18.7 `plant_compressed_air` yang dikelola `sqlx::migrate!` di `services/migrations/compressed_air/` (`0000_baseline.sql`, `0001_perf_audit.sql`, beserta `services/migrations/compressed_air_seed.sql`). Seluruh fase awal — PR1 (fondasi, Daily Inspection, Breakdown), PR2 (Dashboard, drill-down area/unit, trend, Watchlist, threshold, relasi CX↔AY, meter event, History, dan export XLSX), serta PR3 (impor data Google Sheets lama lewat staging/preview/commit/rollback, audit mutasi yang ditolak, matriks keamanan, uji beban) — berjalan terpadu di workspace Rust tersebut. Kontrak API ada di [API.md](API.md#compressed-air-supply-v1-pr1), [API.md PR2](API.md#compressed-air-supply-v1-pr2-visibility) dan [API.md PR3](API.md#compressed-air-supply-v1-pr3-impor-data-lama-dan-hardening).
>
> **Asumsi atas keputusan terbuka** (dapat diubah pemilik; sumber dokumen di bawah tidak diubah):
>
> - **A-02:** matriks field wajib per status mengikuti usulan §7 apa adanya.
> - **A-05:** satu sesi per area per tanggal WIB. Draft dimiliki pembuatnya; pengguna lain mendapat 409 `DRAFT_OWNED` dengan nama pemilik. Inspector hanya mengisi tanggal hari ini (WIB). Admin boleh mengisi tanggal lampau (waktu inspeksi wajib, di dalam tanggal itu) dan mengoreksi sesi terkirim dengan alasan; koreksi membuat revisi baru dan tidak membuka, menutup atau memindahkan breakdown.
> - **A-06 role:** satu role per grant: `viewer`, `inspector`, `admin`. Admin mewarisi hak inspector. Grant membawa scope area (`"all"` atau daftar id area) yang dipilih di Kelola akses; server menjawab 404 untuk area di luar scope.
> - **A-10:** threshold suhu/PDP belum diisi. Yang di-seed hanya minimum PV (8.5 bar D32/D36, 6.5 bar area lain) dengan `approved_by = PRD CAS v2.1 §6`.
> - **A-03/A-10 threshold (PR2):** suhu (Output CX, Element Outlet, outlet AY) dan PDP memakai batas maksimum; nilai di atas batas dianggap abnormal. PV tetap memakai minimum. Tanpa threshold yang disetujui, nilai tidak diklasifikasikan (CAS-WL-003). Threshold hanya ditambah sebagai versi baru dengan `effective_from` (awal hari WIB); tidak diedit atau dihapus. Scope equipment mengalahkan scope area.
> - **A-05 stale (PR2):** status operasional di Dashboard hanya diambil dari inspeksi terkirim pada tanggal terpilih. Bacaan yang lebih lama ditampilkan terpisah sebagai "terakhir: tanggal" dan unitnya dihitung Unknown (CAS-DS-003). Breakdown aktif as-of tanggal itu tetap Breakdown.
> - **A-06 Watchlist (PR2):** Inspector dan Admin boleh membuat, memperbarui, dan menutup item Watchlist manual; Viewer hanya membaca. Temuan terhitung tidak disimpan sebagai item (UAT-57). Temuan yang sama (aset, parameter, teks dirapikan) tidak boleh terbuka dua kali.
> - **A-08 export (PR2):** XLSX, maksimal 366 hari dan 50.000 baris per file; lebih dari itu dijawab 413 dengan pesan untuk mempersempit filter. Setiap export dicatat di audit.
> - **A-11 agregasi plant (PR2):** rata-rata plant = rata-rata bacaan valid per equipment di seluruh area dalam scope (bobot per equipment), bukan rata-rata dari rata-rata area. PV tidak dirata-rata lintas area; grafik PV membandingkan tiap vessel dengan minimumnya sendiri.
> - **Running hours (PR2):** setiap interval antar-bacaan valid menghasilkan increment, utilisasi (increment ÷ jam berlalu) dan laju per hari, diplot pada tanggal akhir interval. Interval lebih dari satu hari diberi label estimasi. Delta negatif tanpa meter event di dalam interval ditandai dan dikeluarkan dari rata-rata, tidak di-clamp (CAS-CX-003).
> - **CAS-IN-002:** CAS memakai master aset sendiri (`cas_equipment`) dengan kolom `host_asset_id` opsional karena master host hanya berisi bag filter.
> - **CAS-IN-003 (feature flag):** memakai status aplikasi yang sudah ada (aktif/nonaktif di panel Aplikasi).
> - **Seed aset:** `effective_from = 2020-01-01` agar data lama (PR3) masuk roster.
> - **Impor data lama (PR3, CAS-MI-001/002):** sumber = export `.csv` UTF-8 maupun `.xlsx`/`.xls` (diparse di Rust melalui crate `calamine` pada `plant-worker`) dari Google Form/Sheets "Utilitas Kompresor dan Dryer" (satu baris = satu kompresor per tanggal), maksimal 5 MB. Header dicocokkan tanpa satuan dan tanda (`°` di export lama sudah rusak); wajib Date, Kompresor, Status Kompressor. `-` dan kosong menjadi null, tidak pernah 0; nilai di luar rentang inspeksi tidak diimpor dan baris diberi catatan. Waktu bacaan = Timestamp bila jatuh pada hari `Date` (WIB); selain itu 12.00 WIB dengan catatan "jam tidak tercatat". Dikarantina (tidak diimpor, alasan tercatat): tag di luar master atau roster, tanggal belum berjalan, status tak dikenal, tag+tanggal ganda dengan nilai berbeda (yang identik digabung), area+tanggal yang sudah punya sesi (draft, submitted atau impor lain), nilai PV/Flow/Raw Mill/Cooling Tower yang berbeda antar-baris pada tanggal yang sama, dan bagian dryer bila kompresor tidak punya tepat satu relasi dryer aktif (bagian kompresor tetap masuk). PV dan konteks RMK (TQ.1 → RMK1 Process, TQ.2 → RMK2 Process) diambil dari semua baris bertanggal, termasuk baris yang tagnya dikarantina. Satu sesi submitted revisi 1 per area+tanggal dengan pemilik "Impor legacy · <file>"; sesi impor tidak wajib lengkap. Rangkaian Breakdown berturut-turut per unit (tanggal tanpa baris tidak memutusnya) menjadi satu event: mulai = bacaan Breakdown pertama, alasan/PIC/tindakan dari baris pertama yang terisi (default "Tidak tercatat (impor)"); bacaan non-breakdown berikutnya menutupnya dengan `end_estimated`; tanpa itu event tetap aktif dan ikut carry ke inspeksi live. Run yang bertabrakan dengan event yang ada, atau masih terbuka padahal area sudah punya inspeksi live sesudahnya, dikarantina. File yang sama (sha256) ditolak selama batch belum di-rollback/dibuang. Rollback ditolak bila data live sudah bergantung pada batch.
> - **CAS-AU-001 (PR3):** mutasi yang ditolak (403/404) dicatat `mutation.denied` setelah identitas diketahui; permintaan tanpa grant CAS sudah ditolak gateway sebelum mencapai aplikasi.

**TQ-CMMS | Utilities / Compressed Air Supply**  
PT Solusi Bangun Indonesia Tbk — Tuban Plant, Indonesia

| Document control  | Value                                                                  |
| ----------------- | ---------------------------------------------------------------------- |
| Version           | 2.1 — navigation, host design system and dashboard functional revision |
| Date              | 08 December 2026                                                       |
| Status            | Draft for business and technical review                                |
| Host application  | tq-cmms.com (existing)                                                 |
| Module location   | Utilities / Compressed Air Supply                                      |
| Sidebar placement | Ruang kerja — directly below Drawing Control                           |
| Prepared for      | Tuban Plant maintenance and development teams                          |
| Classification    | Confidential — Internal Use                                            |
| Companion         | TQ-CMMS_CAS_TDD_v2.0.pdf — requires alignment with this revision       |

## Revision history

| Version | Change                                                                                                                                                                                | Status            |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| 1.0     | Initial CAS documentation                                                                                                                                                             | Superseded        |
| 2.0     | Expanded functional catalogue, technical contracts, PV limits and host UI reference                                                                                                   | Superseded by 2.1 |
| 2.1     | Simplified hierarchy and sidebar registration; removed custom visual directions and wireframes; made dashboard drill-down, plant/area/unit trends and consolidated Watchlist explicit | For review        |

## Review and sign-off

| Role                             | Name      | Signature / date |
| -------------------------------- | --------- | ---------------- |
| Product owner / business sponsor | To assign | Pending          |
| Maintenance Head                 | To assign | Pending          |
| Utilities responsible engineer   | To assign | Pending          |
| Lead developer / QA              | To assign | Pending          |

## 1. Executive summary

CAS is a native TQ-CMMS module for daily compressed air system inspection, equipment availability, pressure monitoring, historical engineering analytics and persistent breakdown management. It replaces fragmented manual entry and monitoring with an authoritative inspection workflow. It does not control compressors, interlocks or plant safety systems.

This PRD defines functional behavior and acceptance criteria. It retains the 54 V2.0 requirement identifiers and their test IDs, and adds three requirements (CAS-DS-005, CAS-TR-007, CAS-WL-004). The companion TDD V2.0 remains the technical baseline pending alignment; it does not override the latest PRD on navigation, UI design system or dashboard behavior.

### Source register

| Source                                                                       | Use / limitation                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| TQ-CMMS_CAS_PRD_v2.0.pdf                                                     | Primary specification for this revision; functional requirements, business rules and UAT retained.                  |
| TQ-CMMS_CAS_TDD_v2.0.pdf                                                     | Companion technical baseline; not revised in this deliverable.                                                      |
| CAS master prompt, equipment structure SVG and confirmed pressure limits     | Area/asset roster and business requirements.                                                                        |
| Latest sidebar and Bag Filter screenshots (Figures 1 and 2 supplied by user) | Evidence of existing host navigation and application environment only; not an independent CAS visual specification. |
| Latest CAS dashboard improvement requests                                    | Area-to-equipment drill-down, three-level trends, consolidated condition Watchlist.                                 |
| Drawing Control PRD v1                                                       | Documentation structure and integration conventions.                                                                |
| Legacy Google Forms and Netlify dashboard                                    | Historical workflow references; raw responses and production repository not supplied.                               |

## 2. Background, objectives and scope

The legacy workflow separates Google Forms inspection entry, spreadsheet records and a Netlify dashboard. Data repetition, uncertain inspection intervals and repeated breakdown text reduce reliability of analytics. CAS keeps readings by operational area and asset, while breakdown events persist independently of daily submissions. Daily manual sampling is not continuous real-time telemetry.

Legacy references:

- Dashboard: https://utilitas-kompresor-tq.netlify.app/
- Input form: https://docs.google.com/forms/d/e/1FAIpQLSfkuQba320_YtDMw5BXXBqXbLKje6FwcfYiMLnDG-Op8gIa6w/viewform

| Objective              | Success measure                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Integrated workflow    | All new in-scope inspections submitted through host; historical data retained or explicitly quarantined.                    |
| Reduce duplicate entry | PV and RMK parameters entered once per area; open breakdown needs no repeated input.                                        |
| Improve visibility     | Ten area summaries reconcile counts and PV values to applicable assets and date; drill-down is scoped.                      |
| Condition monitoring   | Five metric families with actual data and coverage, low PV classification, persistent breakdown and consolidated Watchlist. |
| Historical evidence    | Corrections append revisions; resolved events remain visible on historical dates.                                           |

### In scope — initial release

Native host integration; equipment master; Dashboard Viewer and Daily Inspection; mandatory PV pressure; RMK context; CX/AY measurements; persistent drafts and review; atomic submissions; persistent breakdown, progress and resolution; historical charts; consolidated Watchlist; threshold administration; export, migration and audit. Responsive browser access using host conventions.

### Out of scope — initial release

Live TIS/ABB integration, compressor load-hour rate, individual discharge pressure, flowmeter networks, kWh/specific energy, pipeline topology and CAS Cross Supply, statutory PV certification, PMR automation, automatic creation of persistent watchlist records, external alerts, predictive maintenance and separate native mobile application. No replacement of host authentication, UI shell or other modules. Low pressure is an informational monitoring condition, not a trip signal.

## 3. Host integration and permissions

### 3.1 Navigation (confirmed)

The module is registered directly below Drawing Control in the existing `Ruang kerja` sidebar. Utilities is the logical classification/breadcrumb, not an instruction to introduce additional nested navigation or a new top-level Utilities sidebar item.

```text
Ruang kerja
├── Beranda
├── Bag Filter
├── Consumable Room
├── Drawing Control
└── Compressed Air Supply
    ├── Dashboard
    └── Daily Inspection
```

The child destinations above express functional access, not a prescribed sidebar component or expansion behavior. Supporting destinations include Breakdown Records, Watchlist, History and authorized Equipment Master/administration. Their placement uses existing host conventions.

**Breadcrumb:** `Utilities / Compressed Air Supply`.

**Route:** use existing host route conventions; exact path determined by repository inspection. Do not add mandatory intermediate Support Process or Air navigation levels.

### 3.2 Integration requirements

Reuse before building, no second authentication, server is authoritative, additive migrations and feature isolation. Actual host implementation must be inspected before coding.

| ID         | Requirement and expected behavior                                                                                                                                                                                                                                                                 | Role      | Acceptance criteria                                                                                                                                                                                                                 | Priority |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-IN-001 | Native host integration. Reuse host login, session, navigation and role infrastructure. Register Compressed Air Supply below Drawing Control in the existing Ruang kerja sidebar. Logical hierarchy and breadcrumb: Utilities / Compressed Air Supply. No second account or separate application. | All       | Authorized user opens CAS Dashboard and Daily Inspection from the existing sidebar without another login; entry is below Drawing Control; breadcrumb is Utilities / Compressed Air Supply; unauthorized menu and route are blocked. | Must     |
| CAS-IN-002 | Equipment master integration Inspect and reuse host SEC master if suitable; CAS metadata references host asset ID. Otherwise create a minimal CAS master with reconciliation path.                                                                                                                | Admin     | No duplicate host asset record for an existing SEC; unknown import tag quarantined.                                                                                                                                                 | Must     |
| CAS-IN-003 | Additive deployment. Use host migrations, design system, API conventions and DB transaction layer; isolate cas_ namespace and feature flag. Do not modify global styles or unrelated modules.                                                                                                     | Developer | Flag disabled hides CAS routes and menus; Drawing Control, Bag Filter and Consumable Room regression checks pass.                                                                                                                   | Must     |
| CAS-PM-001 | Server authorization Enforce permission, area scope, ownership and state guards on all reads and writes; deny by default.                                                                                                                                                                         | All       | Viewer direct POST rejected; cross-area ID access denied; no session returns 401.                                                                                                                                                   | Must     |
| CAS-PM-002 | Controlled administration Admin manages equipment, thresholds, corrections, imports and role mapping through existing administration; audit every change.                                                                                                                                         | Admin     | Inspector cannot change thresholds or submitted records; authorized edit produces audit before/after.                                                                                                                               | Must     |

### 3.3 Permission matrix (proposed host mapping)

| Capability                                      | Viewer | Inputer     | Admin      |
| ----------------------------------------------- | ------ | ----------- | ---------- |
| Read scoped dashboard, history, events, exports | Yes    | Yes         | Yes        |
| Create/resume own permitted draft; submit       | No     | Yes         | If granted |
| Report/resolve breakdown through inspection     | No     | Yes         | If granted |
| Progress update                                 | No     | Yes, scoped | If granted |
| Watchlist management                            | No     | If granted  | Yes        |
| Master, thresholds, correction, import          | No     | No          | Yes        |
| Audit and settings                              | No     | No          | Yes        |

Roles may be combined. A role alone does not override area visibility. Admin is not implicitly an inspector unless granted. Host administrator maps actual existing roles before go-live.

## 4. Equipment master and area topology

| Area                     | Prefix | Compressor suffix | Dryer suffix | PV tag    |   CX / AY |
| ------------------------ | ------ | ----------------- | ------------ | --------- | --------: |
| RMK1 Process             | D31    | CX1–8             | AY1–8        | D31-PV1   |       8/8 |
| RMK1 Non-Process (KILN1) | D32    | CX1–3             | None         | D32-PV1   |       3/0 |
| RMK2 Process             | D35    | CX1–8             | AY1–8        | D35-PV1   |       8/8 |
| RMK2 Non-Process (KILN2) | D36    | CX1–3             | None         | D36-PV1   |       3/0 |
| FMD1 Process (FM1)       | D33    | CX1–3             | AY1–3        | D33-PV1   |       3/3 |
| FMD2 Process (FM2)       | D37    | CX1–3             | AY1–3        | D37-PV1   |       3/3 |
| RMP Process (Crusher)    | D34    | CX1–2             | AY1–2        | D34-PV1   |       2/2 |
| Jetty Proses             | D38    | CX1–2; CP3–4      | AY1–2        | D38-PV1   |       4/2 |
| Raw Silo Talavera        | D31    | CX09–10           | AY09–10      | D31-PV10  |       2/2 |
| Cement Silo Talavera     | D33    | CX04–05           | AY04–05      | D33-PV10  |       2/2 |
| **Total**                |        |                   |              | **10 PV** | **38/30** |

Confirmed inventory: 10 areas, 38 compressors (including Jetty CP3/CP4), 30 air dryers, 10 pressure vessels; 78 assets. Ranges are inclusive. Preserve leading zeros on Talavera tags. D31 and D33 are shared prefixes, not area keys. Legacy D37-CX4 is a discrepancy to quarantine, not a master asset.

| ID         | Requirement and expected behavior                                                                                                                                                                                | Role  | Acceptance criteria                                                                                    | Priority |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------ | -------- |
| CAS-EM-001 | Ten-area master Seed ten unique area IDs, exact display labels and SEC prefixes; preserve shared D31/D33 prefixes across different areas.                                                                        | Admin | Area selection returns only equipment assigned to selected area, including Talavera; totals reconcile. | Must     |
| CAS-EM-002 | Independent equipment Register 38 CX/CP, 30 AY and 10 PV; independent entities, configurable relationships, effective lifecycle dates.                                                                           | Admin | 78 unique SEC records; Jetty CP tags preserved; no dryer section for D32/D36.                          | Must     |
| CAS-EM-003 | Lifecycle and specifications Record equipment name, manufacturer, model, serial, install/commission dates, specifications, status and optional host ID. Retire rather than delete; retain historical membership. | Admin | Retired asset excluded from future roster, still present on previous-date reports.                     | Must     |

### 4.1 Master metadata

| Field                                | Rule                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| Area ID / equipment ID               | System immutable identifier; host asset reference when available.               |
| SEC code / type / name               | Required; unique normalized tag, type CX/AY/PV; retain display spelling.        |
| Lifecycle / effective membership     | Effective start required; retirement date optional; historical roster retained. |
| OEM / model / serial / dates / specs | Optional until verified; no fabricated specifications.                          |
| Relationships                        | Configurable typed link; no compulsory one-to-one CX/AY pairing.                |

## 5. Daily Inspection workflow

```mermaid
flowchart TD
    A[Open Compressed Air Supply] --> B[Daily Inspection]
    B --> C[Select date and area]
    C --> D[Load applicable roster, draft and breakdowns]
    D --> E[Input PV pressure]
    E --> F{RMK1 or RMK2 Process?}
    F -->|Yes| G[Input RM and CT status and flow]
    F -->|No| H[Select equipment for inspection]
    G --> H
    H --> I{Active breakdown?}
    I -->|No| J[Normal CX or AY input; report new breakdown if applicable]
    I -->|Yes| K{Repair completed?}
    K -->|No| L[Carry forward existing breakdown]
    K -->|Yes| M[Enter resolution and new operating status]
    M --> J
    J --> N{All applicable CX and AY accounted for?}
    L --> N
    N -->|No| H
    N -->|Yes| O[Review and validate]
    O -->|Invalid| P[Correct identified fields]
    P --> O
    O -->|Valid| Q[Atomic submission]
    Q -->|Failure| O
    Q -->|Committed| R[Update dashboard, history and events]
```

Drafts may be saved and resumed before submission. Areas without AY omit dryer inspection. Existing breakdown status is checked before normal measurements. The default proposed session policy is one submitted session per area per plant-local calendar day.

| ID         | Requirement and expected behavior                                                                                                                                                            | Role      | Acceptance criteria                                                                                                                   | Priority |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-DI-001 | Daily session selection Select plant-local date and area; load roster effective that date and breakdown context; default today. One submitted session per area/day proposed.                 | Inspector | Selecting RMK1 loads 8 CX, 8 AY, 1 PV; selecting D36 loads 3 CX, 0 AY, 1 PV.                                                          | Must     |
| CAS-DI-002 | Persistent drafts Create/resume draft on server; save partial values and progress; no dashboard changes from drafts.                                                                         | Inspector | Refresh/relogin restores draft; interruption retains last successful save; duplicate draft creation returns existing permitted draft. | Must     |
| CAS-DI-003 | Inspection completeness Count each required equipment and RMK context block only when applicable required fields are valid. Carried breakdown counts as complete; PV required independently. | Inspector | Missing PV blocks submit even when every CX/AY is complete; incomplete field highlighted.                                             | Must     |
| CAS-DI-004 | Atomic submit Validate roster, values, event versions and permissions; commit readings, status history, breakdown changes and audit together.                                                | Inspector | Injected failure after event closure rolls back all data; retry cannot create duplicate session or event.                             | Must     |
| CAS-DI-005 | Historical correction Require reason; create new immutable revision; validate downstream meter and event chronology; reject inconsistent history.                                            | Admin     | Original record retained; current revision used for reports; affected ranges recalculated and audit visible.                          | Must     |

## 6. Area-level and Pressure Vessel requirements

| Area / PV tag                   | Reference (bar) | Minimum (bar) | Margin (bar) | Reference condition |
| ------------------------------- | --------------: | ------------: | -----------: | ------------------- |
| RMK1 Process / D31-PV1          |             7.0 |           6.5 |         +0.5 | AT/ABOVE MIN        |
| RMK1 Non-Process / D32-PV1      |             8.3 |           8.5 |         -0.2 | LOW                 |
| RMK2 Process / D35-PV1          |             7.2 |           6.5 |         +0.7 | AT/ABOVE MIN        |
| RMK2 Non-Process / D36-PV1      |             8.7 |           8.5 |         +0.2 | AT/ABOVE MIN        |
| FMD1 / D33-PV1                  |             7.2 |           6.5 |         +0.7 | AT/ABOVE MIN        |
| FMD2 / D37-PV1                  |             7.1 |           6.5 |         +0.6 | AT/ABOVE MIN        |
| Crusher / D34-PV1               |             7.5 |           6.5 |         +1.0 | AT/ABOVE MIN        |
| Jetty Proses / D38-PV1          |             7.2 |           6.5 |         +0.7 | AT/ABOVE MIN        |
| Raw Silo Talavera / D31-PV10    |             7.9 |           6.5 |         +1.4 | AT/ABOVE MIN        |
| Cement Silo Talavera / D33-PV10 |             7.7 |           6.5 |         +1.2 | AT/ABOVE MIN        |

Reference values are undated user-supplied readings, not dated inspection samples, setpoints or design pressures. D32-PV1 reference is 0.2 bar below its minimum. Low readings must be accepted and flagged, not rejected merely for being low. No maximum pressure is approved. Pressure is mandatory independently of compressor/dryer condition.

### 6.1 RMK process line context

Only RMK1 Process and RMK2 Process have additional area-level parameters. Raw Mill and Cooling Tower status use Run/Stop; Cooling Tower Flow uses the supplied Nm³/h unit (pending verification). Enter each parameter once per area session; do not duplicate it across equipment records.

| ID         | Requirement and expected behavior                                                                                                                                                                                                         | Role      | Acceptance criteria                                                                                                                                                                   | Priority |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-AR-001 | RMK1 line context Input Raw Mill 1 Run/Stop, Cooling Tower 1 Run/Stop, flow Nm³/h once per RMK1 Process session.                                                                                                                          | Inspector | All 3 fields required; no repeated context per CX; visible in RMK1 detail.                                                                                                            | Must     |
| CAS-AR-002 | RMK2 line context Same structure for Raw Mill 2, Cooling Tower 2 and RMK2 flow. Other areas omit context.                                                                                                                                 | Inspector | RMK2 fields correctly named; D32/D36 and Talavera never show RMK fields.                                                                                                              | Must     |
| CAS-PV-001 | Mandatory pressure Enter actual pressure for assigned PV in bar, once per area/day. Show previous verified reading/date or explicitly undated reference, never prefill actual.                                                            | Inspector | Blank invalid; 0 numeric accepted and LOW; 8.3 on D32 recorded even though low.                                                                                                       | Must     |
| CAS-PV-002 | Confirmed low limits RMK Non-Process 8.5 bar; all other areas 6.5 bar. LOW only if actual < limit; equal is AT/ABOVE MIN. No upper limit assumed.                                                                                         | System    | D32 8.3 LOW (-0.2); D36 8.7 AT/ABOVE; 6.5 and 8.5 boundaries not LOW.                                                                                                                 | Must     |
| CAS-PV-003 | Pressure dashboard. Combine the applicable PV tag, measured pressure, minimum, margin, previous reading delta, timestamp and freshness with each area availability summary. Undated references remain separate from verified inspections. | Viewer    | Each of the ten areas displays its corresponding PV data; D32 low pressure is identified; no undated reference is presented as a dated inspection; scope and freshness are respected. | Must     |
| CAS-PV-004 | Historical pressure trend Plot actual dated pressure points and effective low limit; no interpolation through missing readings; optional high threshold only after approval.                                                              | Viewer    | Gap on missing day; 8.5 line for D32/D36, 6.5 elsewhere; tooltip includes timestamp and unit.                                                                                         | Must     |

## 7. Compressor and Air Dryer inspection specification

The following field applicability matrices are proposed for engineering review. Where an approved exception permits unavailable required measurements, require a reason and quality flag, not a fabricated reading.

### 7.1 Compressor (CX/CP)

| Field                           | Load     | Unload   | Standby                | Breakdown / carry                          |
| ------------------------------- | -------- | -------- | ---------------------- | ------------------------------------------ |
| Status                          | Required | Required | Required               | Automatic or new                           |
| Element Outlet / Output CX (°C) | Required | Required | Optional / null        | Not required                               |
| Cumulative Running Hours (h)    | Required | Required | Required if accessible | Optional initial; no new reading for carry |
| Condensate                      | Required | Required | Required or N/A        | Optional                                   |
| Remarks                         | Optional | Optional | Optional               | Reason/PIC required for new event          |

Condensate values: Normal, Abnormal, N/A. CX/CP statuses: Load, Unload, Standby, Breakdown.

### 7.2 Air Dryer (AY)

| Field                     | Load     | No Load         | Breakdown / carry                 |
| ------------------------- | -------- | --------------- | --------------------------------- |
| Status                    | Required | Required        | Automatic or new                  |
| PDP / inlet / outlet (°C) | Required | Optional / null | Not required                      |
| Condensate                | Required | Required or N/A | Optional                          |
| Remarks                   | Optional | Optional        | Reason/PIC required for new event |

AY statuses: Load, No Load, Breakdown. Dryer inspections remain independent of compressor inspections.

| ID         | Requirement and expected behavior                                                                                                                                                | Role      | Acceptance criteria                                                                                                                 | Priority |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-CX-001 | Compressor status Exactly Load, Unload, Standby, Breakdown for CX/CP. Select each independently; existing open event locks normal status until Solved.                           | Inspector | Invalid status rejected; D38-CP3 supports same compressor input; event guard enforced.                                              | Must     |
| CAS-CX-002 | Compressor measurements Capture Element Outlet Temp, Output CX Temp (C), cumulative Running Hours, Condensate Normal/Abnormal/N/A and remarks. Status-dependent required fields. | Inspector | Load/Unload require operating temperatures and meter under proposed matrix; inactive temperature null allowed; zero meter retained. | Must     |
| CAS-CX-003 | Hour meter exception Record reset/replacement/overhaul evidence separately; never silently clamp negative delta or fabricate daily operating hours.                              | Admin     | Meter 1000 -> 20 without event flagged; approved reset with boundary evidence supports valid interval.                              | Must     |
| CAS-AY-001 | Independent dryer inspection Capture Load/No Load/Breakdown, PDP, inlet/outlet temp C, condensate and remarks per AY; no assumed pairing required.                               | Inspector | D31 8 AY independent of CX status; no AY required on D32/D36.                                                                       | Must     |
| CAS-AY-002 | Dryer applicability Operating measurements mandatory under proposed Load rule; No Load permits null for unmeasurable temperatures; persistent event rules apply.                 | Inspector | Negative PDP accepted if plausible/configured; blank not converted to 0; dryer breakdown independent of CX.                         | Must     |

## 8. Persistent breakdown management

A first submitted breakdown creates one event, retaining equipment, original start timestamp, finding, PIC, corrective action/plan and remarks. Subsequent inspections automatically carry it forward while active, including dates with no inspection. No re-entry or duplicate event is required.

```mermaid
stateDiagram-v2
    [*] --> NoActiveEvent
    NoActiveEvent --> Open: Valid submitted breakdown
    Open --> Open: Daily carry-forward or progress update
    Open --> Open: Resolution draft cancelled or submit fails
    Open --> Solved: Valid resolution committed
    Solved --> [*]
```

A resolution draft is not a committed event state. Still Breakdown retains the original event; Solved requires corrective action, responsible person, resolution time and new valid operational status. Successful submission closes the event atomically with applicable inspection readings and status changes. A later breakdown is a new event, not a reopening of the solved event.

| Date (example) | Status        | Input                                     |
| -------------- | ------------- | ----------------------------------------- |
| 05 Dec         | Breakdown     | Initial report                            |
| 06–08 Dec      | Breakdown     | Automatically carried forward             |
| 09 Dec         | Solved → Load | Corrective action and normal measurements |
| 10 Dec         | Load          | Normal inspection                         |

Historical activity is evaluated using start <= as-of time < end (or open end). Duration = as-of time minus start for active events; end minus start for solved events. Show elapsed days in the main Watchlist; underlying timestamps remain available. Solved is an event resolution, not an equipment operating status.

| ID         | Requirement and expected behavior                                                                                                                                                       | Role      | Acceptance criteria                                                                                     | Priority |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------- | -------- |
| CAS-BD-001 | Open breakdown event On first breakdown submit create exactly one event per equipment with start time, reason, PIC, action/plan and remarks.                                            | Inspector | New D31-CX5 event persists after reload; second concurrent create cannot duplicate active event.        | Must     |
| CAS-BD-002 | Automatic carry-forward For future dates while event active, preload original reason/PIC/latest update. Still Breakdown is default; no retyping, no new event; include in completeness. | System    | Day 2 and day 3 use original event ID and start time; day without inspection still shows active event.  | Must     |
| CAS-BD-003 | Progress update Append timestamped PIC/action progress notes without overwriting original finding.                                                                                      | Inspector | Two notes remain in chronological history; carry-forward shows latest update.                           | Must     |
| CAS-BD-004 | Solved workflow Require corrective action, responsible person, resolution time and valid new operational status; resume normal measurement form. Close only on successful submit.       | Inspector | Cancel draft leaves event open; failed submit leaves event open; success closes and records new status. | Must     |
| CAS-BD-005 | Historical event accuracy Determine event activity as of selected time using start <= time < end; later repair never rewrites past condition. Duration uses as-of time or end.          | Viewer    | Event opened Dec 5 closed Dec 9 remains active Dec 8; later breakdown gets new event ID.                | Must     |
| CAS-BD-006 | Breakdown records List active/solved events with tag, area, duration, reason, PIC, corrective action, start/end and updates; filters by type, area, date.                               | Viewer    | Active count equals filtered event list; solved records retain original finding and all updates.        | Must     |

## 9. Dashboard and availability

### 9.1 Plant overview

Display applicable asset counts, plant compressor availability, active compressor and dryer breakdown counts, watchlist information, daily area inspection coverage and timestamps. All counts must reconcile to scoped detail records.

### 9.2 Availability definition

Availability is a project-specific snapshot indicator, not conventional time-based availability.

`Availability (%) = 100 × (Load + Standby) / Applicable compressor units`

| Status          | Counts as available? |
| --------------- | -------------------- |
| Load            | Yes                  |
| Standby         | Yes                  |
| Unload          | No                   |
| Breakdown       | No                   |
| Unknown / stale | No                   |

Retired units are excluded only from their effective retirement date. A zero denominator returns N/A. Missing selected-date normal status remains Unknown; show any older observation separately with timestamp. Active breakdown persists as of the chosen date. Compute plant availability using summed counts, not an unweighted average of area percentages.

Example: RMK1 6/8 = 75%; 34/38 = 89.47% plant-wide if all other applicable compressors are available. Illustrative, not actual plant history.

### 9.3 Main dashboard drill-down

```mermaid
flowchart LR
    A[Plant Dashboard: area availability + PV] --> B[Selected Area Detail]
    B --> C[Selected Compressor Detail]
    B --> D[Selected Air Dryer Detail]
    B --> E[PV History]
    C --> F[Associated AY latest status if relationship verified]
```

| Functional view        | Required content and actions                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plant dashboard        | All ten area availability summaries with PV pressure, minimum, condition and timestamps; select area.                                                                       |
| Area detail            | Availability count, full CX/CP and AY roster, last measured/operational status, per-equipment timestamps, PV and applicable RM/CT context; select equipment.                |
| Compressor detail      | SEC, status and last update, cumulative RH, available derived RH, Element Outlet, Output CX, condensate, remarks, active breakdown or history; associated AY if configured. |
| Air Dryer detail       | SEC, status, last update, PDP, inlet/outlet, condensate, remarks and breakdown context.                                                                                     |
| Pressure Vessel detail | Latest verified pressure, minimum, margin, previous reading delta, timestamp and history.                                                                                   |

The required navigation describes information access and behavior only, not an independent visual layout.

| ID         | Requirement and expected behavior                                                                                                                                                                                                                                                                                                                                                                        | Role   | Acceptance criteria                                                                                                                                                                                                                | Priority |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-DS-001 | Plant overview Show roster counts, weighted compressor availability, CX/AY breakdown counts, watchlist and submitted inspection coverage, timestamps.                                                                                                                                                                                                                                                    | Viewer | 34/38 sample = 89.5%, not average of area percentages; counts match drill-downs.                                                                                                                                                   | Must     |
| CAS-DS-002 | Area availability infographic. For all ten areas present Load + Standby divided by applicable CX/CP count, available/total, per-unit operational status, associated PV pressure and condition. Unload, Breakdown and Unknown excluded from numerator. Each area summary opens its detail.                                                                                                                | Viewer | 6/8 = 75%; area summary shows associated PV; selected area detail matches summary and scope; unknown is not counted available; zero denominator shows N/A.                                                                         | Must     |
| CAS-DS-003 | As-of date and coverage Use plant-local selected date; no fresh normal status without selected-date reading, active BD persists; label stale last reading separately.                                                                                                                                                                                                                                    | Viewer | Yesterday Load, no today inspection = Unknown today; prior reading displayed with date; BD persists.                                                                                                                               | Must     |
| CAS-DS-004 | RMK context detail Show RM/CT run/stop, flow, pressure and context history beside CX performance for selected RMK Process.                                                                                                                                                                                                                                                                               | Viewer | RMK1 data never leaks into RMK2 or Talavera; gaps visible.                                                                                                                                                                         | Must     |
| CAS-DS-005 | Area and equipment drill-down. From the main dashboard select an area to see its PV, availability, individual CX/CP and AY status, latest verified readings and applicable RMK context. Select a compressor to see its last updated status, measurement details, breakdown and associated dryer status where a configured relationship exists; individual dryer details remain independently accessible. | Viewer | Plant > RMK1 > D31-CX1 returns only that area and compressor; associated dryer is shown only when relationship is configured; last observation timestamps and stale/unknown values are explicit; no dryer is invented for D32/D36. | Must     |

## 10. Performance and historical analytics

### 10.1 Metrics and scopes

| Metric                        | Unit                                 | Average All Area                                                  | Average Each Area | Individual equipment |
| ----------------------------- | ------------------------------------ | ----------------------------------------------------------------- | ----------------- | -------------------- |
| Compressor Running Hours      | h/day (derived); h cumulative detail | Yes                                                               | Yes               | CX/CP                |
| Compressor Outlet Temperature | °C                                   | Yes                                                               | Yes               | CX/CP                |
| Air Dryer Outlet Temperature  | °C                                   | Yes                                                               | Yes               | AY                   |
| PDP Temperature               | °C                                   | Yes                                                               | Yes               | AY                   |
| Pressure Vessel Pressure      | bar                                  | Contextual comparison; aggregate only with clearly labelled basis | Area PV           | PV                   |

Support individual/all-unit comparison, 7/30/90-day and custom date ranges, latest and period values, data coverage and access to underlying measured timestamps. Pressure comparisons must retain each vessel's own minimum, not imply one common minimum for mixed pressure classes. Chart styling and interaction controls follow the host design system.

### 10.2 Calculation rules

- Cumulative meter increment = current valid meter − previous valid meter. Negative increments without approved reset/replacement/overhaul evidence are flagged; never silently clamped.
- Utilization (%) = increment / actual elapsed hours × 100. Not actual compressor loading rate.
- For multi-day intervals, estimated daily rate = increment / elapsed days. Do not treat entire interval increment as one day's actual value.
- Area daily average = arithmetic mean of applicable valid equipment readings. Exclude null/invalid readings, preserve verified zero. Display valid sample count / applicable count.
- Proposed plant daily average = arithmetic mean of applicable valid individual equipment readings across permitted areas; do not weight each area equally regardless of equipment count.
- Period mean = arithmetic mean of valid daily means; show date coverage and method. Utilization aggregates use elapsed-hour weighting.
- No fabricated readings, misleading interpolation through missing data or silent zero substitution; valid negative PDP values must be retained.

Examples: meter 1000 → 1120 over 144 h gives 120 h increment, 83.33% utilization, estimated 20 h/day. 80, 90 and null °C give mean 85 °C and coverage 2/3. Daily means 10, 20 and null give period mean 15 with 2/3 valid days.

| ID         | Requirement and expected behavior                                                                                                                                                                                                                                                                                                                                                                            | Role   | Acceptance criteria                                                                                                                                                                                  | Priority |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-TR-001 | Running hours trend. Chart each CX/CP interval-normalized operating hours, area mean, all-area (plant) mean and cumulative meter detail. Label estimated multi-day average.                                                                                                                                                                                                                                  | Viewer | 120h over six days gives 20 h/day and 83.33% utilization; no single 120h day.                                                                                                                        | Must     |
| CAS-TR-002 | Compressor output trend. Individual Output CX temperature, valid area mean and all-area mean. Element outlet remains a separate measurement and is not substituted.                                                                                                                                                                                                                                          | Viewer | 80 and 90 C plus null -> 85 C, coverage 2/3.                                                                                                                                                         | Must     |
| CAS-TR-003 | Dryer outlet trend. Individual AY outlet temperature, valid area mean and all-area mean; areas without dryers are not applicable.                                                                                                                                                                                                                                                                            | Viewer | 24, 26, null -> 25 C; D36 shows not applicable.                                                                                                                                                      | Must     |
| CAS-TR-004 | Dryer PDP trend. Individual AY PDP, valid area mean and all-area mean; distinguish from inlet and outlet temperatures, support valid negative PDP and missing values.                                                                                                                                                                                                                                        | Viewer | -10 and 4 -> -3 C mean when valid; not clipped at zero.                                                                                                                                              | Must     |
| CAS-TR-005 | Trend filters and data integrity. Support 7/30/90-day and custom ranges; all-area average, selected-area average, individual equipment and all-unit comparison. Default to an aggregate view. Provide dates, units, series identity, coverage and access to underlying values. Do not fabricate smoothing, interpolate through missing readings or clip valid data. Presentation follows host design system. | Viewer | The same date and scope returns the same value across ranges; plant, area and unit filters reconcile; null is not zero; all valid points are included; responsive host chart controls remain usable. | Must     |
| CAS-TR-006 | Period aggregation. Compute valid daily equipment means and arithmetic mean of daily means (label method); use elapsed-hour weighted utilization for intervals, report coverage. For plant-wide means, aggregate applicable valid equipment readings directly, not an unweighted mean of area means (proposed).                                                                                              | System | Day means 10,20,null -> 15 with 2/3 days; no mean when no valid values; plant means are reproducible from valid underlying equipment readings.                                                       | Must     |
| CAS-TR-007 | Multi-scope trend navigation. Main dashboard supports Average All Area, Average Each Area and Each Equipment Unit for Running Hours, Compressor Outlet Temperature, Air Dryer Outlet Temperature and PDP. Unit options match metric type; PV historical trend remains available.                                                                                                                             | Viewer | Switching from plant average to RMK1 average to D31-CX1 changes scope and coverage without changing underlying readings. AY charts offer AY tags, not CX tags; areas without AY show not applicable. | Must     |

## 11. Watchlist, history and reporting

The main dashboard consolidates active breakdowns (with elapsed days), currently abnormal readings and manual Watchlist records. Breakdown events remain the authoritative failure records; threshold findings reference the applicable reading and approved threshold. Computed flags are not automatically created persistent Watchlist records. External notifications remain future scope.

| Finding type           | Detection / behavior                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Active breakdown       | Original open event, age in elapsed days; show tag, area, reason, PIC and latest progress; order by duration as a proposed default. |
| Compressor temperature | Output CX and Element Outlet compared with approved applicable limits; no classification without a threshold.                       |
| Air Dryer outlet / PDP | Compare each parameter independently to approved applicable limits; no assumed temperature limits.                                  |
| PV low pressure        | Actual pressure below 8.5 bar for RMK non-process, below 6.5 bar elsewhere; equal is not low.                                       |
| Other finding          | Abnormal condensate, manually recorded condition or other approved parameter rule.                                                  |

Missing or stale readings must not be presented as current confirmed abnormalities. The user may open the related equipment, event or Watchlist detail according to permissions. Manual entries can be created, updated and closed by authorized users. Watchlist membership alone does not affect compressor availability.

| ID         | Requirement and expected behavior                                                                                                                                                                                                                                                                                                                                                                                                                             | Role       | Acceptance criteria                                                                                                                                                                                                                                                                                                                   | Priority |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-WL-001 | Manual watchlist Create record for CX, AY or PV with finding, parameter, start, PIC, recommended action, current condition.                                                                                                                                                                                                                                                                                                                                   | Authorized | Low D32 pressure can be added; duplicate open equipment+parameter+finding rejected.                                                                                                                                                                                                                                                   | Must     |
| CAS-WL-002 | Watchlist lifecycle Append monitoring updates; close with reason and date. No impact on availability independent of actual operational status.                                                                                                                                                                                                                                                                                                                | Authorized | Closing retains prior notes; adding a Load unit does not change availability.                                                                                                                                                                                                                                                         | Must     |
| CAS-WL-003 | Threshold configuration. Store effective-dated parameter thresholds by asset/area, units and approval. PV minimums are confirmed; other thresholds remain unset until approved. Computed abnormal conditions may be displayed in the dashboard; persistent automatic watchlist creation and external alerts remain out of scope.                                                                                                                              | Admin      | Unconfigured temperature has no abnormal classification; approved threshold changes are audited and previous thresholds retained. No automatic persistent watchlist records are created.                                                                                                                                              | Must     |
| CAS-HI-001 | History and export Filter by date, area, equipment/type and status; export authorized readings, event history and chart data with units, provenance and timezone.                                                                                                                                                                                                                                                                                             | Viewer     | Export matches visible scope and filters; null fields blank, formula injection escaped.                                                                                                                                                                                                                                               | Must     |
| CAS-WL-004 | Consolidated dashboard Watchlist. Display active compressor and dryer breakdowns with elapsed days from original start, plus current abnormal outlet/element temperatures, dryer outlet temperatures, PDP, low PV pressure, abnormal condensate and authorized manual findings. Use approved thresholds only; preserve source event or observation IDs and timestamps. Computed findings are read-only until explicitly registered as manual watchlist items. | Viewer     | Open events appear once and elapsed duration is not reset by daily carry-forward; solved events leave active list. Low D32-PV1 is flagged only from a verified reading (or shown explicitly as undated reference); temperature/PDP flags appear only where thresholds approved; no duplicate persistent watchlist entry is generated. | Must     |

### 11.1 Report definitions

| Report                | Minimum fields                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| Daily area inspection | Session/date, inspector, PV pressure, RMK context, CX/AY measurements, status, quality flags.                 |
| Breakdown report      | Event ID, equipment, start/end, duration, reason, PIC, progress, resolution.                                  |
| Trend data            | Metric/unit, equipment or aggregate scope, date/time, values, daily/period aggregation, coverage.             |
| Watchlist             | Finding, parameter, start, PIC, action, last update, closure; source observation/event for computed findings. |

## 12. Data migration, audit and integrity

Historical source must be obtained from authorized Google Sheets export. Existing questionnaire and dashboard identify expected parameters, not authoritative row-level mappings. Preserve lineage and do not reconstruct unobserved failures as confirmed facts.

| ID         | Requirement and expected behavior                                                                                                                                          | Role   | Acceptance criteria                                                                                               | Priority |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-MI-001 | Staged legacy migration Import XLSX/CSV export from Google Sheets into staging; map SECs, dates, decimals, states and repeated area values; preview before commit.         | Admin  | D37-CX4 unknown quarantined; duplicate identical PV rows collapsed, conflicting rows flagged.                     | Must     |
| CAS-MI-002 | Import approval and rollback Commit approved rows only with lineage and checksums; reconstruct breakdown conservatively; batch rollback only if no dependent live changes. | Admin  | Reimport same hash no duplicate; uncertain event end flagged; rollback retains audit and rejects live dependency. | Must     |
| CAS-AU-001 | Append-only audit Log submit, correction, event update, close, master/threshold edits, imports, exports and denied mutations with actor/time/entity/before/after.          | System | No UI/API delete or edit; committed change has log; rollback no success log.                                      | Must     |
| CAS-AU-002 | Time and provenance Store UTC timestamps; business dates Asia/Jakarta; keep measurement vs submission timestamp, source and reference classification.                      | System | UTC 17:30 maps next WIB day; undated reference never charted as current timestamp.                                | Must     |

### 12.1 Migration reconciliation

Compare source row counts, distinct tags, dates, readings and event mappings. Identical repeated PV/area values collapse only when truly duplicated; conflicts quarantine for owner review. Reimport idempotently. Keep source bytes and checksum in approved private storage under host retention policy.

## 13. Design system and functional screen requirements

**The existing TQ-CMMS design system is the sole UI authority.** This PRD intentionally removes custom visual guidance, wireframes, color palettes, typography choices, layout dimensions, button treatments, animation specifications, radius values, spacing values and styling examples. Use the actual CSS tokens, existing styles and shared components from the host repository. Do not reconstruct the host shell from screenshots. Do not introduce a separate CAS UI framework, theme or global CSS overrides. If a necessary component does not exist, extend the host design system only through its established review and implementation process.

The supplied screenshots establish existing application context and sidebar ordering; they do not define new design tokens. All theme behavior, button and form states, motion, radius, spacing, chart presentation and responsive conventions are inherited from TQ-CMMS.

| ID         | Requirement and expected behavior                                                                                                                                                                                                                                                                                                             | Role | Acceptance criteria                                                                                                                                                                                       | Priority |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CAS-UX-001 | Host design system only. Reuse existing TQ-CMMS CSS tokens, styles, components and layout infrastructure. All buttons, interaction states, animations, corner radii, spacing, typography, colors, icons, themes, chart styling and responsive behavior inherit the host design system. This PRD does not specify a separate visual direction. | All  | Repository/design review confirms CAS uses host tokens and components and existing theme behavior; no independent theme, global CSS overrides, duplicate shell or custom styling rules are introduced.    | Must     |
| CAS-UX-002 | Responsive functional access. Dashboard and Daily Inspection must remain usable on supported desktop/mobile browsers through host components and responsive conventions. Users can select equipment, navigate between records, save, review, submit, and resolve breakdowns.                                                                  | All  | At representative host-supported desktop and phone sizes, users can complete required tasks including PV input and CX/AY inspection; keyboard access and validation feedback work using host conventions. | Must     |

### 13.1 Functional screen inventory (not visual wireframes)

| Destination        | Functional access                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Dashboard          | Overview, area availability + PV, drill-down, metric/scope/date filters and consolidated Watchlist.              |
| Daily Inspection   | Date, area, draft, completeness, mandatory PV, RMK context, CX/AY input, review and submit.                      |
| Equipment detail   | Latest verified measurements, timestamps, status, history and associated equipment when configured.              |
| Breakdown detail   | Carry-forward, authorized progress update, Solved workflow, active/solved history.                               |
| Watchlist          | View current findings; authorized manual create/update/close.                                                    |
| History and export | Scope/date/type/status filtering and authorized export.                                                          |
| Administration     | Area/asset master, lifecycle, host asset link, relationships, thresholds, import preview and correction history. |

No screen mockup, visual hierarchy, custom CSS or component geometry is prescribed here.

## 14. Non-functional requirements and release roadmap

| ID         | Requirement and expected behavior                                                                                                                            | Role      | Acceptance criteria                                                                                  | Priority |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------- | -------- |
| CAS-NF-001 | Security baseline Use host auth, parameterized queries, CSRF when cookie-based, input allowlist, rate limits, private imports, sanitized exports.            | Developer | Role matrix, IDOR, XSS, CSRF and injection tests pass; no high-severity unresolved findings.         | Must     |
| CAS-NF-002 | Performance and scaling Proposed: p95 dashboard/trend API <=2s on staging with 5 years history and 25 concurrent users; pagination and indexed queries.      | Developer | Load test with ~142k equipment-days and recorded environment; deviation documented before approval.  | Should   |
| CAS-NF-003 | Recovery and integrity Use host backup/recovery, atomic transactions, feature-flag rollback, restore drill; never drop populated CAS tables.                 | Admin     | Restore consistent session+events+audit; forced failure rolls back; regression passes after disable. | Must     |
| CAS-NF-004 | Maintainability and accessibility Document module and tests; use semantic labels, keyboard access, status text not color alone, configuration not hardcoded. | Developer | Automated and manual accessibility checks; all transition and permission tests executed.             | Must     |

### 14.1 Release roadmap

| Phase                       | Deliverable / gate                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 0 — Repository inspection   | Resolve host stack, design system, sidebar registry, permissions, SEC master and migration/API conventions; align TDD. |
| 1 — Foundation              | Native module registration, area/asset master, RBAC, audit and feature flag.                                           |
| 2 — Daily Inspection        | PV, RMK context, CX/AY forms, draft/review and submit.                                                                 |
| 3 — Breakdown               | Event persistence, carry, resolution and historical guards.                                                            |
| 4 — Visibility              | Availability + PV, area/unit drill-down, five chart families, consolidated Watchlist and export.                       |
| 5 — Migration and hardening | Staging import, automated tests, UAT, restore and rollback drills.                                                     |

No fixed schedule is asserted. Effort depends on repository findings, integration complexity, transactional history and source data quality.

## 15. Acceptance criteria and UAT catalogue

Definition of done: every Must requirement passes its acceptance criterion; server permissions and state guards tested; regression checks pass; responsive host screens validated; migration reconciled; handover complete. Original UAT-01 through UAT-54 remain mapped to their V2.0 requirement IDs. UAT-55 through UAT-57 cover the new functional requirements. Revised acceptance criteria supersede corresponding V2.0 wording.

| Test ID | Requirement | Scenario / expected result                                                                                                                                                                                                                                                                                                            |
| ------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UAT-01  | CAS-IN-001  | Authorized user opens CAS Dashboard and Daily Inspection from the existing sidebar without another login; entry is below Drawing Control; breadcrumb is Utilities / Compressed Air Supply; unauthorized menu and route are blocked.                                                                                                   |
| UAT-02  | CAS-IN-002  | No duplicate host asset record for an existing SEC; unknown import tag quarantined.                                                                                                                                                                                                                                                   |
| UAT-03  | CAS-IN-003  | Flag disabled hides CAS routes and menus; Drawing Control, Bag Filter and Consumable Room regression checks pass.                                                                                                                                                                                                                     |
| UAT-04  | CAS-PM-001  | Viewer direct POST rejected; cross-area ID access denied; no session returns 401.                                                                                                                                                                                                                                                     |
| UAT-05  | CAS-PM-002  | Inspector cannot change thresholds or submitted records; authorized edit produces audit before/after.                                                                                                                                                                                                                                 |
| UAT-06  | CAS-EM-001  | Area selection returns only equipment assigned to selected area, including Talavera; totals reconcile.                                                                                                                                                                                                                                |
| UAT-07  | CAS-EM-002  | 78 unique SEC records; Jetty CP tags preserved; no dryer section for D32/D36.                                                                                                                                                                                                                                                         |
| UAT-08  | CAS-EM-003  | Retired asset excluded from future roster, still present on previous-date reports.                                                                                                                                                                                                                                                    |
| UAT-09  | CAS-DI-001  | Selecting RMK1 loads 8 CX, 8 AY, 1 PV; selecting D36 loads 3 CX, 0 AY, 1 PV.                                                                                                                                                                                                                                                          |
| UAT-10  | CAS-DI-002  | Refresh/relogin restores draft; interruption retains last successful save; duplicate draft creation returns existing permitted draft.                                                                                                                                                                                                 |
| UAT-11  | CAS-DI-003  | Missing PV blocks submit even when every CX/AY is complete; incomplete field highlighted.                                                                                                                                                                                                                                             |
| UAT-12  | CAS-DI-004  | Injected failure after event closure rolls back all data; retry cannot create duplicate session or event.                                                                                                                                                                                                                             |
| UAT-13  | CAS-DI-005  | Original record retained; current revision used for reports; affected ranges recalculated and audit visible.                                                                                                                                                                                                                          |
| UAT-14  | CAS-AR-001  | All 3 fields required; no repeated context per CX; visible in RMK1 detail.                                                                                                                                                                                                                                                            |
| UAT-15  | CAS-AR-002  | RMK2 fields correctly named; D32/D36 and Talavera never show RMK fields.                                                                                                                                                                                                                                                              |
| UAT-16  | CAS-PV-001  | Blank invalid; 0 numeric accepted and LOW; 8.3 on D32 recorded even though low.                                                                                                                                                                                                                                                       |
| UAT-17  | CAS-PV-002  | D32 8.3 LOW (-0.2); D36 8.7 AT/ABOVE; 6.5 and 8.5 boundaries not LOW.                                                                                                                                                                                                                                                                 |
| UAT-18  | CAS-PV-003  | Each of the ten areas displays its corresponding PV data; D32 low pressure is identified; no undated reference is presented as a dated inspection; scope and freshness are respected.                                                                                                                                                 |
| UAT-19  | CAS-PV-004  | Gap on missing day; 8.5 line for D32/D36, 6.5 elsewhere; tooltip includes timestamp and unit.                                                                                                                                                                                                                                         |
| UAT-20  | CAS-CX-001  | Invalid status rejected; D38-CP3 supports same compressor input; event guard enforced.                                                                                                                                                                                                                                                |
| UAT-21  | CAS-CX-002  | Load/Unload require operating temperatures and meter under proposed matrix; inactive temperature null allowed; zero meter retained.                                                                                                                                                                                                   |
| UAT-22  | CAS-CX-003  | Meter 1000 -> 20 without event flagged; approved reset with boundary evidence supports valid interval.                                                                                                                                                                                                                                |
| UAT-23  | CAS-AY-001  | D31 8 AY independent of CX status; no AY required on D32/D36.                                                                                                                                                                                                                                                                         |
| UAT-24  | CAS-AY-002  | Negative PDP accepted if plausible/configured; blank not converted to 0; dryer breakdown independent of CX.                                                                                                                                                                                                                           |
| UAT-25  | CAS-BD-001  | New D31-CX5 event persists after reload; second concurrent create cannot duplicate active event.                                                                                                                                                                                                                                      |
| UAT-26  | CAS-BD-002  | Day 2 and day 3 use original event ID and start time; day without inspection still shows active event.                                                                                                                                                                                                                                |
| UAT-27  | CAS-BD-003  | Two notes remain in chronological history; carry-forward shows latest update.                                                                                                                                                                                                                                                         |
| UAT-28  | CAS-BD-004  | Cancel draft leaves event open; failed submit leaves event open; success closes and records new status.                                                                                                                                                                                                                               |
| UAT-29  | CAS-BD-005  | Event opened Dec 5 closed Dec 9 remains active Dec 8; later breakdown gets new event ID.                                                                                                                                                                                                                                              |
| UAT-30  | CAS-BD-006  | Active count equals filtered event list; solved records retain original finding and all updates.                                                                                                                                                                                                                                      |
| UAT-31  | CAS-DS-001  | 34/38 sample = 89.5%, not average of area percentages; counts match drill-downs.                                                                                                                                                                                                                                                      |
| UAT-32  | CAS-DS-002  | 6/8 = 75%; area summary shows associated PV; selected area detail matches summary and scope; unknown is not counted available; zero denominator shows N/A.                                                                                                                                                                            |
| UAT-33  | CAS-DS-003  | Yesterday Load, no today inspection = Unknown today; prior reading displayed with date; BD persists.                                                                                                                                                                                                                                  |
| UAT-34  | CAS-DS-004  | RMK1 data never leaks into RMK2 or Talavera; gaps visible.                                                                                                                                                                                                                                                                            |
| UAT-35  | CAS-TR-001  | 120h over six days gives 20 h/day and 83.33% utilization; no single 120h day.                                                                                                                                                                                                                                                         |
| UAT-36  | CAS-TR-002  | 80 and 90 C plus null -> 85 C, coverage 2/3.                                                                                                                                                                                                                                                                                          |
| UAT-37  | CAS-TR-003  | 24, 26, null -> 25 C; D36 shows not applicable.                                                                                                                                                                                                                                                                                       |
| UAT-38  | CAS-TR-004  | -10 and 4 -> -3 C mean when valid; not clipped at zero.                                                                                                                                                                                                                                                                               |
| UAT-39  | CAS-TR-005  | The same date and scope returns the same value across ranges; plant, area and unit filters reconcile; null is not zero; all valid points are included; responsive host chart controls remain usable.                                                                                                                                  |
| UAT-40  | CAS-TR-006  | Day means 10,20,null -> 15 with 2/3 days; no mean when no valid values; plant means are reproducible from valid underlying equipment readings.                                                                                                                                                                                        |
| UAT-41  | CAS-WL-001  | Low D32 pressure can be added; duplicate open equipment+parameter+finding rejected.                                                                                                                                                                                                                                                   |
| UAT-42  | CAS-WL-002  | Closing retains prior notes; adding a Load unit does not change availability.                                                                                                                                                                                                                                                         |
| UAT-43  | CAS-WL-003  | Unconfigured temperature has no abnormal classification; approved threshold changes are audited and previous thresholds retained. No automatic persistent watchlist records are created.                                                                                                                                              |
| UAT-44  | CAS-HI-001  | Export matches visible scope and filters; null fields blank, formula injection escaped.                                                                                                                                                                                                                                               |
| UAT-45  | CAS-MI-001  | D37-CX4 unknown quarantined; duplicate identical PV rows collapsed, conflicting rows flagged.                                                                                                                                                                                                                                         |
| UAT-46  | CAS-MI-002  | Reimport same hash no duplicate; uncertain event end flagged; rollback retains audit and rejects live dependency.                                                                                                                                                                                                                     |
| UAT-47  | CAS-AU-001  | No UI/API delete or edit; committed change has log; rollback no success log.                                                                                                                                                                                                                                                          |
| UAT-48  | CAS-AU-002  | UTC 17:30 maps next WIB day; undated reference never charted as current timestamp.                                                                                                                                                                                                                                                    |
| UAT-49  | CAS-UX-001  | Repository/design review confirms CAS uses host tokens and components and existing theme behavior; no independent theme, global CSS overrides, duplicate shell or custom styling rules are introduced.                                                                                                                                |
| UAT-50  | CAS-UX-002  | At representative host-supported desktop and phone sizes, users can complete required tasks including PV input and CX/AY inspection; keyboard access and validation feedback work using host conventions.                                                                                                                             |
| UAT-51  | CAS-NF-001  | Role matrix, IDOR, XSS, CSRF and injection tests pass; no high-severity unresolved findings.                                                                                                                                                                                                                                          |
| UAT-52  | CAS-NF-002  | Load test with ~142k equipment-days and recorded environment; deviation documented before approval.                                                                                                                                                                                                                                   |
| UAT-53  | CAS-NF-003  | Restore consistent session+events+audit; forced failure rolls back; regression passes after disable.                                                                                                                                                                                                                                  |
| UAT-54  | CAS-NF-004  | Automated and manual accessibility checks; all transition and permission tests executed.                                                                                                                                                                                                                                              |
| UAT-55  | CAS-DS-005  | Plant > RMK1 > D31-CX1 returns only that area and compressor; associated dryer is shown only when relationship is configured; last observation timestamps and stale/unknown values are explicit; no dryer is invented for D32/D36.                                                                                                    |
| UAT-56  | CAS-TR-007  | Switching from plant average to RMK1 average to D31-CX1 changes scope and coverage without changing underlying readings. AY charts offer AY tags, not CX tags; areas without AY show not applicable.                                                                                                                                  |
| UAT-57  | CAS-WL-004  | Open events appear once and elapsed duration is not reset by daily carry-forward; solved events leave active list. Low D32-PV1 is flagged only from a verified reading (or shown explicitly as undated reference); temperature/PDP flags appear only where thresholds approved; no duplicate persistent watchlist entry is generated. |

## 16. Developer handover, assumptions and open decisions

### 16.1 Open decisions

| Decision                         | Status / owner action                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A-01 Host implementation         | Inspect repository: actual routes, sidebar registry, CSS tokens, UI components, permissions, stack and database. Do not infer from Drawing Control or screenshots.                                           |
| A-02 Field requiredness          | Engineering approves status-specific matrix, accessibility exceptions, meter limits.                                                                                                                         |
| A-03 Pressure convention         | Confirm gauge vs absolute; low limits approved; upper limits not supplied.                                                                                                                                   |
| A-04 Cooling Tower flow          | Confirm supplied Nm³/h unit; preserve until verified.                                                                                                                                                        |
| A-05 Session policy              | Approve one submitted area/day, correction workflow, stale cutoff and area scope.                                                                                                                            |
| A-06 Roles and Watchlist         | Confirm actual host permission mapping and progress/correction authorization; proposed ordering and aggregate semantics for dashboard findings.                                                              |
| A-07 Historical data             | Provide Google Sheets export, verify D37-CX4 discrepancy, conflicts and timestamps.                                                                                                                          |
| A-08 Retention / performance     | Approve retention, staging load target, recovery objectives and export limits.                                                                                                                               |
| A-09 Asset specs                 | Supply manufacturer, model, lifecycle dates, pairing and measurement limits; no assumed dryer mapping.                                                                                                       |
| A-10 Additional threshold values | Approve compressor and dryer outlet, element outlet, PDP and other parameter limits before abnormal classification.                                                                                          |
| A-11 Plant trend aggregation     | Confirm proposed equipment-weighted all-area mean and PV comparison/aggregation semantics.                                                                                                                   |
| A-12 TDD alignment               | Update companion TDD navigation, screen design, analytics query contracts, watchlist read model, tests and traceability for CAS-DS-005, CAS-TR-007 and CAS-WL-004; remove obsolete custom UI specifications. |

### 16.2 Mandatory developer steps

Inspect the host repository before coding. Reuse existing account, role, routing, sidebar, CSS token and component infrastructure. Implement through additive changes and existing migration tools. Do not introduce unrelated changes. Deliver source code, migrations, tests, configuration, admin/user guides and updated traceability evidence. Align the companion TDD with this PRD before release.

### 16.3 Glossary

| Term               | Definition                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| SEC                | Plant equipment tag.                                                                             |
| CX / CP            | Compressor equipment.                                                                            |
| AY                 | Air Dryer.                                                                                       |
| PV                 | Pressure Vessel.                                                                                 |
| PDP                | Pressure Dew Point.                                                                              |
| RMK / FMD / RMP    | Operational area labels as supplied.                                                             |
| WIB                | Asia/Jakarta, UTC+7.                                                                             |
| Availability       | Project-specific fraction of Load + Standby compressors.                                         |
| Solved             | Closed breakdown event, not an operational status.                                               |
| Watchlist          | Manual follow-up records and consolidated dashboard condition findings, distinguished by source. |
| Host design system | Existing TQ-CMMS CSS tokens, shared components, styles and interaction conventions.              |

### 16.4 Requirement catalogue summary

57 requirements — 56 Must, 1 Should. The 54 original requirement IDs are retained; 3 dashboard-specific IDs are added. Future scope is separately identified in Section 2. The PRD is revised only; the companion TDD and production application have not been modified.
