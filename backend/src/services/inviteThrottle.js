/**
 * In-memory throttle for friend direct-chat invite pushes.
 *
 * The only limit here is the shared cap of 3 invite pushes per recipient per
 * hour. NOTE: this Map resets whenever the server restarts, so it is a
 * best-effort abuse guard rather than a durable quota. Entries are pruned
 * lazily whenever they are checked so the Map cannot grow without bound.
 */

const RECIPIENT_PUSH_WINDOW_MS = 60 * 60 * 1000;
const MAX_PUSHES_PER_RECIPIENT = 3;

/** recipientId -> Array<{ at: number }> of invite pushes in the last hour. */
const recipientPushLog = new Map();

const idOf = (value) => (value == null ? null : value.toString());

const pruneRecipientLog = (recipientId, now = Date.now()) => {
  const recent = (recipientPushLog.get(recipientId) || []).filter(
    (entry) => now - entry.at < RECIPIENT_PUSH_WINDOW_MS
  );
  if (recent.length === 0) recipientPushLog.delete(recipientId);
  else recipientPushLog.set(recipientId, recent);
  return recent;
};

/**
 * Reserves one of the 3 hourly pushes for a recipient.
 * Returns a token that must be released if the push could not be sent.
 */
export const reserveInvitePush = (recipientId) => {
  const recipient = idOf(recipientId);
  if (!recipient) return null;

  const recent = pruneRecipientLog(recipient);
  if (recent.length >= MAX_PUSHES_PER_RECIPIENT) return null;

  const token = { at: Date.now() };
  recent.push(token);
  recipientPushLog.set(recipient, recent);
  return token;
};

/** Returns a reserved hourly-push slot when sending failed. */
export const releaseInvitePush = (recipientId, token) => {
  const recipient = idOf(recipientId);
  if (!recipient || !token) return;

  const recent = (recipientPushLog.get(recipient) || []).filter(
    (entry) => entry !== token
  );
  if (recent.length === 0) recipientPushLog.delete(recipient);
  else recipientPushLog.set(recipient, recent);
};

export default {
  reserveInvitePush,
  releaseInvitePush,
};
