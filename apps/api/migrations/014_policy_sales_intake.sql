-- The Sales intake joins the versioned policy.
--
-- Until now rule/sales-intake.yaml was read straight from disk: the questions a buyer is actually
-- asked could not be edited from the dashboard, could not be simulated against a draft, and could
-- not be rolled back. They are the most customer-visible text the assistant sends, so they belong
-- under the same versioning as the rest of the policy.
--
-- Nullable, like product_routing before it: every version published before this column existed
-- carries null and runs on the committed YAML instead. That is what keeps a rollback to an older
-- version working rather than turning a migration into an outage.

ALTER TABLE rule_policy_versions
  ADD COLUMN IF NOT EXISTS sales_intake jsonb;
