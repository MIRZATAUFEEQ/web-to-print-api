import { toFiniteNumber } from "../catalog/catalog.mappers";
import type {
  OrderDbRow,
  OrderItemDbRow,
  XeroSalesInvoicePayload,
} from "../orders/orders.types";
import { sanitizeCsvCell } from "../production/csv-merge.service";
import type { XeroExportLineRow, XeroExportResult } from "./admin.types";

export interface XeroEligibleOrderRecord {
  order: OrderDbRow;
  items: OrderItemDbRow[];
  contactName: string;
  contactEmail: string;
}

/**
 * Pluggable accounting integration seam (`PRD.MD` §14, `BUILD_BLUEPRINT.md` §17).
 * Allows switching on direct Xero OAuth2 API synchronization later without schema rework.
 */
export interface XeroSyncAdapter {
  readonly name: string;
  buildExport(records: readonly XeroEligibleOrderRecord[]): XeroExportResult;
  formatCsv(exportResult: XeroExportResult): string;
}

function toPence(amount: number): number {
  return Math.round(amount * 100);
}

function fromPence(pence: number): number {
  return Number((pence / 100).toFixed(2));
}

function round2(amount: number): number {
  return Number(amount.toFixed(2));
}

function escapeCsvCellValue(raw: string): string {
  const needsQuotes =
    raw.includes(",") ||
    raw.includes('"') ||
    raw.includes("\n") ||
    raw.includes("\r");
  if (!needsQuotes) {
    return raw;
  }
  return `"${raw.replace(/"/g, '""')}"`;
}

function safeCsvTextCell(raw: string): string {
  return escapeCsvCellValue(sanitizeCsvCell(raw).value);
}

function extractStoredXeroPayload(
  raw: unknown
): Partial<XeroSalesInvoicePayload> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return raw;
}

const XERO_CSV_HEADERS = [
  "ContactName",
  "EmailAddress",
  "InvoiceNumber",
  "InvoiceDate",
  "Reference",
  "PaymentStatus",
  "Currency",
  "Description",
  "Quantity",
  "UnitAmountNet",
  "DiscountPercent",
  "LineAmountNet",
  "AccountCode",
  "TaxType",
  "TaxAmount",
  "LineTotalGross",
] as const;

/**
 * Local Xero-ready CSV & JSON export adapter operating on persisted `orders.xero_payload`
 * and `order_items` accounting codes (`xero_account_code`, `xero_tax_type`).
 */
export class LocalXeroExportAdapter implements XeroSyncAdapter {
  public readonly name = "local_xero_csv_json";

