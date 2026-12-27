import type { OrderStage, PaymentStatus } from "../../contracts/domain";
import { AppError } from "../../lib/errors";

export interface StageTransitionContext {
  currentStage: OrderStage;
  targetStage: OrderStage;
  paymentStatus: PaymentStatus;
  itemCount: number;
  proofCount: number;
  readyForProduction: boolean;
  productionFileCount: number;
  isArchived: boolean;
}

export interface StageTransitionValidation {
  allowed: true;
  previousStage: OrderStage;
  nextStage: OrderStage;
}

const CANONICAL_ALLOWED_NEXT: Record<OrderStage, ReadonlyArray<OrderStage>> = {
  quote: ["order"],
  order: ["artwork"],
  artwork: ["proof"],
  proof: ["production"],
  production: ["completed"],
  completed: [],
};

/**
 * Pure, deterministic pipeline state machine (`PRD.MD` §11, `AGENT.MD` §2.7).
 * Enforces canonical stage progression (`quote -> order -> artwork -> proof -> production -> completed`)
 * and strict stage preconditions, throwing `409 Conflict` when any guard fails.
 */
export function evaluatePipelineStageTransition(
  ctx: StageTransitionContext
): StageTransitionValidation {
  if (ctx.isArchived) {
    throw new AppError(
      409,
      "ORDER_ARCHIVED",
      "Archived orders cannot change pipeline stage until unarchived"
    );
  }

  if (ctx.currentStage === ctx.targetStage) {
    throw new AppError(
      409,
      "INVALID_STAGE_TRANSITION",
      `Order is already in stage '${ctx.currentStage}'`
    );
  }

  const allowedTargets = CANONICAL_ALLOWED_NEXT[ctx.currentStage];
  if (!allowedTargets.includes(ctx.targetStage)) {
    throw new AppError(
      409,
      "INVALID_STAGE_TRANSITION",
      `Cannot transition order from '${ctx.currentStage}' directly to '${ctx.targetStage}'`,
      {
        currentStage: ctx.currentStage,
        targetStage: ctx.targetStage,
        allowedNextStages: allowedTargets,
      }
    );
  }

  if (ctx.paymentStatus !== "paid") {
    throw new AppError(
      409,
      "PAYMENT_REQUIRED",
      `Verified payment capture is required before advancing from '${ctx.currentStage}' to '${ctx.targetStage}' (payment_status='${ctx.paymentStatus}')`
    );
  }

  if (ctx.targetStage === "artwork" && ctx.itemCount <= 0) {
    throw new AppError(
      409,
      "ORDER_ITEMS_REQUIRED",
      "At least one configured line item is required before entering artwork stage"
    );
  }

  if (ctx.targetStage === "proof" && ctx.proofCount <= 0) {
    throw new AppError(
      409,
      "PROOF_REQUIRED",
      "An initial v1 proof version must exist before entering proof stage"
    );
  }

  if (
    (ctx.targetStage === "production" || ctx.targetStage === "completed") &&
    !ctx.readyForProduction
  ) {
    throw new AppError(
      409,
      "PROOF_NOT_APPROVED",
      "Production stages remain locked until every item's latest active proof is explicitly approved"
    );
  }

  if (ctx.targetStage === "completed" && ctx.productionFileCount <= 0) {
    throw new AppError(
      409,
      "PRINT_FILES_REQUIRED",
      "Print-ready production files must be generated before marking an order completed"
    );
  }

  return {
    allowed: true,
    previousStage: ctx.currentStage,
    nextStage: ctx.targetStage,
  };
}
