-- Evaluation set (docs/MANUAL-LABELING-PLAN.md, Tahap C, 2026-11-04).
--
-- A super admin runs the classifier over every approved, active correction and sees how often it
-- now agrees with the person who corrected it. Each correction is classified with its own id left
-- out of the labelled examples (leave-one-out), from the masked text only, and nothing is written
-- to a conversation, a categorization or a queue. Runs are kept, so one can be compared with the
-- one before.

CREATE TABLE IF NOT EXISTS label_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'cancelled', 'interrupted', 'failed')),
  -- The policy classified against: the live one, or a draft version of Category routing.
  policy_kind text NOT NULL CHECK (policy_kind IN ('live', 'draft')),
  -- The rule_policy_versions.version of that policy; null for a live policy still running on the YAML files.
  policy_version integer,
  -- Each correction is classified a second time with labelled examples switched off.
  compare_without_examples boolean NOT NULL DEFAULT false,
  -- Approved, active corrections when the run started, before the cap.
  corrections_available integer NOT NULL DEFAULT 0,
  -- Corrections in this run (at most the cap, the newest first) and the items to classify (x modes).
  total integer NOT NULL DEFAULT 0,
  items_total integer NOT NULL DEFAULT 0,
  items_done integer NOT NULL DEFAULT 0,
  cancel_requested boolean NOT NULL DEFAULT false,
  started_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  started_by_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  -- Accuracy, per-category figures and confusion pairs, per mode (label-evaluation.metrics.ts).
  summary jsonb,
  error text
);

-- One run at a time: a second one cannot be queued while one is queued or running.
CREATE UNIQUE INDEX IF NOT EXISTS label_evaluations_one_active_idx
  ON label_evaluations ((true)) WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS label_evaluations_created_idx ON label_evaluations(created_at DESC);

CREATE TABLE IF NOT EXISTS label_evaluation_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_id uuid NOT NULL REFERENCES label_evaluations(id) ON DELETE CASCADE,
  -- The correction may later be disabled, superseded or removed with its conversation; the result
  -- keeps its own copy of what was classified and what was expected.
  correction_id uuid REFERENCES label_corrections(id) ON DELETE SET NULL,
  mode text NOT NULL CHECK (mode IN ('with_examples', 'without_examples')),
  -- ok: classified. error: the classifier failed twice. not_evaluable: nothing to classify (no text).
  status text NOT NULL CHECK (status IN ('ok', 'error', 'not_evaluable')),
  message_text text NOT NULL DEFAULT '',
  language text,
  expected_category text NOT NULL,
  expected_others_reason text,
  predicted_category text,
  predicted_others_reason text,
  predicted_confidence text,
  correct boolean,
  -- The approved corrections shown as examples: [{ "id": uuid, "similarity": 0..1 }].
  examples jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evaluation_id, correction_id, mode)
);

CREATE INDEX IF NOT EXISTS label_evaluation_results_run_idx ON label_evaluation_results(evaluation_id, mode);
