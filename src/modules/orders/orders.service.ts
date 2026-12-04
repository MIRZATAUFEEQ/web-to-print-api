import { randomBytes } from "node:crypto";
import Stripe from "stripe";
import {
  env,
  isStripeConfigured,
  isStripeWebhookSecretConfigured,
} from "../../config/env";
import type { DesignerDocument } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { AuthenticatedUser } from "../auth/auth.types";
import { toFiniteNumber, type DivisionDbRow, type ProductDbRow } from "../catalog/catalog.mappers";
import { validateDesignerDocumentBounds } from "../designer/bounds-validator";
import { buildProofSvg, renderSvgToPngBuffer } from "../designer/designs.service";
import type {
  SavedDesignConfiguration,
  SavedDesignDbRow,
} from "../designer/designer.types";
import { defaultEmailService, type EmailService } from "../notifications/email.service";
import { calculateProductPricing } from "../pricing/pricing.service";
import type { CheckoutOrderInput } from "./orders.schemas";
import type {
  CheckoutOrderResult,
  OrderDbRow,
  OrderInvoiceLineItem,
  OrderInvoiceView,
  OrderItemDbRow,
  ProofVersionDbRow,
  StripeWebhookProcessingResult,
  XeroSalesInvoicePayload,
} from "./orders.types";
import { buildXeroSalesInvoicePayload } from "./xero-payload";

const ORDER_SELECT_COLUMNS =
  "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at";

const ORDER_ITEM_SELECT_COLUMNS =
  "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count";

interface ProfileSummaryRow {
  id: string;
  email: string;
  full_name: string | null;
}

interface OrganizationSummaryRow {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
  xero_contact_id: string | null;
}

interface SnapshotConfiguration extends SavedDesignConfiguration {
  uploaded_artwork_path?: string | null | undefined;
  design_json?: DesignerDocument | null | undefined;
  delivery_address?: string | undefined;
  notes?: string | undefined;
}

export interface CheckoutStripeClient {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
        options?: Stripe.RequestOptions
      ): Promise<{ id: string; url: string | null }>;
    };
  };
}

export interface OrderServiceDependencies {
  stripeClient?: CheckoutStripeClient | undefined;
  webhookSecret?: string | undefined;
  emailService?: EmailService | undefined;
}

let cachedStripeInstance: Stripe | null = null;

function getStripeSdkInstance(): Stripe {
  if (!cachedStripeInstance) {
    const apiKey = env.STRIPE_SECRET_KEY?.trim() || "sk_test_webhook_verify_only";
    cachedStripeInstance = new Stripe(apiKey);
  }
  return cachedStripeInstance;
}

