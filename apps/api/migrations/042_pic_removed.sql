-- One person can be on several teams, and a team can be taken off them again (2026-12-24). A row whose
-- PIC once received a message cannot be deleted, because that conversation names it, so it is marked
-- removed instead: gone from Settings and from routing, still a name in the history.
ALTER TABLE pic_contacts ADD COLUMN IF NOT EXISTS removed_at timestamptz;

-- The same person may be put back on a team they were taken off.
DROP INDEX IF EXISTS pic_contacts_routing_key_wa_number_unique;
CREATE UNIQUE INDEX IF NOT EXISTS pic_contacts_team_number_unique ON pic_contacts(routing_key, wa_number) WHERE removed_at IS NULL;
