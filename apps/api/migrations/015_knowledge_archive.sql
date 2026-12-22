-- Taking a knowledge document out of use, reversibly, and accounting for who did it.
--
-- `status` has carried a default of 'ACTIVE' since 001 and was never once written to, because
-- there was no way to stop using a document short of leaving it in place. These two columns are
-- what turn that unused flag into something auditable: an archived document has to say when it
-- was archived and by whom, since archiving purges its embeddings and the assistant's answers
-- change the moment it happens.
--
-- Both are nullable. ACTIVE is the state with no archival story to tell, and a restore clears
-- them again rather than leaving a stale date behind.

ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS archived_by text;

-- The dashboard separates documents that are in use from documents that are not, and the
-- ingestion path checks this column before it writes vectors, so it is read on every reindex.
CREATE INDEX IF NOT EXISTS knowledge_documents_status_idx ON knowledge_documents(status);
