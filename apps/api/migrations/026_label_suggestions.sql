-- Rule suggestions (docs/MANUAL-LABELING-PLAN.md, Tahap D, 2026-11-04).
--
-- Approved corrections are grouped by their AI -> human pair. A pair that keeps coming back is
-- suggested as an addition to the category policy: an example under the human category's
-- definition and, for two different categories, a discriminator example. A super admin edits it
-- and adds it to a DRAFT of Category routing; publishing stays in the existing flow. The groups
-- themselves are computed from label_corrections; this table keeps only what was decided about them.

CREATE TABLE IF NOT EXISTS label_suggestions (
  -- sha256 of the pair key, shortened: what the API and the page address a group by.
  id text PRIMARY KEY,
  -- "SALES|>OTHERS|spam": AI category and reason, human category and reason.
  group_key text NOT NULL UNIQUE,
  ai_category text NOT NULL,
  ai_others_reason text,
  human_category text NOT NULL,
  human_others_reason text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'added', 'dismissed')),
  -- The drafted wording, kept so reopening the tab costs nothing:
  -- { "why": "...", "test": "...", "source": "model" | "template", "generated_at": iso }.
  wording jsonb,
  -- What was added: [{ "text", "language", "correction_id" }], as the admin edited it.
  chosen_texts jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_version integer,
  acted_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  acted_by_email text,
  acted_at timestamptz,
  -- Corrections in the group when it was added or dismissed; more than this later resurfaces it.
  corrections_at_action integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
