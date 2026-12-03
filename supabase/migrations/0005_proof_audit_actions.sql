-- 0005_proof_audit_actions.sql
-- Expand immutable proof_approval_logs action CHECK constraint to capture
-- proof generation and post-approval edit invalidation audit records alongside
-- customer/admin approval and change-request events, plus supporting lookup indexes.

ALTER TABLE public.proof_approval_logs
  DROP CONSTRAINT IF EXISTS proof_approval_logs_action_check;

ALTER TABLE public.proof_approval_logs
  ADD CONSTRAINT proof_approval_logs_action_check
  CHECK (action IN ('approved', 'changes_requested', 'generated', 'invalidated'));

CREATE INDEX IF NOT EXISTS idx_proof_approval_logs_proof_version_id
  ON public.proof_approval_logs (proof_version_id);

CREATE INDEX IF NOT EXISTS idx_order_items_saved_design_id
  ON public.order_items (saved_design_id);