function formatUtcDateCompact(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function generateOrderDocumentNumbers(): {
  orderNumber: string;
  invoiceNumber: string;
  dateCompact: string;
} {
  const dateCompact = formatUtcDateCompact();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return {
    orderNumber: `ORD-${dateCompact}-${suffix}`,
    invoiceNumber: `INV-${dateCompact}-${suffix}`,
    dateCompact,
  };
}

export function assertCustomerOrderAccess(
  user: AuthenticatedUser,
  record: { customer_id: string; organization_id: string | null }
): void {
  if (user.role === "admin") {
    return;
  }
  if (record.customer_id === user.id) {
    return;
  }
  if (user.organization_id && record.organization_id === user.organization_id) {
    return;
  }
  throw new AppError(
    403,
    "FORBIDDEN",
    "You do not have permission to access this order"
  );
}

export async function createStripeCheckoutSession(params: {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  customerId: string;
  customerEmail: string;
  productName: string;
  configuration: SavedDesignConfiguration;
  totalGrossPounds: number;
  currency: string;
  idempotencyKey: string;
  customStripe?: CheckoutStripeClient | undefined;
}): Promise<{ id: string; url: string }> {
  const frontendBase = env.FRONTEND_BASE_URL.replace(/\/+$/, "");
  const successUrl =
    `${frontendBase}/checkout/success?orderId=${encodeURIComponent(params.orderId)}` +
    `&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${frontendBase}/checkout/cancel?orderId=${encodeURIComponent(params.orderId)}`;

  const amountMinorUnits = Math.max(50, Math.round(params.totalGrossPounds * 100));

  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    mode: "payment",
    customer_email: params.customerEmail,
    client_reference_id: params.orderId,
    success_url: successUrl,
    cancel_url: cancelUrl,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: params.currency.toLowerCase(),
          unit_amount: amountMinorUnits,
          product_data: {
            name: `${params.productName} (${params.configuration.quantity} units)`,
            description:
              `${params.configuration.width_mm}x${params.configuration.height_mm}mm · ` +
              `${params.configuration.orientation} · ${params.configuration.material_key} (VAT inclusive)`,
          },
        },
      },
    ],
    metadata: {
      order_id: params.orderId,
      order_number: params.orderNumber,
      invoice_number: params.invoiceNumber,
      customer_id: params.customerId,
    },
    payment_intent_data: {
      metadata: {
        order_id: params.orderId,
        order_number: params.orderNumber,
      },
    },
  };

  if (params.customStripe) {
    const session = await params.customStripe.checkout.sessions.create(
      sessionParams,
      { idempotencyKey: params.idempotencyKey }
    );
    if (!session.url) {
      throw new AppError(
        502,
        "STRIPE_CHECKOUT_FAILED",
        "Stripe Checkout Session did not return a redirect URL"
      );
    }
    return { id: session.id, url: session.url };
  }

  if (isStripeConfigured()) {
    const stripe = getStripeSdkInstance();
    const session = await stripe.checkout.sessions.create(sessionParams, {
      idempotencyKey: params.idempotencyKey,
    });
    if (!session.url) {
      throw new AppError(
        502,
        "STRIPE_CHECKOUT_FAILED",
        "Stripe Checkout Session did not return a redirect URL"
      );
    }
    return { id: session.id, url: session.url };
  }

  if (env.NODE_ENV === "production") {
    throw new AppError(
      503,
      "STRIPE_NOT_CONFIGURED",
      "Stripe secret key is not configured for production checkout"
    );
  }

  const devSessionId = `cs_test_local_${randomBytes(8).toString("hex")}`;
  logger.warn(
    { orderId: params.orderId, stripeSessionId: devSessionId },
    "Using local development Stripe Checkout placeholder URL because STRIPE_SECRET_KEY is unset"
  );
  return {
    id: devSessionId,
    url: `${frontendBase}/checkout/success?orderId=${encodeURIComponent(params.orderId)}&session_id=${encodeURIComponent(devSessionId)}&mode=dev_placeholder`,
  };
}

/**
 * Recomputes authoritative server pricing, validates artwork/design ownership and bounds,
 * persists immutable `orders` + `order_items` + `xero_payload` records in `'quote'`/`'unpaid'`,
 * and creates a transactional (`mode: 'payment'`) Stripe Checkout Session.
 */
