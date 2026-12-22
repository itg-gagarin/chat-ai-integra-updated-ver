-- The monthly review (Phase 2, items 5 and 9, 2026-12-22).
--
-- One row per finished calendar month (Asia/Jakarta), made by the maintenance queue: what landed in
-- OTHERS, what kept coming back in it, and how the classifier does on the approved corrections. A
-- person reads it and decides; nothing here changes a rule.
--
-- It holds counts and conversation ids, never a customer's words: those are read from the
-- conversation when the page is opened, so clearing a chat clears it here too.

CREATE TABLE IF NOT EXISTS monthly_reviews (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)::date),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- { conversations, previous_conversations, others, previous_others, reasons: [{ reason, total, previous }] }
  recap jsonb NOT NULL,
  -- [{ title, why, proposal, category, conversation_ids }], or null while no grouping has succeeded.
  themes jsonb,
  themes_error text,
  corrections_approved integer NOT NULL DEFAULT 0,
  evaluation_id uuid REFERENCES label_evaluations(id) ON DELETE SET NULL,
  -- Why no evaluation was started: disabled, no_corrections, unchanged, busy or failed.
  evaluation_skipped text,
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_by_email text
);
