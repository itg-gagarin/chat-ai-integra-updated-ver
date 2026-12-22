-- Stage 10 — editable business policy, versioned in the database.
--
-- Why this exists: rule/*.yaml can only be changed by someone with Git and a deploy. The five
-- documents in there are business wording — category descriptions, approved auto-reply text,
-- which PIC category a message lands in — and the people who own that wording are not engineers.
-- This table lets them edit it, review it, publish it, and roll it back, while the invariants
-- stay in code where they cannot be edited at all.
--
-- YAML keeps its job: it is the bootstrap default. When no PUBLISHED row exists here, the
-- runtime loads rule/*.yaml exactly as before. When one does, it wins.
--
-- pic.yaml is deliberately NOT part of a snapshot. PIC contacts already live in pic_contacts and
-- are edited under Settings; a second source for them would be a second place to get them wrong.

CREATE TABLE IF NOT EXISTS rule_policy_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Monotonically increasing and never reused, so "v7" means one thing forever — including
  -- across a rollback, which publishes a NEW version rather than resurrecting an old row.
  version integer NOT NULL UNIQUE,

  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),

  -- One whole validated snapshot. A published policy is never a partial overlay: all four
  -- documents move together, so the runtime can never run half of one version and half of another.
  categories jsonb NOT NULL,
  routing jsonb NOT NULL,
  response_policy jsonb NOT NULL,
  fallback jsonb NOT NULL,

  -- sha256 over the four documents in key-sorted form. Two versions with the same hash contain
  -- the same policy, which is how "publish changed nothing" is detected and reported.
  document_hash text NOT NULL,

  note text NOT NULL DEFAULT '',

  created_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  published_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  published_by_email text,
  published_at timestamptz,
  archived_at timestamptz,

  -- Set when this version was produced by rolling back to an earlier one. The rollback is a new
  -- forward version whose content is copied, so history stays append-only and auditable.
  rolled_back_from integer REFERENCES rule_policy_versions(version) ON DELETE SET NULL,

  -- A published row must record who published it and when; a draft must not claim to be published.
  CONSTRAINT rule_policy_versions_publish_metadata CHECK (
    (status = 'PUBLISHED' AND published_at IS NOT NULL)
    OR (status <> 'PUBLISHED')
  )
);

-- The invariant the whole activation path leans on: at most one PUBLISHED policy exists, so
-- "the current policy" is a lookup, never a choice. Publishing archives the incumbent inside the
-- same transaction; if two publishes race, one of them fails here instead of both winning.
CREATE UNIQUE INDEX IF NOT EXISTS rule_policy_versions_single_published
  ON rule_policy_versions (status) WHERE status = 'PUBLISHED';

-- Version history, newest first, is the dashboard's default view.
CREATE INDEX IF NOT EXISTS rule_policy_versions_history_idx
  ON rule_policy_versions (version DESC);

CREATE INDEX IF NOT EXISTS rule_policy_versions_status_idx
  ON rule_policy_versions (status, version DESC);

-- Version numbers come from a sequence rather than max(version)+1, so two editors creating a
-- draft at the same moment cannot be handed the same number.
CREATE SEQUENCE IF NOT EXISTS rule_policy_version_seq AS integer START WITH 1;

-- Position the sequence at the next free number. `is_called = false` makes nextval() return this
-- value itself, so a fresh database starts at v1 rather than skipping it, and a database that
-- already holds versions resumes after its highest one instead of colliding with it.
SELECT setval(
  'rule_policy_version_seq',
  (SELECT COALESCE(MAX(version), 0) + 1 FROM rule_policy_versions),
  false
);

-- Who changed the business policy, when, and to what. Kept separately from the versions table
-- because a single version accumulates many events (saved four times, validated twice, published
-- once) and because it must survive the version row being archived.
CREATE TABLE IF NOT EXISTS rule_policy_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_version_id uuid REFERENCES rule_policy_versions(id) ON DELETE SET NULL,
  -- Denormalised so the trail still reads correctly if the version row is ever removed.
  policy_version integer,
  action text NOT NULL CHECK (action IN (
    'CREATE_DRAFT', 'SAVE_DRAFT', 'VALIDATE_DRAFT', 'SIMULATE_DRAFT', 'DISCARD_DRAFT',
    'PUBLISH', 'ROLLBACK', 'ARCHIVE', 'YAML_RELOAD'
  )),
  actor_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  actor_email text NOT NULL DEFAULT '',
  actor_role text NOT NULL DEFAULT '',
  -- Free-form detail per action: changed document keys, validation issue count, rollback source.
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rule_policy_audit_log_recent_idx
  ON rule_policy_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS rule_policy_audit_log_version_idx
  ON rule_policy_audit_log (policy_version, created_at DESC);