export async function createCheckoutOrder(
  user: AuthenticatedUser,
  input: CheckoutOrderInput,
  deps: OrderServiceDependencies = {}
): Promise<CheckoutOrderResult> {
  const supabase = getSupabaseAdminClient();

  let savedDesign: SavedDesignDbRow | null = null;
  if (input.saved_design_id) {
    const { data, error } = await supabase
      .from("saved_designs")
      .select(
        "id, customer_id, organization_id, product_id, template_id, name, configuration, design_json, uploaded_artwork_path, preview_image_path, created_at, updated_at"
      )
      .eq("id", input.saved_design_id)
      .maybeSingle<SavedDesignDbRow>();

    if (error) {
      throw new AppError(500, "CHECKOUT_QUERY_FAILED", "Failed to load saved design");
    }
    if (!data) {
      throw new AppError(404, "DESIGN_NOT_FOUND", "Referenced saved design was not found");
    }

    assertCustomerOrderAccess(user, data);
    if (data.product_id !== input.product_id) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "saved_design_id belongs to a different product than product_id"
      );
    }
    savedDesign = data;
  }

  const resolvedConfig =
    input.configuration ??
    (savedDesign?.configuration as SavedDesignConfiguration | undefined);
  if (!resolvedConfig) {
    throw new AppError(400, "VALIDATION_ERROR", "Product configuration is required");
  }

  const resolvedDesignJson =
    input.design_json ??
    (savedDesign?.design_json as DesignerDocument | undefined) ??
    null;

  const resolvedArtworkPath =
    input.uploaded_artwork_path !== undefined
      ? input.uploaded_artwork_path
      : savedDesign?.uploaded_artwork_path ?? null;

  if (
    resolvedArtworkPath &&
    user.role !== "admin" &&
    !resolvedArtworkPath.startsWith("templates/") &&
    !resolvedArtworkPath.startsWith(`${user.id}/`)
  ) {
    throw new AppError(
      403,
      "FORBIDDEN",
      "You do not have permission to attach this uploaded artwork path"
    );
  }

  const [pricingResult, productRowRes, profileRes, orgRes] = await Promise.all([
    calculateProductPricing({
      product_id: input.product_id,
      width_mm: resolvedConfig.width_mm,
      height_mm: resolvedConfig.height_mm,
      orientation: resolvedConfig.orientation,
      material_key: resolvedConfig.material_key,
      finishing_keys: resolvedConfig.finishing_keys,
      quantity: resolvedConfig.quantity,
    }),
    supabase
      .from("products")
      .select("id, division_id, name, xero_account_code, xero_tax_type")
      .eq("id", input.product_id)
      .eq("is_active", true)
      .maybeSingle<
        Pick<
          ProductDbRow,
          "id" | "division_id" | "name" | "xero_account_code" | "xero_tax_type"
        >
      >(),
    supabase
      .from("profiles")
      .select("id, email, full_name")
      .eq("id", user.id)
      .maybeSingle<ProfileSummaryRow>(),
    supabase
      .from("organizations")
      .select("id, name, billing_email, tax_number, xero_contact_id")
      .eq("id", user.organization_id)
      .maybeSingle<OrganizationSummaryRow>(),
  ]);

  if (productRowRes.error || !productRowRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Configured product was not found");
  }
  if (profileRes.error || !profileRes.data) {
    throw new AppError(500, "CHECKOUT_QUERY_FAILED", "Failed to load customer profile");
  }

  const { data: divisionRow, error: divisionError } = await supabase
    .from("divisions")
    .select("id, slug, default_bleed_mm, default_safe_margin_mm")
    .eq("id", productRowRes.data.division_id)
    .maybeSingle<
      Pick<
        DivisionDbRow,
        "id" | "slug" | "default_bleed_mm" | "default_safe_margin_mm"
      >
    >();

  if (divisionError || !divisionRow) {
    throw new AppError(500, "CHECKOUT_QUERY_FAILED", "Failed to load division settings");
  }

  if (resolvedDesignJson) {
    if (resolvedDesignJson.product_id !== input.product_id) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "design_json.product_id must match product_id"
      );
    }

    const bounds = validateDesignerDocumentBounds({
      document: resolvedDesignJson,
      expected_width_mm: resolvedConfig.width_mm,
      expected_height_mm: resolvedConfig.height_mm,
      minimum_safe_margin_mm: toFiniteNumber(
        divisionRow.default_safe_margin_mm,
        "default_safe_margin_mm"
      ),
    });

    if (!bounds.valid) {
      throw new AppError(
        400,
        "DESIGN_BOUNDS_INVALID",
        "Design artwork violates printable safe boundaries or fitting rules",
        bounds.violations
      );
    }
  }

  const { pricing } = pricingResult;
  const { orderNumber, invoiceNumber } = generateOrderDocumentNumbers();
  const nowIso = new Date().toISOString();
  const contactName =
    input.billing_name ?? profileRes.data.full_name ?? user.email;
  const billingEmail =
    input.billing_email ?? orgRes.data?.billing_email ?? profileRes.data.email;
  const orgName = orgRes.data?.name ?? contactName;

  const xeroPayload = buildXeroSalesInvoicePayload({
    orderNumber,
    invoiceNumber,
    invoiceDateIso: nowIso,
    contactName,
    emailAddress: billingEmail,
    organizationName: orgName,
    taxNumber: orgRes.data?.tax_number ?? null,
    xeroContactId: orgRes.data?.xero_contact_id ?? null,
    productName: productRowRes.data.name,
    configuration: resolvedConfig,
    pricing,
    xeroAccountCode: productRowRes.data.xero_account_code,
    xeroTaxType: productRowRes.data.xero_tax_type,
    paymentStatus: "unpaid",
  });

  const { data: insertedOrder, error: orderInsertError } = await supabase
    .from("orders")
    .insert({
      order_number: orderNumber,
      invoice_number: invoiceNumber,
      customer_id: user.id,
      organization_id: user.organization_id,
      stage: "quote",
      payment_status: "unpaid",
      currency: pricing.currency,
      subtotal_net: pricing.subtotal_net,
      discount_total: pricing.discount_amount,
      vat_rate: pricing.vat_rate,
      vat_amount: pricing.vat_amount,
      total_gross: pricing.total_gross,
      xero_payload: xeroPayload,
      xero_sync_status: "pending",
    })
    .select(ORDER_SELECT_COLUMNS)
    .single<OrderDbRow>();

  if (orderInsertError || !insertedOrder) {
    throw new AppError(500, "CHECKOUT_CREATE_FAILED", "Failed to persist quote order");
  }

  const snapshotConfig: SnapshotConfiguration = {
    ...resolvedConfig,
    uploaded_artwork_path: resolvedArtworkPath,
    design_json: resolvedDesignJson,
    ...(input.delivery_address ? { delivery_address: input.delivery_address } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  };

  const { error: itemInsertError } = await supabase.from("order_items").insert({
    order_id: insertedOrder.id,
    product_id: input.product_id,
    saved_design_id: savedDesign ? savedDesign.id : null,
    division_slug: divisionRow.slug,
    product_name: productRowRes.data.name,
    configuration: snapshotConfig,
    quantity: pricing.quantity,
    unit_price_net: pricing.unit_price_net,
    discount_percent: pricing.discount_percent,
    line_total_net: pricing.net_after_discount,
    line_vat: pricing.vat_amount,
    line_total_gross: pricing.total_gross,
    xero_account_code: productRowRes.data.xero_account_code,
    xero_tax_type: productRowRes.data.xero_tax_type,
  });

  if (itemInsertError) {
    await supabase.from("orders").delete().eq("id", insertedOrder.id);
    throw new AppError(
      500,
      "CHECKOUT_CREATE_FAILED",
      "Failed to persist configured order line item"
    );
  }

  let stripeSession: { id: string; url: string };
  try {
    stripeSession = await createStripeCheckoutSession({
      orderId: insertedOrder.id,
      orderNumber,
      invoiceNumber,
      customerId: user.id,
      customerEmail: billingEmail,
      productName: productRowRes.data.name,
      configuration: resolvedConfig,
      totalGrossPounds: pricing.total_gross,
      currency: pricing.currency,
      idempotencyKey: `checkout_${insertedOrder.id}_${input.idempotency_key ?? "attempt_1"}`,
      customStripe: deps.stripeClient,
    });
  } catch (err: unknown) {
    await supabase.from("orders").delete().eq("id", insertedOrder.id);
    throw err;
  }

  const { error: sessionUpdateError } = await supabase
    .from("orders")
    .update({ stripe_session_id: stripeSession.id })
    .eq("id", insertedOrder.id);

  if (sessionUpdateError) {
    logger.warn(
      { orderId: insertedOrder.id, err: sessionUpdateError.message },
      "Failed storing stripe_session_id onto newly created quote order"
    );
  }

  return {
    orderId: insertedOrder.id,
    orderNumber,
    invoiceNumber,
    checkoutUrl: stripeSession.url,
    stripeSessionId: stripeSession.id,
    stage: "quote",
    paymentStatus: "unpaid",
    pricing,
    xeroSyncStatus: "pending",
  };
}

