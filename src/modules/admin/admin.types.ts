import type {
  DesignerDocument,
  DivisionSlug,
  OrderStage,
  OrgRole,
  PaymentStatus,
  ProofStatus,
} from "../../contracts/domain";
import type { AuthUserRole } from "../auth/auth.types";
import type { SavedDesignConfiguration } from "../designer/designer.types";
import type { XeroSalesInvoicePayload } from "../orders/orders.types";
import type { OrderApprovalGateStatus } from "../production/approval-gate";
import type { ProductionFileRecord } from "../production/production.types";
import type { ProofApprovalLogView, ProofVersionView } from "../proofs/proofs.types";

export interface AdminCustomerBrief {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
}

export interface AdminOrganizationBrief {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
}

/**
 * Searchable job summary row returned by `GET /api/v1/admin/orders`.
 */
export interface AdminOrderSummary {
  id: string;
  order_number: string;
  invoice_number: string;
  stage: OrderStage;
  payment_status: PaymentStatus;
  is_archived: boolean;
  reordered_from_order_id: string | null;
  currency: string;
  subtotal_net: number;
  discount_total: number;
  vat_rate: number;
  vat_amount: number;
  total_gross: number;
  xero_sync_status: "pending" | "exported" | "synced";
  customer: AdminCustomerBrief;
  organization: AdminOrganizationBrief;
  item_count: number;
  divisions: DivisionSlug[];
  primary_product_name: string | null;
  has_csv_variable_data: boolean;
  csv_row_count: number | null;
  latest_proof_version: number | null;
  latest_proof_status: ProofStatus | null;
  ready_for_production: boolean;
  blocking_reason: string | null;
  production_file_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminOrdersListResponse {
  orders: AdminOrderSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminOrderItemDetail {
  id: string;
  product_id: string;
  saved_design_id: string | null;
  division_slug: DivisionSlug;
  product_name: string;
  configuration: SavedDesignConfiguration;
  design_json: DesignerDocument | null;
  uploaded_artwork_path: string | null;
  uploaded_artwork_signed_url: string | null;
  quantity: number;
  unit_price_net: number;
  discount_percent: number;
  line_total_net: number;
  line_vat: number;
  line_total_gross: number;
  xero_account_code: string;
  xero_tax_type: string;
  has_csv_variable_data: boolean;
  csv_upload_path: string | null;
  csv_row_count: number | null;
}

export interface AdminProductionFileView extends ProductionFileRecord {
  signed_download_url: string | null;
}

/**
 * Complete staff job dossier returned by `GET /api/v1/admin/orders/:id`.
 */
export interface AdminOrderDetail extends AdminOrderSummary {
  xero_payload: XeroSalesInvoicePayload;
  items: AdminOrderItemDetail[];
  proofs: ProofVersionView[];
  audit_logs: ProofApprovalLogView[];
  approval_gate: OrderApprovalGateStatus;
  production_files: AdminProductionFileView[];
}

export interface AdminStageUpdateResult {
  order_id: string;
  order_number: string;
  previous_stage: OrderStage;
  stage: OrderStage;
  ready_for_production: boolean;
  note: string | null;
  updated_at: string;
}

export interface AdminArchiveResult {
  order_id: string;
  order_number: string;
  stage: OrderStage;
  is_archived: boolean;
  updated_at: string;
}

export interface AdminProductionFileDownloadView {
  file_id: string;
  order_id: string;
  order_number: string;
  file_name: string;
  file_type: ProductionFileRecord["file_type"];
  checksum_sha256: string;
  dpi: number;
  bleed_mm: number;
  row_index: number | null;
  expires_in_seconds: number;
  download_url: string;
}

export interface AdminDivisionThroughput {
  division_slug: DivisionSlug;
  division_name: string;
  order_count: number;
  item_count: number;
  total_units: number;
  paid_net_revenue: number;
  paid_gross_revenue: number;
}

/**
 * Payment-status-verified analytics report returned by `GET /api/v1/admin/analytics`.
 * Unpaid & failed orders are excluded from recognized revenue; refunded orders are tracked explicitly.
 */
export interface AdminAnalyticsReport {
  generated_at: string;
  filters: {
    dateFrom: string | null;
    dateTo: string | null;
    division: DivisionSlug | null;
  };
  totals: {
    all_orders_count: number;
    paid_orders_count: number;
    refunded_orders_count: number;
    unpaid_orders_count: number;
    failed_orders_count: number;
    ready_for_production_count: number;
    archived_count: number;
  };
  revenue: {
    currency: string;
    recognized_net_revenue: number;
    recognized_vat_total: number;
    recognized_gross_revenue: number;
    average_paid_order_value_gross: number;
    refunded_net_total: number;
    refunded_vat_total: number;
    refunded_gross_total: number;
    net_settled_after_refunds_net: number;
    net_settled_after_refunds_gross: number;
  };
  pipeline_stages: Record<OrderStage, number>;
  division_throughput: AdminDivisionThroughput[];
}

export interface AdminUserSummary {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: AuthUserRole;
  organization: {
    id: string;
    name: string;
    org_role: OrgRole;
    is_corporate: boolean;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface AdminUsersListResponse {
  users: AdminUserSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface XeroExportLineRow {
  order_id: string;
  order_number: string;
  invoice_number: string;
  invoice_date: string;
  payment_status: "paid" | "refunded";
  contact_name: string;
  email_address: string;
  currency: string;
  description: string;
  quantity: number;
  unit_amount_net: number;
  discount_percent: number;
  line_amount_net: number;
  account_code: string;
  tax_type: string;
  tax_amount: number;
  line_total_gross: number;
}

export interface XeroExportResult {
  adapter: string;
  generated_at: string;
  invoice_count: number;
  row_count: number;
  totals: {
    currency: string;
    paid_net_total: number;
    paid_vat_total: number;
    paid_gross_total: number;
    refunded_gross_total: number;
    net_settled_gross: number;
  };
  rows: XeroExportLineRow[];
}
