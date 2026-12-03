import type {
  DivisionSlug,
  OrderStage,
  PaymentStatus,
  PricingBreakdown,
  ProofStatus,
} from "../../contracts/domain";
import type { SavedDesignConfiguration } from "../designer/designer.types";

export interface XeroLineItemPayload {
  Description: string;
  Quantity: number;
  UnitAmountNet: number;
  DiscountPercent: number;
  LineAmountNet: number;
  AccountCode: string;
  TaxType: string;
  TaxAmount: number;
  LineTotalGross: number;
}

export interface XeroSalesInvoicePayload {
  Type: "ACCREC";
  ContactName: string;
  EmailAddress: string;
  OrganizationName: string;
  TaxNumber: string | null;
  XeroContactId: string | null;
  InvoiceNumber: string;
  InvoiceDate: string;
  Reference: string;
  CurrencyCode: string;
  LineAmountTypes: "Exclusive";
  LineItems: XeroLineItemPayload[];
  SubtotalNet: number;
  DiscountTotal: number;
  NetAfterDiscount: number;
  TotalTax: number;
  Total: number;
  VatRate: number;
  PaymentStatus: PaymentStatus;
}

export interface OrderDbRow {
  id: string;
  order_number: string;
  invoice_number: string;
  customer_id: string;
  organization_id: string;
  stage: OrderStage;
  payment_status: PaymentStatus;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  currency: string;
  subtotal_net: number | string;
  discount_total: number | string;
  vat_rate: number | string;
  vat_amount: number | string;
  total_gross: number | string;
  xero_payload: unknown;
  xero_sync_status: "pending" | "exported" | "synced";
  reordered_from_order_id: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrderItemDbRow {
  id: string;
  order_id: string;
  product_id: string;
  saved_design_id: string | null;
  division_slug: DivisionSlug;
  product_name: string;
  configuration: unknown;
  quantity: number | string;
  unit_price_net: number | string;
  discount_percent: number | string;
  line_total_net: number | string;
  line_vat: number | string;
  line_total_gross: number | string;
  xero_account_code: string;
  xero_tax_type: string;
  has_csv_variable_data: boolean;
  csv_upload_path: string | null;
  csv_row_count: number | null;
}

export interface ProofVersionDbRow {
  id: string;
  order_id: string;
  order_item_id: string;
  version_number: number | string;
  status: ProofStatus;
  proof_file_path: string;
  source_snapshot: unknown;
  customer_comment: string | null;
  created_by: string;
  created_at: string;
}

export interface CheckoutOrderResult {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  checkoutUrl: string;
  stripeSessionId: string;
  stage: OrderStage;
  paymentStatus: PaymentStatus;
  pricing: PricingBreakdown;
  xeroSyncStatus: "pending" | "exported" | "synced";
}

export interface OrderInvoiceLineItem {
  id: string;
  product_id: string;
  saved_design_id: string | null;
  division_slug: DivisionSlug;
  product_name: string;
  configuration: SavedDesignConfiguration;
  quantity: number;
  unit_price_net: number;
  discount_percent: number;
  line_total_net: number;
  line_vat: number;
  line_total_gross: number;
  xero_account_code: string;
  xero_tax_type: string;
}

export interface OrderInvoiceView {
  order_id: string;
  order_number: string;
  invoice_number: string;
  stage: OrderStage;
  payment_status: PaymentStatus;
  currency: string;
  subtotal_net: number;
  discount_total: number;
  net_after_discount: number;
  vat_rate: number;
  vat_amount: number;
  total_gross: number;
  customer: {
    id: string;
    email: string;
    full_name: string | null;
  };
  organization: {
    id: string;
    name: string;
    billing_email: string | null;
    tax_number: string | null;
  };
  items: OrderInvoiceLineItem[];
  xero_payload: XeroSalesInvoicePayload;
  xero_sync_status: "pending" | "exported" | "synced";
  created_at: string;
  updated_at: string;
}

export interface StripeWebhookProcessingResult {
  received: true;
  eventId: string;
  eventType: string;
  duplicate: boolean;
  orderId: string | null;
  paymentStatus?: PaymentStatus | undefined;
  stage?: OrderStage | undefined;
  initialProofIds?: string[] | undefined;
}