function buildFallbackOrderDocument(
  order: OrderDbRow,
  item: OrderItemDbRow,
  config: SnapshotConfiguration
): DesignerDocument {
  if (config.design_json) {
    return config.design_json;
  }

  const bleedMm = 3;
  const safeMarginMm = 5;
  const widthMm = config.width_mm || 210;
  const heightMm = config.height_mm || 148;

  return {
    version: 1,
    product_id: item.product_id,
    template_id: null,
    width_mm: widthMm,
    height_mm: heightMm,
    bleed_mm: bleedMm,
    safe_margin_mm: safeMarginMm,
    elements: [
      {
        id: "uploaded-artwork-proof",
        type: config.uploaded_artwork_path ? "logo" : "text",
        x_mm: safeMarginMm,
        y_mm: safeMarginMm,
        width_mm: Math.max(10, widthMm - safeMarginMm * 2),
        height_mm: Math.max(10, heightMm - safeMarginMm * 2),
        rotation_deg: 0,
        ...(config.uploaded_artwork_path
          ? { asset_path: config.uploaded_artwork_path }
          : {
              text: `${item.product_name} · ${order.order_number}`,
              font_family: "Inter",
              font_size_pt: 16,
              color: "#141413",
              align: "center",
            }),
      },
    ],
  };
}

