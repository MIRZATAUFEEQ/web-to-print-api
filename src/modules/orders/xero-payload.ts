import type { PaymentStatus, PricingBreakdown } from "../../contracts/domain";
import type { SavedDesignConfiguration } from "../designer/designer.types";
import type { XeroLineItemPayload, XeroSalesInvoicePayload } from "./orders.types";

function round2(value: number): number {
  return Number(value.toFixed(2));
}

export interface BuildXeroLineInput {
  productName: string;
  configuration: SavedDesignConfiguration;
  pricing: PricingBreakdown;
  xeroAccountCode: string;
  xeroTaxType: string;
}

export interface BuildMultiLineXeroPayloadInput {
  orderNumber: string;
  invoiceNumber: string;
  invoiceDateIso: string;
  contactName: string;
  emailAddress: string;
  organizationName: string;
  taxNumber: string | null;
  xeroContactId: string | null;
  currency: string;
  vatRate: number;
  subtotalNet: number;
  discountTotal: number;
  netAfterDiscount: number;
  totalTax: number;
  totalGross: number;
  paymentStatus: PaymentStatus;
  lines: readonly BuildXeroLineInput[];
}

export interface BuildXeroPayloadInput {
  orderNumber: string;
  invoiceNumber: string;
  invoiceDateIso: string;
  contactName: string;
  emailAddress: string;
  organizationName: string;
  taxNumber: string | null;
  xeroContactId: string | null;
  productName: string;
  configuration: SavedDesignConfiguration;
  pricing: PricingBreakdown;
  xeroAccountCode: string;
  xeroTaxType: string;
  paymentStatus: PaymentStatus;
}

/**
 * Builds the Xero-ready ACCREC Sales Invoice JSONB payload for single- or multi-line orders.
 */
export function buildMultiLineXeroSalesInvoicePayload(
  input: BuildMultiLineXeroPayloadInput
): XeroSalesInvoicePayload {
  const lineItems: XeroLineItemPayload[] = input.lines.map((line) => {
    const description =
      `${line.productName} (${line.configuration.width_mm}x${line.configuration.height_mm}mm, ` +
      `${line.configuration.orientation}, ${line.configuration.material_key}, qty ${line.pricing.quantity})`;

    return {
      Description: description,
      Quantity: line.pricing.quantity,
      UnitAmountNet: round2(line.pricing.unit_price_net),
      DiscountPercent: round2(line.pricing.discount_percent),
      LineAmountNet: round2(line.pricing.net_after_discount),
      AccountCode: line.xeroAccountCode,
      TaxType: line.xeroTaxType,
      TaxAmount: round2(line.pricing.vat_amount),
      LineTotalGross: round2(line.pricing.total_gross),
    };
  });

  return {
    Type: "ACCREC",
    ContactName: input.contactName,
    EmailAddress: input.emailAddress,
    OrganizationName: input.organizationName,
    TaxNumber: input.taxNumber,
    XeroContactId: input.xeroContactId,
    InvoiceNumber: input.invoiceNumber,
    InvoiceDate: input.invoiceDateIso.slice(0, 10),
    Reference: input.orderNumber,
    CurrencyCode: input.currency,
    LineAmountTypes: "Exclusive",
    LineItems: lineItems,
    SubtotalNet: round2(input.subtotalNet),
    DiscountTotal: round2(input.discountTotal),
    NetAfterDiscount: round2(input.netAfterDiscount),
    TotalTax: round2(input.totalTax),
    Total: round2(input.totalGross),
    VatRate: input.vatRate,
    PaymentStatus: input.paymentStatus,
  };
}

/**
 * Builds the Xero-ready ACCREC Sales Invoice JSONB payload persisted immutably on every `orders` row.
 */
export function buildXeroSalesInvoicePayload(
  input: BuildXeroPayloadInput
): XeroSalesInvoicePayload {
  return buildMultiLineXeroSalesInvoicePayload({
    orderNumber: input.orderNumber,
    invoiceNumber: input.invoiceNumber,
    invoiceDateIso: input.invoiceDateIso,
    contactName: input.contactName,
    emailAddress: input.emailAddress,
    organizationName: input.organizationName,
    taxNumber: input.taxNumber,
    xeroContactId: input.xeroContactId,
    currency: input.pricing.currency,
    vatRate: input.pricing.vat_rate,
    subtotalNet: input.pricing.subtotal_net,
    discountTotal: input.pricing.discount_amount,
    netAfterDiscount: input.pricing.net_after_discount,
    totalTax: input.pricing.vat_amount,
    totalGross: input.pricing.total_gross,
    paymentStatus: input.paymentStatus,
    lines: [
      {
        productName: input.productName,
        configuration: input.configuration,
        pricing: input.pricing,
        xeroAccountCode: input.xeroAccountCode,
        xeroTaxType: input.xeroTaxType,
      },
    ],
  });
}
