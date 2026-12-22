-- Indexes for the two queries the intake sweeper runs every few minutes.
--
-- While a SALES intake is collecting, the enquiry has deliberately not been forwarded to anyone,
-- so the sweep is the only thing that releases it when the buyer stops replying. It runs on a
-- schedule against a table that grows with every conversation ever held, and both of its queries
-- ask the same shape of question: "which conversations in this state have been quiet longest?"
--
-- Partial rather than plain: INTAKE and HANDED_OVER are a small and short-lived slice of the
-- table, so the indexes stay small no matter how much history accumulates behind them.

CREATE INDEX IF NOT EXISTS conversations_intake_idle_idx
  ON conversations(last_message_at ASC) WHERE status = 'INTAKE';

CREATE INDEX IF NOT EXISTS conversations_handed_over_idle_idx
  ON conversations(last_message_at ASC) WHERE status = 'HANDED_OVER';