async function generateInitialOrderProofs(
  order: OrderDbRow,
  items: readonly OrderItemDbRow[],
  stripeEventId: string
): Promise<ProofVersionDbRow[]> {
  const supabase = getSupabaseAdminClient();
  const createdProofs: ProofVersionDbRow[] = [];
  const yyyymmdd = formatUtcDateCompact(new Date(order.created_at));

  for (const item of items) {
    const { data: existingProof } = await supabase
      .from("proof_versions")
      .select(
        "id, order_id, order_item_id, version_number, status, proof_file_path, source_snapshot, customer_comment, created_by, created_at"
      )
      .eq("order_item_id", item.id)
      .eq("version_number", 1)
      .maybeSingle<ProofVersionDbRow>();

    if (existingProof) {
      createdProofs.push(existingProof);
      continue;
    }

    const config = item.configuration as SnapshotConfiguration;
    const proofDoc = buildFallbackOrderDocument(order, item, config);
    const bounds = validateDesignerDocumentBounds({ document: proofDoc });

    const svg = buildProofSvg({
      document: proofDoc,
      backgroundHex: "#FFFFFF",
      fittedPlaceholders: bounds.fitted_placeholders,
      uploadedArtworkPath: config.uploaded_artwork_path ?? null,
    });

    const pngBuffer = await renderSvgToPngBuffer(svg, 800);
    const fileExt = pngBuffer ? "png" : "svg";
    const uploadBytes = pngBuffer ?? Buffer.from(svg, "utf8");
    const contentType = pngBuffer ? "image/png" : "image/svg+xml";

    const proofStoragePath = `orders/${order.order_number}/${order.order_number}_${item.division_slug}_${yyyymmdd}_proof_v1.${fileExt}`;

    const { error: uploadError } = await supabase.storage
      .from(env.SUPABASE_BUCKET_PROOFS)
      .upload(proofStoragePath, uploadBytes, {
        contentType,
        upsert: true,
      });

    if (uploadError) {
      throw new AppError(
        502,
        "PROOF_STORAGE_FAILED",
        `Failed storing initial v1 proof preview: ${uploadError.message}`
      );
    }

    const sourceSnapshot = {
      order_id: order.id,
      order_number: order.order_number,
      order_item_id: item.id,
      product_id: item.product_id,
      division_slug: item.division_slug,
      configuration: config,
      design_json: proofDoc,
      uploaded_artwork_path: config.uploaded_artwork_path ?? null,
      fitted_placeholders: bounds.fitted_placeholders,
      stripe_event_id: stripeEventId,
      generated_at_utc: new Date().toISOString(),
    };

    const { data: insertedProof, error: proofInsertError } = await supabase
      .from("proof_versions")
      .insert({
        order_id: order.id,
        order_item_id: item.id,
        version_number: 1,
        status: "pending_review",
        proof_file_path: proofStoragePath,
        source_snapshot: sourceSnapshot,
        created_by: order.customer_id,
      })
      .select(
        "id, order_id, order_item_id, version_number, status, proof_file_path, source_snapshot, customer_comment, created_by, created_at"
      )
      .single<ProofVersionDbRow>();

    if (proofInsertError || !insertedProof) {
      throw new AppError(
        500,
        "PROOF_CREATE_FAILED",
        "Failed recording initial v1 proof version"
      );
    }

    createdProofs.push(insertedProof);
  }

  return createdProofs;
}

