/**
 * An actor id, or NULL when that admin row no longer exists.
 *
 * Every table that records who did something keeps two columns: the id, a foreign key into
 * `admin_users`, and the email, a plain copy. So when an account is deleted the right outcome is
 * the one each of those columns already declares with `ON DELETE SET NULL` — drop the link, keep
 * the email. The author is not lost either way.
 *
 * Writing the raw id instead makes a still-valid token from a deleted account fail the entire
 * action with a foreign-key violation. That is how saving testing mode came to answer 500, and the
 * same shape sits under creating a draft, publishing a version, and writing an audit row — where
 * failing the action would be considerably worse than losing a link to a row that is gone.
 *
 * Resolved inside the statement rather than checked beforehand, so there is no window between the
 * check and the write in which the account could disappear. Compared as text rather than cast to
 * uuid, so a malformed id matches nothing instead of raising — the point here is to stop an
 * unknown actor from failing a legitimate action, and a cast would reintroduce exactly that.
 */
export const knownAdmin = (placeholder: string) => `(SELECT id FROM admin_users WHERE id::text = ${placeholder})`;
