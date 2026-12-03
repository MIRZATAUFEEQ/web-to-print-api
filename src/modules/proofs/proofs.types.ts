import type {
  DesignerDocument,
  DivisionSlug,
  OrderStage,
  PaymentStatus,
  ProofStatus,
} from "../../contracts/domain";
import type { SavedDesignConfiguration } from "../designer/designer.types";

export const PROOF_AUDIT_ACTIONS = [
  "approved",
  "changes_requested",
  "generated",
  "invalidated",
] as const;
export type ProofAuditAction = (typeof PROOF_AUDIT_ACTIONS)[number];

export interface ProofApprovalLogDbRow {
  id: string;
  proof_version_id: string;
  order_id: string;
  action: ProofAuditAction;
  actor_user_id: string;
  actor_email: string;
  comment: string | null;
  acted_at: string;
}

export interface ProofSpecSummary {
  width_mm: number | null;
  height_mm: number | null;
  bleed_mm: number;
  safe_margin_mm: number;
  dpi: number;
  orientation: string | null;
  material_key: string | null;
  finishing_keys: string[];
  quantity: number | null;
  division_slug: DivisionSlug;
  product_name: string;
}

export interface ProofVersionView {
  id: string;
  order_id: string;
  order_item_id: string;
  version_number: number;
  status: ProofStatus;
  proof_file_path: string;
  signed_preview_url: string | null;
  source_snapshot: Record<string, unknown>;
  customer_comment: string | null;
  created_by: string;
  created_at: string;
  specs: ProofSpecSummary | null;
}

export interface ProofApprovalLogView {
  id: string;
  proof_version_id: string;
  version_number: number | null;
  order_id: string;
  action: ProofAuditAction;
  actor_user_id: string;
  actor_email: string;
  comment: string | null;
  acted_at: string;
}

export interface ProofOrderItemSummary {
  id: string;
  product_id: string;
  saved_design_id: string | null;
  division_slug: DivisionSlug;
  product_name: string;
  quantity: number;
  configuration: SavedDesignConfiguration;
  has_csv_variable_data: boolean;
  csv_row_count: number | null;
  latest_proof_id: string | null;
  latest_version_number: number | null;
  latest_status: ProofStatus | null;
  approved: boolean;
}

export interface OrderProofsOverview {
  order: {
    id: string;
    order_number: string;
    stage: OrderStage;
    payment_status: PaymentStatus;
    ready_for_production: boolean;
    blocking_reason: string | null;
    created_at: string;
    updated_at: string;
  };
  items: ProofOrderItemSummary[];
  proofs: ProofVersionView[];
  audit_logs: ProofApprovalLogView[];
}

export interface ProofMutationResult {
  order_id: string;
  order_number: string;
  stage: OrderStage;
  ready_for_production: boolean;
  proof: ProofVersionView;
  audit_log: ProofApprovalLogView;
}

export interface PostApprovalInvalidationInput {
  orderId: string;
  orderItemId: string;
  actorUserId: string;
  actorEmail: string;
  reason: string;
  updatedConfiguration?: SavedDesignConfiguration | undefined;
  updatedDesignJson?: DesignerDocument | null | undefined;
  updatedArtworkPath?: string | null | undefined;
  updatedCsvPath?: string | null | undefined;
  updatedCsvRowCount?: number | null | undefined;
  updatedCsvPreviewRows?: unknown;
}