function extractStripeEventIdentifiers(event: Stripe.Event): {
  orderId: string | null;
  sessionId: string | null;
  paymentIntentId: string | null;
  sessionPaymentStatus: string | null;
} {
  const dataObject = event.data.object as unknown as Record<string, unknown>;
  const metadata =
    typeof dataObject.metadata === "object" && dataObject.metadata !== null
      ? (dataObject.metadata as Record<string, unknown>)
      : {};

  const orderId =
    typeof metadata.order_id === "string" ? metadata.order_id : null;

  let sessionId: string | null = null;
  let paymentIntentId: string | null = null;
  let sessionPaymentStatus: string | null = null;

  if (event.type.startsWith("checkout.session.")) {
    sessionId = typeof dataObject.id === "string" ? dataObject.id : null;
    paymentIntentId =
      typeof dataObject.payment_intent === "string"
        ? dataObject.payment_intent
        : null;
    sessionPaymentStatus =
      typeof dataObject.payment_status === "string"
        ? dataObject.payment_status
        : null;
  } else if (event.type.startsWith("payment_intent.")) {
    paymentIntentId = typeof dataObject.id === "string" ? dataObject.id : null;
  } else if (event.type === "charge.refunded") {
    paymentIntentId =
      typeof dataObject.payment_intent === "string"
        ? dataObject.payment_intent
        : null;
  }

  return { orderId, sessionId, paymentIntentId, sessionPaymentStatus };
}

async function resolveOrderForWebhook(identifiers: {
  orderId: string | null;
  sessionId: string | null;
  paymentIntentId: string | null;
}): Promise<OrderDbRow | null> {
  const supabase = getSupabaseAdminClient();

  if (identifiers.orderId) {
    const { data } = await supabase
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .eq("id", identifiers.orderId)
      .maybeSingle<OrderDbRow>();
    if (data) return data;
  }

  if (identifiers.sessionId) {
    const { data } = await supabase
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .eq("stripe_session_id", identifiers.sessionId)
      .maybeSingle<OrderDbRow>();
    if (data) return data;
  }

  if (identifiers.paymentIntentId) {
    const { data } = await supabase
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .eq("stripe_payment_intent_id", identifiers.paymentIntentId)
      .maybeSingle<OrderDbRow>();
    if (data) return data;
  }

  return null;
}

/**
 * Verifies Stripe HMAC webhook signature against the raw Buffer body, enforces event
 * idempotency in `payment_events`, captures payment transitions, generates initial
 * `v1` proofs (`stage = 'proof'`, keeping `production_files` locked), and sends notifications.
 */
