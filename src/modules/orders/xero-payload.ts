import type { PaymentStatus, PricingBreakdown } from "../../contracts/domain";
import type { SavedDesignConfiguration } from "../designer/designer.types";
import type { XeroSalesInvoicePayload } from "./orders.types";

function round2(value: number): number {
  return Number(value.toFixed(2));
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
 * Builds the Xero-ready ACCREC Sales Invoice JSONB payload persisted immutably on every `orders` row.
 */
export function buildXeroSalesInvoicePayload(
  input: BuildXeroPayloadInput
): XeroSalesInvoicePayload {
  const description =
    `${input.productName} (${input.configuration.width_mm}x${input.configuration.height_mm}mm, ` +
    `${input.configuration.orientation}, ${input.configuration.material_key}, qty ${input.pricing.quantity})`;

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
    CurrencyCode: input.pricing.currency,
    LineAmountTypes: "Exclusive",
    LineItems: [
      {
        Description: description,
        Quantity: input.pricing.quantity,
        UnitAmountNet: round2(input.pricing.unit_price_net),
        DiscountPercent: round2(input.pricing.discount_percent),
        LineAmountNet: round2(input.pricing.net_after_discount),
        AccountCode: input.xeroAccountCode,
        TaxType: input.xeroTaxType,
        TaxAmount: round2(input.pricing.vat_amount),
        LineTotalGross: round2(input.pricing.total_gross),
      },
    ],
    SubtotalNet: round2(input.pricing.subtotal_net),
    DiscountTotal: round2(input.pricing.discount_amount),
    NetAfterDiscount: round2(input.pricing.net_after_discount),
    TotalTax: round2(input.pricing.vat_amount),
    Total: round2(input.pricing.total_gross),
    VatRate: input.pricing.vat_rate,
    PaymentStatus: input.paymentStatus,
  };
}
