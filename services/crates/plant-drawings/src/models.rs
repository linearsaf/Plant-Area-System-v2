use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsNavItemDto {
    pub key: String,
    pub label: String,
    pub href: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsMeDto {
    pub id: String,
    pub name: String,
    pub role: String,
    pub navigation: Vec<DrawingsNavItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DirectoryPersonDto {
    pub id: String,
    pub name: String,
    pub position: String,
    pub role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct PeopleResponseDto {
    pub people: Vec<DirectoryPersonDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct PersonRefDto {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct MasterItemDto {
    pub id: String,
    pub name: String,
    pub active: bool,
    pub sort_order: i32,
    pub version: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsMastersDto {
    pub disciplines: Vec<MasterItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct StampPlacementDto {
    pub x: f64,
    pub y: f64,
    pub scale: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RevisionSummaryDto {
    pub id: String,
    pub revision_no: String,
    pub status: String,
    pub cycle: i32,
    pub stamp_placement: Option<StampPlacementDto>,
    pub verify_token: Option<String>,
    pub change_note: String,
    pub has_file: bool,
    pub file_name: Option<String>,
    pub page_count: Option<i32>,
    pub created_by: PersonRefDto,
    pub submitted_at: Option<String>,
    pub completed_at: Option<String>,
    pub obsolete_at: Option<String>,
    pub cancelled_at: Option<String>,
    pub cancel_reason: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingListItemDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub discipline: Option<String>,
    pub owner: PersonRefDto,
    pub source: String,
    pub revision_id: String,
    pub revision_no: String,
    pub status: String,
    pub revising: bool,
    pub voided: bool,
    pub released_at: Option<String>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingPageDto {
    pub items: Vec<DrawingListItemDto>,
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counts: Option<BTreeMap<String, usize>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingPermissionsDto {
    pub edit: bool,
    pub correct: bool,
    pub void: bool,
    pub transfer_owner: bool,
    pub see_wip: bool,
    pub timeline: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingVoidedDto {
    pub at: String,
    pub reason: String,
    pub by: PersonRefDto,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct ApprovalStepDto {
    pub level: i32,
    pub assignee: PersonRefDto,
    pub assigned_by: PersonRefDto,
    pub assigned_at: String,
    pub inactive: bool,
    pub decided: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct NamedAttachmentDto {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct ApprovalActionViewDto {
    pub id: String,
    pub revision_id: String,
    pub cycle: i32,
    pub level: i32,
    pub decision: String,
    pub note: String,
    pub actor: PersonRefDto,
    pub actor_role: String,
    pub attachments: Vec<NamedAttachmentDto>,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct WorkflowAvailabilityDto {
    pub submit: bool,
    pub check: bool,
    pub approve_l1: bool,
    pub approve_l2: bool,
    pub reassign: bool,
    pub new_revision: bool,
    pub cancel_revision: bool,
    pub maker_blocked: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingWorkflowDto {
    pub steps: Vec<ApprovalStepDto>,
    pub actions: Vec<ApprovalActionViewDto>,
    pub available: WorkflowAvailabilityDto,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingDetailDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub discipline_id: Option<String>,
    pub discipline: Option<String>,
    pub description: String,
    pub owner: PersonRefDto,
    pub uploaded_by: PersonRefDto,
    pub source: String,
    pub legacy_note: Option<String>,
    pub version: i32,
    pub voided: Option<DrawingVoidedDto>,
    pub released: Option<RevisionSummaryDto>,
    pub current: Option<RevisionSummaryDto>,
    pub revising: bool,
    pub revisions: Vec<RevisionSummaryDto>,
    pub permissions: DrawingPermissionsDto,
    pub workflow: DrawingWorkflowDto,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TimelineEntryDto {
    pub id: String,
    pub action: String,
    pub actor: PersonRefDto,
    pub details: Value,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TimelinePageDto {
    pub items: Vec<TimelineEntryDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsAuditItemDto {
    pub id: String,
    pub action: String,
    pub actor: PersonRefDto,
    pub details: Value,
    pub created_at: String,
    pub target_type: String,
    pub target_id: String,
    pub drawing_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsAuditPageDto {
    pub items: Vec<DrawingsAuditItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingOwnersDto {
    pub names: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct HacSuggestionsDto {
    pub items: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct NotificationItemDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub href: String,
    pub read: bool,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct NotificationPageDto {
    pub items: Vec<NotificationItemDto>,
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct ActionableNotificationsDto {
    pub unread: usize,
    pub task_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<NotificationItemDto>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestListItemDto {
    pub id: String,
    pub number: String,
    pub hac: String,
    pub description: String,
    pub status: String,
    pub requester: PersonRefDto,
    pub drafter: Option<PersonRefDto>,
    pub drawing_id: Option<String>,
    pub updated_at: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestPageDto {
    pub scope: String,
    pub scopes: Vec<String>,
    pub items: Vec<RequestListItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestDrawingBriefDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestCanDto {
    pub cancel: bool,
    pub review: bool,
    pub drafter_decision: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestDetailDto {
    #[serde(flatten)]
    pub item: RequestListItemDto,
    pub purpose: String,
    pub reviewer: Option<PersonRefDto>,
    pub review_note: String,
    pub drafter_note: String,
    pub close_reason: Option<String>,
    pub closed_at: Option<String>,
    pub version: i32,
    pub images: Vec<NamedAttachmentDto>,
    pub drawing: Option<RequestDrawingBriefDto>,
    pub can: RequestCanDto,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TaskItemDto {
    pub kind: String,
    pub key: String,
    pub drawing_id: Option<String>,
    pub revision_id: Option<String>,
    pub request_id: Option<String>,
    pub number: Option<String>,
    pub title: Option<String>,
    pub revision_no: Option<String>,
    pub status: String,
    pub status_label: String,
    pub tone: String,
    pub owner: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub updated_at: String,
    pub href: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TaskListDto {
    pub items: Vec<TaskItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TaskCountDto {
    pub count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TaskCompletedCountsDto {
    pub month: usize,
    pub week: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct TaskWaitingItemDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub revision_no: String,
    pub status: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsTaskOverviewDto {
    pub items: Vec<TaskItemDto>,
    pub completed: TaskCompletedCountsDto,
    pub waiting: Vec<TaskWaitingItemDto>,
    pub waiting_total: usize,
    pub directory_unavailable: bool,
    pub requests_truncated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsDashboardQuarterDto {
    pub quarter: i32,
    pub released: usize,
    pub legacy: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsDashboardRecentDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub revision_no: String,
    pub released_at: String,
    pub legacy: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsDashboardDto {
    pub year: i32,
    pub current_year: i32,
    #[serde(rename = "final")]
    pub final_count: usize,
    pub in_progress: Option<usize>,
    pub waiting: Option<usize>,
    pub rejected: Option<usize>,
    pub series: Vec<DrawingsDashboardQuarterDto>,
    pub recent: Vec<DrawingsDashboardRecentDto>,
    pub tasks: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsTrendSeriesDto {
    pub key: String,
    pub label: String,
    pub values: Vec<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsPortalTrendDto {
    pub dates: Vec<String>,
    pub unit: String,
    pub series: Vec<DrawingsTrendSeriesDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DiscoveryDrawingDto {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub discipline_name: Option<String>,
    pub work_status: String,
    pub has_released: bool,
    pub other_hacs: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DiscoveryRequestDto {
    pub id: String,
    pub number: String,
    pub hac: String,
    pub description: String,
    pub status: String,
    pub requester_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingsDiscoveryDto {
    pub drawings: Vec<DiscoveryDrawingDto>,
    pub requests: Vec<DiscoveryRequestDto>,
}

// --- Phase 6B: Uploads, Stamp Slot, Public Verification, & Write DTOs ---

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct StagedFileDto {
    pub file_id: String,
    pub kind: String,
    pub name: String,
    pub size: i64,
    pub sha256: String,
    pub page_count: Option<i32>,
    pub mime: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct StampSlotSuggestionDto {
    pub x: f64,
    pub y: f64,
    pub scale: String,
    pub width_pt: f64,
    pub height_pt: f64,
    pub page_width_pt: f64,
    pub page_height_pt: f64,
    pub source: String,
    pub clear: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct PublicApprovalDto {
    pub level: i32,
    pub label: String,
    pub actor_name: String,
    pub actor_role_label: String,
    pub decided_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct PublicDrawingVerificationDto {
    pub drawing_id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub discipline: Option<String>,
    pub revision_no: String,
    pub drawn_by: String,
    pub released_at: String,
    pub status: String,
    pub voided_at: Option<String>,
    pub latest_revision_no: Option<String>,
    pub latest_released_at: Option<String>,
    pub approvals: Vec<PublicApprovalDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingCreateResultDto {
    pub id: String,
    pub revision_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingUpdateResultDto {
    pub id: String,
    pub version: i32,
    pub changed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct DrawingVersionResultDto {
    pub id: String,
    pub version: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RevisionStatusResultDto {
    pub id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle: Option<i32>,
    pub version: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RevisionCreateResultDto {
    pub id: String,
    pub revision_no: String,
    pub version: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestCreateResultDto {
    pub id: String,
    pub number: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct RequestDecisionResultDto {
    pub id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drawing_id: Option<String>,
    pub version: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "drawings/")]
pub struct NotificationReadResultDto {
    pub updated: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionContextDto {
    pub drawing_id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub revision_no: String,
    pub status: String,
    pub voided: bool,
    pub has_file: bool,
}
