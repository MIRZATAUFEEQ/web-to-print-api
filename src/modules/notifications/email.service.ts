import type { OrderStage } from "../../contracts/domain";
import { env, isResendConfigured } from "../../config/env";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";

export type NotificationTemplateKey =
  | "order_confirmed"
  | "proof_ready"
  | "change_requested"
  | "proof_approved"
  | "status_changed"
  | "order_completed";

export interface EmailMessageInput {
  orderId: string;
  orderNumber: string;
  recipientEmail: string;
  templateKey: NotificationTemplateKey;
  subject: string;
  textBody: string;
  htmlBody: string;
  idempotencyKey?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface EmailSendResult {
  loggedId: string | null;
  status: "sent" | "logged" | "failed";
  providerMessageId: string | null;
  skippedDuplicate?: boolean | undefined;
}

export interface EmailTransport {
  send(params: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ status: "sent" | "logged"; providerMessageId: string | null }>;
}

/**
 * Abstracted EmailService handling all 6 canonical customer/order lifecycle triggers,
 * writing audit rows to `notification_logs`, and enforcing idempotent retries.
 */
export interface EmailService {
  sendOrderConfirmed(params: {
    orderId: string;
    orderNumber: string;
    invoiceNumber: string;
    recipientEmail: string;
    totalGross: number;
    currency: string;
    idempotencyKey?: string | undefined;
  }): Promise<EmailSendResult>;

  sendProofReady(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
    proofId: string;
    idempotencyKey?: string | undefined;
  }): Promise<EmailSendResult>;

  sendChangeRequested(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
    comment: string;
  }): Promise<EmailSendResult>;

  sendProofApproved(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
  }): Promise<EmailSendResult>;

  sendStatusChanged(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    previousStage: OrderStage;
    nextStage: OrderStage;
  }): Promise<EmailSendResult>;

  sendOrderCompleted(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
  }): Promise<EmailSendResult>;
}

/**
 * Local/test email adapter logging deliveries safely via structured Pino logger
 * without failing when an external SMTP/Resend credential is not set.
 */
export class ConsoleEmailTransport implements EmailTransport {
  send(params: {
    from: string;
    to: string;
    subject: string;
  }): Promise<{ status: "logged"; providerMessageId: string | null }> {
    logger.info(
      {
        email_subject: params.subject,
        email_from: params.from,
      },
      "ConsoleAndDbEmailAdapter logged transactional notification"
    );
    return Promise.resolve({ status: "logged", providerMessageId: null });
  }
}

/**
 * Production Resend HTTP API adapter (`https://api.resend.com/emails`).
 */
export class ResendEmailTransport implements EmailTransport {
  constructor(private readonly apiKey: string) {}