export async function handleStripeWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  deps: OrderServiceDependencies = {}
): Promise<StripeWebhookProcessingResult> {
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new AppError(
      400,
      "INVALID_WEBHOOK_PAYLOAD",
      "Stripe webhook requires a raw request body buffer"
    );
  }

  if (!signatureHeader || signatureHeader.trim().length === 0) {
    throw new AppError(
      400,
      "MISSING_WEBHOOK_SIGNATURE",
      "Missing stripe-signature header"
    );
  }

  const webhookSecret = deps.webhookSecret ?? env.STRIPE_WEBHOOK_SECRET?.trim();
  if (
    env.NODE_ENV === "production" &&
    !deps.webhookSecret &&
    !isStripeWebhookSecretConfigured()
  ) {
    throw new AppError(
      503,
      "STRIPE_NOT_CONFIGURED",
      "Stripe webhook secret is not configured"
    );
  }

  if (!webhookSecret) {
    throw new AppError(
      503,
      "STRIPE_NOT_CONFIGURED",
      "Stripe webhook secret is not configured"
    );
  }

  const stripe = getStripeSdkInstance();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Invalid Stripe webhook signature";
    throw new AppError(400, "INVALID_WEBHOOK_SIGNATURE", message);
  }

  const identifiers = extractStripeEventIdentifiers(event);
  const matchedOrder = await resolveOrderForWebhook(identifiers);
  const supabase = getSupabaseAdminClient();

  // Atomically claim event ID in `payment_events` so duplicate Stripe retries are idempotent no-ops.
  const { error: eventInsertError } = await supabase.from("payment_events").insert({
    stripe_event_id: event.id,
    event_type: event.type,
    order_id: matchedOrder ? matchedOrder.id : null,
    payload: event as unknown as Record<string, unknown>,
  });

  if (eventInsertError) {
    if (eventInsertError.code === "23505") {
      return {
        received: true,
        eventId: event.id,
        eventType: event.type,
        duplicate: true,
        orderId: matchedOrder?.id ?? null,
      };
    }
    throw new AppError(
      500,
      "WEBHOOK_PERSISTENCE_FAILED",
      `Failed recording payment_events entry: ${eventInsertError.message}`
    );
  }

  if (!matchedOrder) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      duplicate: false,
      orderId: null,
    };
  }

  const emailService = deps.emailService ?? defaultEmailService;

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded" ||
    event.type === "payment_intent.succeeded"
  ) {
    if (
      event.type === "checkout.session.completed" &&
      identifiers.sessionPaymentStatus === "unpaid"
    ) {
      return {
        received: true,
        eventId: event.id,
        eventType: event.type,
        duplicate: false,
        orderId: matchedOrder.id,
        paymentStatus: matchedOrder.payment_status,
        stage: matchedOrder.stage,
      };
    }

    const updatedXeroPayload: Record<string, unknown> = {
      ...(typeof matchedOrder.xero_payload === "object" &&
      matchedOrder.xero_payload !== null
        ? (matchedOrder.xero_payload as Record<string, unknown>)
        : {}),
      PaymentStatus: "paid",
    };

    const nextStage = matchedOrder.stage === "quote" ? "proof" : matchedOrder.stage;

    const { data: paidOrder, error: orderUpdateError } = await supabase
      .from("orders")
      .update({
        payment_status: "paid",
        stage: nextStage,
        ...(identifiers.sessionId ? { stripe_session_id: identifiers.sessionId } : {}),
        ...(identifiers.paymentIntentId
          ? { stripe_payment_intent_id: identifiers.paymentIntentId }
          : {}),
        xero_payload: updatedXeroPayload,
      })
      .eq("id", matchedOrder.id)
      .select(ORDER_SELECT_COLUMNS)
      .single<OrderDbRow>();

    if (orderUpdateError || !paidOrder) {
      throw new AppError(
        500,
        "ORDER_UPDATE_FAILED",
        "Failed transitioning paid order into proof stage"
      );
    }

    const { data: itemRows, error: itemsError } = await supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("order_id", paidOrder.id);

    if (itemsError) {
      throw new AppError(500, "ORDER_QUERY_FAILED", "Failed loading order line items");
    }

    const orderItems = (itemRows ?? []) as OrderItemDbRow[];
    const proofs = await generateInitialOrderProofs(paidOrder, orderItems, event.id);

    const recipientEmail =
      typeof updatedXeroPayload.EmailAddress === "string" &&
      updatedXeroPayload.EmailAddress.includes("@")
        ? updatedXeroPayload.EmailAddress
        : (
            await supabase
              .from("profiles")
              .select("email")
              .eq("id", paidOrder.customer_id)
              .maybeSingle<{ email: string }>()
          ).data?.email ?? "";

    if (recipientEmail) {
      await Promise.allSettled([
        emailService.sendOrderConfirmed({
          orderId: paidOrder.id,
          orderNumber: paidOrder.order_number,
          invoiceNumber: paidOrder.invoice_number,
          recipientEmail,
          totalGross: toFiniteNumber(paidOrder.total_gross, "orders.total_gross"),
          currency: paidOrder.currency,
          idempotencyKey: event.id,
        }),
        ...(proofs[0]
          ? [
              emailService.sendProofReady({
                orderId: paidOrder.id,
                orderNumber: paidOrder.order_number,
                recipientEmail,
                versionNumber: toFiniteNumber(
                  proofs[0].version_number,
                  "proof_versions.version_number"
                ),
                proofId: proofs[0].id,
                idempotencyKey: event.id,
              }),
            ]
          : []),
      ]);
    }

    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      duplicate: false,
      orderId: paidOrder.id,
      paymentStatus: paidOrder.payment_status,
      stage: paidOrder.stage,
      initialProofIds: proofs.map((p) => p.id),
    };
  }

  if (
    event.type === "payment_intent.payment_failed" ||
    event.type === "checkout.session.expired"
  ) {
    if (matchedOrder.payment_status === "unpaid") {
      await supabase
        .from("orders")
        .update({ payment_status: "failed" })
        .eq("id", matchedOrder.id);
    }

    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      duplicate: false,
      orderId: matchedOrder.id,
      paymentStatus:
        matchedOrder.payment_status === "unpaid"
          ? "failed"
          : matchedOrder.payment_status,
      stage: matchedOrder.stage,
    };
  }

  if (event.type === "charge.refunded") {
    const updatedXeroPayload = {
      ...(typeof matchedOrder.xero_payload === "object" &&
      matchedOrder.xero_payload !== null
        ? (matchedOrder.xero_payload as Record<string, unknown>)
        : {}),
      PaymentStatus: "refunded",
    };

    await supabase
      .from("orders")
      .update({
        payment_status: "refunded",
        xero_payload: updatedXeroPayload,
      })
      .eq("id", matchedOrder.id);

    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      duplicate: false,
      orderId: matchedOrder.id,
      paymentStatus: "refunded",
      stage: matchedOrder.stage,
    };
  }

  return {
    received: true,
    eventId: event.id,
    eventType: event.type,
    duplicate: false,
    orderId: matchedOrder.id,
    paymentStatus: matchedOrder.payment_status,
    stage: matchedOrder.stage,
  };
}

