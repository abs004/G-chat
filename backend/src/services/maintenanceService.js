import env from "../config/env.js";
import AppSettings from "../models/AppSettings.js";

/**
 * Maintenance mode service.
 *
 * The database is the source of truth so a restart preserves the state.
 * `getMaintenanceStatus` is called on every HTTP request and socket event, so
 * it keeps a very short in-memory cache (a few seconds). A toggle invalidates
 * the cache immediately, which makes enforcement instant without hitting Mongo
 * on every packet.
 *
 * If the settings read fails, the public status fails OPEN (maintenance off)
 * and logs the error: a database hiccup must not lock every user out. The
 * emergency env override is still honoured in that case.
 */

const CACHE_TTL_MS = 3000;
let cache = { value: null, at: 0 };

const etaToIso = (eta) => {
  if (!eta) return null;
  const date = new Date(eta);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const toPublicStatus = (doc) => ({
  enabled: env.MAINTENANCE_FORCE_ON || doc?.maintenanceEnabled === true,
  message: doc?.maintenanceMessage || "",
  eta: etaToIso(doc?.maintenanceEta),
});

const toAdminSettings = (doc) => ({
  ...toPublicStatus(doc),
  updatedAt: doc?.updatedAt || null,
  updatedBy: doc?.updatedBy ? doc.updatedBy.toString() : null,
  updatedByName: doc?.updatedByName || null,
  // Lets the dashboard explain why the toggle cannot be turned off.
  forceOn: env.MAINTENANCE_FORCE_ON === true,
});

/** Drops the cached status so the next read reflects a toggle immediately. */
export const invalidateMaintenanceCache = () => {
  cache = { value: null, at: 0 };
};

/**
 * Public/enforcement read. Never throws: a failed read fails open and logs.
 * @returns {Promise<{enabled: boolean, message: string, eta: string|null}>}
 */
export const getMaintenanceStatus = async () => {
  const now = Date.now();
  if (cache.value && now - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  try {
    const doc = await AppSettings.findOne({ key: "global" }).lean();
    const value = toPublicStatus(doc);
    cache = { value, at: now };
    return value;
  } catch (err) {
    console.error(
      "[Maintenance] Failed to read settings; failing open:",
      err?.message || err
    );
    return {
      enabled: env.MAINTENANCE_FORCE_ON === true,
      message: "",
      eta: null,
    };
  }
};

/**
 * Admin read. Throws on a database failure so the dashboard can show an error
 * instead of silently reporting maintenance as off.
 */
export const getMaintenanceSettings = async () => {
  const doc = await AppSettings.findOne({ key: "global" }).lean();
  return toAdminSettings(doc);
};

/**
 * Persists a maintenance change, invalidates the cache and returns the
 * effective settings. Only fields explicitly supplied are updated.
 */
export const setMaintenanceSettings = async ({
  enabled,
  message,
  eta,
  updatedBy = null,
  updatedByName = null,
} = {}) => {
  const update = {};
  if (typeof enabled === "boolean") update.maintenanceEnabled = enabled;
  if (typeof message === "string") update.maintenanceMessage = message;
  if (eta !== undefined) update.maintenanceEta = eta;

  if (Object.keys(update).length > 0) {
    update.updatedBy = updatedBy;
    update.updatedByName = updatedByName || null;
  }

  const doc = await AppSettings.findOneAndUpdate(
    { key: "global" },
    { $set: update, $setOnInsert: { key: "global" } },
    { returnDocument: "after", upsert: true }
  ).lean();

  invalidateMaintenanceCache();
  return toAdminSettings(doc);
};

export default {
  getMaintenanceStatus,
  getMaintenanceSettings,
  setMaintenanceSettings,
  invalidateMaintenanceCache,
};
