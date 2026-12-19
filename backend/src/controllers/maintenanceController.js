import User from "../models/User.js";
import {
  getMaintenanceSettings,
  getMaintenanceStatus,
  setMaintenanceSettings,
  toPublicMaintenanceStatus,
} from "../services/maintenanceService.js";
import { getIo } from "../sockets/socketRegistry.js";
import { applyMaintenanceChange } from "../sockets/maintenanceRuntime.js";

const MAX_MESSAGE_LENGTH = 300;

/** Removes control characters and HTML-ish tags, then normalises whitespace. */
const sanitizeMessage = (raw) =>
  String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * GET /api/maintenance-status
 * Public and unauthenticated. Returns only the three public fields so the
 * frontend can decide whether to show the maintenance page. Never cached.
 */
export const handleGetMaintenanceStatus = async (_req, res, next) => {
  try {
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      Pragma: "no-cache",
      Expires: "0",
      "Surrogate-Control": "no-store",
    });

    const status = await getMaintenanceStatus();
    return res.json({
      enabled: status.enabled === true,
      message: status.message || "",
      eta: status.eta || null,
    });
  } catch (err) {
    next(err);
  }
};

/** GET /admin/maintenance — current setting plus audit fields. */
export const handleGetMaintenanceSettings = async (_req, res, next) => {
  try {
    return res.json(await getMaintenanceSettings());
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /admin/maintenance — turn maintenance on/off and edit the public
 * message/ETA. Admin authentication and the admin check are applied by the
 * admin router before this handler runs.
 */
export const handleUpdateMaintenanceSettings = async (req, res, next) => {
  try {
    const { enabled, message, eta } = req.body ?? {};

    if (enabled !== undefined && typeof enabled !== "boolean") {
      return res.status(400).json({ message: "enabled must be a boolean" });
    }
    if (message !== undefined && typeof message !== "string") {
      return res.status(400).json({ message: "message must be a string" });
    }
    if (
      eta !== undefined &&
      eta !== null &&
      typeof eta !== "string"
    ) {
      return res
        .status(400)
        .json({ message: "eta must be an ISO date string or null" });
    }
    if (enabled === undefined && message === undefined && eta === undefined) {
      return res.status(400).json({
        message: "enabled, message or eta must be provided",
      });
    }
    if (message !== undefined && message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({
        message: `message must be ${MAX_MESSAGE_LENGTH} characters or fewer`,
      });
    }

    let etaDate;
    if (eta !== undefined) {
      if (eta === null || eta === "") {
        etaDate = null;
      } else {
        const parsed = new Date(eta);
        if (Number.isNaN(parsed.getTime())) {
          return res.status(400).json({ message: "eta must be a valid date" });
        }
        etaDate = parsed;
      }
    }

    const admin = await User.findById(req.user?.userId)
      .select("nickname")
      .lean();

    const settings = await setMaintenanceSettings({
      enabled,
      message: message !== undefined ? sanitizeMessage(message) : undefined,
      eta: etaDate,
      updatedBy: req.user?.userId || null,
      updatedByName: admin?.nickname || null,
    });

    // Best effort: the setting is already durable, so a missing socket server
    // must not turn a successful toggle into a 500. Broadcast the public shape
    // so a past ETA is omitted from the live event too.
    try {
      applyMaintenanceChange(getIo(), toPublicMaintenanceStatus(settings));
    } catch (err) {
      console.error(
        "[Maintenance] Live update failed:",
        err?.message || err
      );
    }

    return res.json(settings);
  } catch (err) {
    next(err);
  }
};