  buildExport(records: readonly XeroEligibleOrderRecord[]): XeroExportResult {
    const rows: XeroExportLineRow[] = [];

    let paidNetPence = 0;
    let paidVatPence = 0;
    let paidGrossPence = 0;
    let refundedGrossPence = 0;
    let primaryCurrency = "GBP";
    let eligibleInvoiceCount = 0;

    for (const record of records) {
      const { order, items, contactName, contactEmail } = record;
      if (order.payment_status !== "paid" && order.payment_status !== "refunded") {
        continue;
      }

      eligibleInvoiceCount += 1;
      primaryCurrency = order.currency || primaryCurrency;
      const sign = order.payment_status === "refunded" ? -1 : 1;

      const orderNetAfterDiscountPence =
        toPence(toFiniteNumber(order.subtotal_net, "orders.subtotal_net")) -
        toPence(toFiniteNumber(order.discount_total, "orders.discount_total"));
      const orderVatPence = toPence(
        toFiniteNumber(order.vat_amount, "orders.vat_amount")
      );
      const orderGrossPence = toPence(
        toFiniteNumber(order.total_gross, "orders.total_gross")
      );

      if (order.payment_status === "paid") {
        paidNetPence += orderNetAfterDiscountPence;
        paidVatPence += orderVatPence;
        paidGrossPence += orderGrossPence;
      } else {
        refundedGrossPence += orderGrossPence;
      }

      const payload = extractStoredXeroPayload(order.xero_payload);
      const invoiceDate =
        typeof payload?.InvoiceDate === "string" && payload.InvoiceDate.length >= 10
          ? payload.InvoiceDate.slice(0, 10)
          : order.created_at.slice(0, 10);

      const resolvedContactName =
        typeof payload?.ContactName === "string" && payload.ContactName.trim().length > 0
          ? payload.ContactName.trim()
          : contactName;
      const resolvedEmail =
        typeof payload?.EmailAddress === "string" &&
        payload.EmailAddress.trim().length > 0
          ? payload.EmailAddress.trim()
          : contactEmail;

      const payloadLines = Array.isArray(payload?.LineItems) ? payload.LineItems : [];

      if (payloadLines.length > 0) {
        for (const line of payloadLines) {
          const lineNet = toFiniteNumber(line.LineAmountNet, "xero.LineAmountNet");
          const lineVat = toFiniteNumber(line.TaxAmount, "xero.TaxAmount");
          const lineGross = toFiniteNumber(line.LineTotalGross, "xero.LineTotalGross");

          rows.push({
            order_id: order.id,
            order_number: order.order_number,
            invoice_number: order.invoice_number,
            invoice_date: invoiceDate,
            payment_status: order.payment_status,
            contact_name: resolvedContactName,
            email_address: resolvedEmail,
            currency: order.currency,
            description: String(line.Description ?? order.order_number),
            quantity: toFiniteNumber(line.Quantity, "xero.Quantity"),
            unit_amount_net: round2(
              sign * toFiniteNumber(line.UnitAmountNet, "xero.UnitAmountNet")
            ),
            discount_percent: round2(
              toFiniteNumber(line.DiscountPercent, "xero.DiscountPercent")
            ),
            line_amount_net: round2(sign * lineNet),
            account_code: String(line.AccountCode ?? "200"),
            tax_type: String(line.TaxType ?? "OUTPUT2"),
            tax_amount: round2(sign * lineVat),
            line_total_gross: round2(sign * lineGross),
          });
        }
      } else {
        for (const item of items) {
          const lineNet = toFiniteNumber(
            item.line_total_net,
            "order_items.line_total_net"
          );
          const lineVat = toFiniteNumber(item.line_vat, "order_items.line_vat");
          const lineGross = toFiniteNumber(
            item.line_total_gross,
            "order_items.line_total_gross"
          );
          rows.push({
            order_id: order.id,
            order_number: order.order_number,
            invoice_number: order.invoice_number,
            invoice_date: invoiceDate,
            payment_status: order.payment_status,
            contact_name: resolvedContactName,
            email_address: resolvedEmail,
            currency: order.currency,
            description: item.product_name,
            quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
            unit_amount_net: round2(
              sign * toFiniteNumber(item.unit_price_net, "order_items.unit_price_net")
            ),
            discount_percent: round2(
              toFiniteNumber(
                item.discount_percent,
                "order_items.discount_percent"
              )
            ),
            line_amount_net: round2(sign * lineNet),
            account_code: item.xero_account_code,
            tax_type: item.xero_tax_type,
            tax_amount: round2(sign * lineVat),
            line_total_gross: round2(sign * lineGross),
          });
        }
      }
    }

    return {
      adapter: this.name,
      generated_at: new Date().toISOString(),
      invoice_count: eligibleInvoiceCount,
      row_count: rows.length,
      totals: {
        currency: primaryCurrency,
        paid_net_total: fromPence(paidNetPence),
        paid_vat_total: fromPence(paidVatPence),
        paid_gross_total: fromPence(paidGrossPence),
        refunded_gross_total: fromPence(refundedGrossPence),
        net_settled_gross: fromPence(paidGrossPence - refundedGrossPence),
      },
      rows,
    };
  }

  formatCsv(exportResult: XeroExportResult): string {
    const lines: string[] = [XERO_CSV_HEADERS.join(",")];

    for (const row of exportResult.rows) {
      const cells = [
        safeCsvTextCell(row.contact_name),
        safeCsvTextCell(row.email_address),
        safeCsvTextCell(row.invoice_number),
        escapeCsvCellValue(row.invoice_date),
        safeCsvTextCell(row.order_number),
        escapeCsvCellValue(row.payment_status),
        safeCsvTextCell(row.currency),
        safeCsvTextCell(row.description),
        String(row.quantity),
        row.unit_amount_net.toFixed(2),
        row.discount_percent.toFixed(2),
        row.line_amount_net.toFixed(2),
        safeCsvTextCell(row.account_code),
        safeCsvTextCell(row.tax_type),
        row.tax_amount.toFixed(2),
        row.line_total_gross.toFixed(2),
      ];
      lines.push(cells.join(","));
    }

    return `${lines.join("\n")}\n`;
  }
}

export const defaultXeroSyncAdapter: XeroSyncAdapter = new LocalXeroExportAdapter();