/**
 * Returns customer-scoped VAT-inclusive receipt and Xero-structured line items
 * (`GET /api/v1/orders/:id/invoice`). Never queries or exposes `production_files`.
 */
export async function getOrderInvoice(
  user: AuthenticatedUser,
  orderId: string
): Promise<OrderInvoiceView> {
  const supabase = getSupabaseAdminClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (orderError) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed to load order invoice");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  assertCustomerOrderAccess(user, order);

  const [itemsRes, profileRes, orgRes] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("order_id", order.id),
    supabase
      .from("profiles")
      .select("id, email, full_name")
      .eq("id", order.customer_id)
      .maybeSingle<ProfileSummaryRow>(),
    supabase
      .from("organizations")
      .select("id, name, billing_email, tax_number, xero_contact_id")
      .eq("id", order.organization_id)
      .maybeSingle<OrganizationSummaryRow>(),
  ]);

  if (itemsRes.error) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed to load order line items");
  }

  const subtotalNet = toFiniteNumber(order.subtotal_net, "orders.subtotal_net");
  const discountTotal = toFiniteNumber(order.discount_total, "orders.discount_total");
  const netAfterDiscount = Number((subtotalNet - discountTotal).toFixed(2));
  const vatRate = toFiniteNumber(order.vat_rate, "orders.vat_rate");
  const vatAmount = toFiniteNumber(order.vat_amount, "orders.vat_amount");
  const totalGross = toFiniteNumber(order.total_gross, "orders.total_gross");

  const items: OrderInvoiceLineItem[] = ((itemsRes.data ?? []) as OrderItemDbRow[]).map(
    (item) => ({
      id: item.id,
      product_id: item.product_id,
      saved_design_id: item.saved_design_id,
      division_slug: item.division_slug,
      product_name: item.product_name,
      configuration: item.configuration as SavedDesignConfiguration,
      quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
      unit_price_net: toFiniteNumber(
        item.unit_price_net,
        "order_items.unit_price_net"
      ),
      discount_percent: toFiniteNumber(
        item.discount_percent,
        "order_items.discount_percent"
      ),
      line_total_net: toFiniteNumber(
        item.line_total_net,
        "order_items.line_total_net"
      ),
      line_vat: toFiniteNumber(item.line_vat, "order_items.line_vat"),
      line_total_gross: toFiniteNumber(
        item.line_total_gross,
        "order_items.line_total_gross"
      ),
      xero_account_code: item.xero_account_code,
      xero_tax_type: item.xero_tax_type,
    })
  );

  return {
    order_id: order.id,
    order_number: order.order_number,
    invoice_number: order.invoice_number,
    stage: order.stage,
    payment_status: order.payment_status,
    currency: order.currency,
    subtotal_net: subtotalNet,
    discount_total: discountTotal,
    net_after_discount: netAfterDiscount,
    vat_rate: vatRate,
    vat_amount: vatAmount,
    total_gross: totalGross,
    customer: {
      id: order.customer_id,
      email: profileRes.data?.email ?? "",
      full_name: profileRes.data?.full_name ?? null,
    },
    organization: {
      id: order.organization_id,
      name: orgRes.data?.name ?? "Customer Account",
      billing_email: orgRes.data?.billing_email ?? null,
      tax_number: orgRes.data?.tax_number ?? null,
    },
    items,
    xero_payload: order.xero_payload as XeroSalesInvoicePayload,
    xero_sync_status: order.xero_sync_status,
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}