  async send(params: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ status: "sent"; providerMessageId: string | null }> {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: params.from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Resend API responded with HTTP ${response.status}: ${errorText.slice(0, 240)}`
      );
    }

    const body = (await response.json()) as { id?: unknown };
    return {
      status: "sent",
      providerMessageId: typeof body.id === "string" ? body.id : null,
    };
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMoneyForEmail(amount: number, currency: string): string {
  return `${currency.toUpperCase()} ${amount.toFixed(2)}`;
}

async function deliverAndLog(
  transport: EmailTransport,
  fromEmail: string,
  input: EmailMessageInput
): Promise<EmailSendResult> {
  const supabase = getSupabaseAdminClient();

  if (input.idempotencyKey) {
    const { data: existing } = await supabase
      .from("notification_logs")
      .select("id, status, provider_message_id")
      .eq("order_id", input.orderId)
      .eq("template_key", input.templateKey)
      .contains("payload", { idempotency_key: input.idempotencyKey })
      .in("status", ["sent", "logged"])
      .maybeSingle<{
        id: string;
        status: "sent" | "logged";
        provider_message_id: string | null;
      }>();

    if (existing) {
      return {
        loggedId: existing.id,
        status: existing.status,
        providerMessageId: existing.provider_message_id,
        skippedDuplicate: true,
      };
    }
  }

  let status: "sent" | "logged" | "failed";
  let providerMessageId: string | null = null;
  let errorDetail: string | undefined;

  try {
    const sent = await transport.send({
      from: fromEmail,
      to: input.recipientEmail,
      subject: input.subject,
      text: input.textBody,
      html: input.htmlBody,
    });
    status = sent.status;
    providerMessageId = sent.providerMessageId;
  } catch (err: unknown) {
    status = "failed";
    errorDetail = err instanceof Error ? err.message : "Email transport error";
    logger.error(
      {
        orderId: input.orderId,
        templateKey: input.templateKey,
        error: errorDetail,
      },
      "Email notification delivery failed cleanly without blocking order workflow"
    );
  }

  const logPayload: Record<string, unknown> = {
    order_number: input.orderNumber,
    ...(input.idempotencyKey ? { idempotency_key: input.idempotencyKey } : {}),
    ...(input.metadata ?? {}),
    ...(errorDetail ? { error: errorDetail } : {}),
  };

  const { data: inserted, error: insertError } = await supabase
    .from("notification_logs")
    .insert({
      order_id: input.orderId,
      recipient_email: input.recipientEmail,
      template_key: input.templateKey,
      subject: input.subject,
      status,
      provider_message_id: providerMessageId,
      payload: logPayload,
    })
    .select("id")
    .maybeSingle<{ id: string }>();

  if (insertError) {
    logger.warn(
      { orderId: input.orderId, templateKey: input.templateKey, err: insertError.message },
      "Failed persisting notification_logs row"
    );
  }

  return {
    loggedId: inserted?.id ?? null,
    status,
    providerMessageId,
  };
}

class ConfiguredEmailService implements EmailService {
  constructor(
    private readonly transport: EmailTransport,
    private readonly fromEmail: string,
    private readonly frontendBaseUrl: string
  ) {}

  async sendOrderConfirmed(params: {
    orderId: string;
    orderNumber: string;
    invoiceNumber: string;
    recipientEmail: string;
    totalGross: number;
    currency: string;
    idempotencyKey?: string | undefined;
  }): Promise<EmailSendResult> {
    const orderUrl = `${this.frontendBaseUrl.replace(/\/+$/, "")}/orders/${encodeURIComponent(params.orderId)}/invoice`;
    const totalLabel = formatMoneyForEmail(params.totalGross, params.currency);
    const subject = `Order Confirmed: ${params.orderNumber} (${params.invoiceNumber})`;
    const textBody = [
      `Thank you for your order with Digital Heroes Print House.`,
      `Order Number: ${params.orderNumber}`,
      `Invoice Number: ${params.invoiceNumber}`,
      `Total Paid (VAT-inclusive): ${totalLabel}`,
      `View VAT receipt: ${orderUrl}`,
    ].join("\n");
    const htmlBody = `<p>Thank you for your order with <strong>Digital Heroes Print House</strong>.</p>
<p>Order: <strong>${escapeHtml(params.orderNumber)}</strong> (${escapeHtml(params.invoiceNumber)})<br/>
Total Paid (VAT-inclusive): <strong>${escapeHtml(totalLabel)}</strong></p>
<p><a href="${escapeHtml(orderUrl)}">View your VAT receipt</a></p>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "order_confirmed",
      subject,
      textBody,
      htmlBody,
      idempotencyKey: params.idempotencyKey,
      metadata: {
        invoice_number: params.invoiceNumber,
        total_gross: params.totalGross,
        currency: params.currency,
      },
    });
  }

  async sendProofReady(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
    proofId: string;
    idempotencyKey?: string | undefined;
  }): Promise<EmailSendResult> {
    const proofUrl = `${this.frontendBaseUrl.replace(/\/+$/, "")}/orders/${encodeURIComponent(params.orderId)}/proofs`;
    const subject = `Proof v${params.versionNumber} Ready for Review — ${params.orderNumber}`;
    const textBody = [
      `Proof v${params.versionNumber} for order ${params.orderNumber} is ready for review.`,
      `Review, request revisions, or approve for print at: ${proofUrl}`,
    ].join("\n");
    const htmlBody = `<p>Proof <strong>v${params.versionNumber}</strong> for order <strong>${escapeHtml(params.orderNumber)}</strong> is ready to review.</p>
<p><a href="${escapeHtml(proofUrl)}">Review &amp; approve proof</a></p>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "proof_ready",
      subject,
      textBody,
      htmlBody,
      idempotencyKey: params.idempotencyKey,
      metadata: {
        proof_id: params.proofId,
        version_number: params.versionNumber,
      },
    });
  }

  async sendChangeRequested(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
    comment: string;
  }): Promise<EmailSendResult> {
    const subject = `Proof Changes Requested (v${params.versionNumber}) — ${params.orderNumber}`;
    const textBody = `Change request logged on v${params.versionNumber} for ${params.orderNumber}: ${params.comment}`;
    const htmlBody = `<p>Change request logged on proof <strong>v${params.versionNumber}</strong> for order <strong>${escapeHtml(params.orderNumber)}</strong>.</p>
<blockquote>${escapeHtml(params.comment)}</blockquote>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "change_requested",
      subject,
      textBody,
      htmlBody,
      metadata: { version_number: params.versionNumber },
    });
  }

  async sendProofApproved(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    versionNumber: number;
  }): Promise<EmailSendResult> {
    const subject = `Proof v${params.versionNumber} Approved — ${params.orderNumber}`;
    const textBody = `Proof v${params.versionNumber} for order ${params.orderNumber} has been approved for print production.`;
    const htmlBody = `<p>Proof <strong>v${params.versionNumber}</strong> for order <strong>${escapeHtml(params.orderNumber)}</strong> has been approved and queued for production.</p>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "proof_approved",
      subject,
      textBody,
      htmlBody,
      metadata: { version_number: params.versionNumber },
    });
  }

  async sendStatusChanged(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
    previousStage: OrderStage;
    nextStage: OrderStage;
  }): Promise<EmailSendResult> {
    const dashboardUrl = `${this.frontendBaseUrl.replace(/\/+$/, "")}/dashboard`;
    const subject = `Order Status Updated (${params.nextStage.toUpperCase()}) — ${params.orderNumber}`;
    const textBody = `Order ${params.orderNumber} moved from ${params.previousStage} to ${params.nextStage}. Track status: ${dashboardUrl}`;
    const htmlBody = `<p>Order <strong>${escapeHtml(params.orderNumber)}</strong> moved from <strong>${escapeHtml(params.previousStage)}</strong> to <strong>${escapeHtml(params.nextStage)}</strong>.</p>
<p><a href="${escapeHtml(dashboardUrl)}">View order history</a></p>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "status_changed",
      subject,
      textBody,
      htmlBody,
      metadata: {
        previous_stage: params.previousStage,
        next_stage: params.nextStage,
      },
    });
  }

  async sendOrderCompleted(params: {
    orderId: string;
    orderNumber: string;
    recipientEmail: string;
  }): Promise<EmailSendResult> {
    const dashboardUrl = `${this.frontendBaseUrl.replace(/\/+$/, "")}/dashboard`;
    const subject = `Order Completed — ${params.orderNumber}`;
    const textBody = `Your print job ${params.orderNumber} is completed. View details or reorder in 1 click at ${dashboardUrl}`;
    const htmlBody = `<p>Your print job <strong>${escapeHtml(params.orderNumber)}</strong> is completed.</p>
<p><a href="${escapeHtml(dashboardUrl)}">Open Customer Dashboard</a></p>`;

    return deliverAndLog(this.transport, this.fromEmail, {
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      recipientEmail: params.recipientEmail,
      templateKey: "order_completed",
      subject,
      textBody,
      htmlBody,
    });
  }
}

/**
 * Instantiates the configured `EmailService` using Resend in production or
 * `ConsoleAndDbEmailTransport` locally/in tests when `RESEND_API_KEY` is placeholder/missing.
 */
export function createEmailService(customTransport?: EmailTransport): EmailService {
  const transport =
    customTransport ??
    (isResendConfigured() && env.RESEND_API_KEY
      ? new ResendEmailTransport(env.RESEND_API_KEY)
      : new ConsoleEmailTransport());

  return new ConfiguredEmailService(
    transport,
    env.EMAIL_FROM,
    env.FRONTEND_BASE_URL
  );
}

export const defaultEmailService: EmailService = createEmailService();
