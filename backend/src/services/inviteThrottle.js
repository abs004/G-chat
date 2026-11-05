/**
 * In-memory throttles for friend direct-chat invite pushes.
 *
 * NOTE: every Map here resets when the server restarts. These are best-effort
 * abuse guards, not durable quotas. Entries are pruned lazily whenever they
 * are checked so the maps cannot grow without bound.
 */

const PAIR_PUSH_WINDOW_MS = 20 * 60 * 1000;
const DECLINE_EXPIRY_COOLDOWN_MS = 10 * 60 * 1000;
const RECIPIENT_PUSH_WINDOW_MS = 60 * 60 * 1000;
const MAX_PUSHES_PER_RECIPIENT = 3;

/**
 * "senderId_recipientId" -> { lastPushAt?: number, cooldownUntil?: number }
 * lastPushAt enforces "one invite push per pair per 20 minutes".
 * cooldownUntil enforces the 10-minute block after a decline/expiry.
 */
const pairState = new Map();

/** recipientId -> Array<{ at: number }> of invite pushes in the last hour. */
const recipientPushLog = new Map();

const idOf = (value) => (value == null ? null : value.toString());

const pairKey = (senderId, recipientId) => `${senderId}_${recipientId}`;

const prunePairEntry = (key, now = Date.now()) => {
  const entry = pairState.get(key);
  if (!entry) return null;

  if (entry.lastPushAt && now - entry.lastPushAt >= PAIR_PUSH_WINDOW_MS) {
    delete entry.lastPushAt;
  }
  if (entry.cooldownUntil && entry.cooldownUntil <= now) {
    delete entry.cooldownUntil;
  }

  if (!entry.lastPushAt && !entry.cooldownUntil) {
    pairState.delete(key);
    return null;
  }
  return entry;
};

const pruneRecipientLog = (recipientId, now = Date.now()) => {
  const recent = (recipientPushLog.get(recipientId) || []).filter(
    (entry) => now - entry.at < RECIPIENT_PUSH_WINDOW_MS
  );
  if (recent.length === 0) recipientPushLog.delete(recipientId);
  else recipientPushLog.set(recipientId, recent);
  return recent;
};

/** True when this sender pushed an invite to this recipient within 20 min. */
export const isPairPushThrottled = (senderId, recipientId) => {
  const sender = idOf(senderId);
  const recipient = idOf(recipientId);
  if (!sender || !recipient) return false;

  const entry = prunePairEntry(pairKey(sender, recipient));
  return Boolean(entry?.lastPushAt);
};

/** True while a decline/expiry cooldown is active for this sender+recipient. */
export const isInviteCooldownActive = (senderId, recipientId) => {
  const sender = idOf(senderId);
  const recipient = idOf(recipientId);
  if (!sender || !recipient) return false;

  const entry = prunePairEntry(pairKey(sender, recipient));
  return Boolean(entry?.cooldownUntil);
};

/** Records a successful invite push for the 20-minute per-pair limit. */
export const recordInvitePairPush = (senderId, recipientId) => {
  const sender = idOf(senderId);
  const recipient = idOf(recipientId);
  if (!sender || !recipient) return;

  const key = pairKey(sender, recipient);
  const entry = prunePairEntry(key) || {};
  entry.lastPushAt = Date.now();
  pairState.set(key, entry);
};

/**
 * Starts the 10-minute block after a decline or an unanswered expiry.
 * Clears the pair-push timestamp so the cooldown, not the 20-minute push
 * window, is the limit that remains once the 10 minutes pass.
 */
export const startInviteCooldown = (senderId, recipientId) => {
  const sender = idOf(senderId);
  const recipient = idOf(recipientId);
  if (!sender || !recipient) return;

  const key = pairKey(sender, recipient);
  const entry = prunePairEntry(key) || {};
  entry.cooldownUntil = Date.now() + DECLINE_EXPIRY_COOLDOWN_MS;
  delete entry.lastPushAt;
  pairState.set(key, entry);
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

/**
 * Clears pair throttles/cooldowns in both directions when a friendship is
 * deleted, so the removed relationship cannot block anything later.
 */
export const clearInviteThrottlesBetween = (userOne, userTwo) => {
  const first = idOf(userOne);
  const second = idOf(userTwo);
  if (!first || !second) return;

  pairState.delete(pairKey(first, second));
  pairState.delete(pairKey(second, first));
};

/** Clears every pair entry involving a user (used when that user is banned). */
export const clearInviteThrottlesForUser = (userId) => {
  const id = idOf(userId);
  if (!id) return;

  for (const key of [...pairState.keys()]) {
    const [sender, recipient] = key.split("_");
    if (sender === id || recipient === id) pairState.delete(key);
  }
};

export default {
  isPairPushThrottled,
  isInviteCooldownActive,
  recordInvitePairPush,
  startInviteCooldown,
  reserveInvitePush,
  releaseInvitePush,
  clearInviteThrottlesBetween,
  clearInviteThrottlesForUser,
};
