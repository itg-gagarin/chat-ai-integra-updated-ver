-- Labelled examples (docs/MANUAL-LABELING-PLAN.md, Tahap B, 2026-11-04).
--
-- A super admin approves a correction; its masked text is embedded once and stored with the
-- model that embedded it. The classifier then looks up the approved corrections closest to the
-- message it is reading and shows them as reference examples.

-- The model that produced `embedding`. The lookup compares only vectors from the configured model,
-- so changing OPENROUTER_EMBEDDING_MODEL never mixes two vector spaces; corrections embedded by the
-- old model simply stop matching until they are re-enabled (which embeds them again).
ALTER TABLE label_corrections ADD COLUMN IF NOT EXISTS embedding_model text;

-- Who approved, rejected, disabled or re-enabled it, as written: reviewed_by resolves through
-- admin_users (knownAdmin) and is lost with the account, the email is kept.
ALTER TABLE label_corrections ADD COLUMN IF NOT EXISTS reviewed_by_email text;

-- An embedding without its model, or a model without an embedding, is a half-done approval.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'label_corrections'::regclass AND conname = 'label_corrections_embedding_with_model'
  ) THEN
    ALTER TABLE label_corrections ADD CONSTRAINT label_corrections_embedding_with_model
      CHECK ((embedding IS NULL) = (embedding_model IS NULL));
  END IF;
END $$;

-- What the lookup scans: approved, still active, embedded. No vector index (HNSW/IVFFlat): the
-- column has no fixed dimension, and the approved set is expected to stay in the hundreds, where an
-- exact scan over this partial index is both fast and exact.
CREATE INDEX IF NOT EXISTS label_corrections_usable_idx
  ON label_corrections(embedding_model)
  WHERE status = 'approved' AND superseded_by IS NULL AND undone_at IS NULL AND embedding IS NOT NULL;

-- Which approved corrections the classifier was shown for this message: [{ "id": uuid, "similarity": 0..1 }].
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS labelled_examples jsonb NOT NULL DEFAULT '[]'::jsonb;
