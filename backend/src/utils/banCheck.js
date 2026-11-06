import User from "../models/User.js";

/**
 * Checks whether a userId is currently banned.
 * Mirrors the exact ban logic already in authService.login so
 * expired temporary bans are automatically lifted here too.
 *
 * @param {string} userId
 * @returns {{ banned: boolean, message?: string }}
 */
export const checkBanStatus = async (userId) => {
  const user = await User.findById(userId).select("isBanned banExpiresAt banReason").lean();

  if (!user || !user.isBanned) return { banned: false };

  const reason = user.banReason || "Violation of community guidelines";

  // Permanent ban
  if (user.banExpiresAt === null) {
    return {
      banned: true,
      message: `Your account has been permanently suspended. Reason: ${reason}`,
    };
  }

  // Temporary ban still active
  if (user.banExpiresAt > new Date()) {
    const dateStr = user.banExpiresAt.toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
    });
    const timeStr = user.banExpiresAt.toLocaleTimeString("en-GB", {
      hour: "2-digit", minute: "2-digit",
    });
    return {
      banned: true,
      message: `Your account is temporarily suspended until ${dateStr}, ${timeStr}. Reason: ${reason}`,
    };
  }

  // Temporary ban has expired — lift it quietly
  await User.findByIdAndUpdate(userId, { isBanned: false, banExpiresAt: null, banReason: null });
  return { banned: false };
};

/**
 * Login-path ban check shared by password login and Google login.
 *
 * This intentionally preserves the exact messages and auto-lift behaviour of
 * the original authService.login implementation so the two login methods are
 * indistinguishable to a banned user.
 *
 * @param {object} user - a hydrated User document
 */
export const assertLoginNotBanned = async (user) => {
  if (!user.isBanned) return;

  const reason = user.banReason || "Violation of community guidelines";

  if (user.banExpiresAt === null) {
    const err = new Error(`Your account has been permanently suspended. Reason: ${reason}`);
    err.statusCode = 403;
    throw err;
  }

  if (user.banExpiresAt > new Date()) {
    const dateStr = user.banExpiresAt.toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
    });
    const timeStr = user.banExpiresAt.toLocaleTimeString("en-GB", {
      hour: "2-digit", minute: "2-digit",
    });
    const err = new Error(
      `Your account is temporarily suspended until ${dateStr}, ${timeStr}. Reason: ${reason}. Please try again after that.`
    );
    err.statusCode = 403;
    throw err;
  }

  // Ban has expired — lift it automatically, exactly as password login did.
  await User.findByIdAndUpdate(user._id, {
    isBanned: false,
    banExpiresAt: null,
    banReason: null,
  });
};
