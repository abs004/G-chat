import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { useMaintenance } from "../../context/maintenanceContext.js";

/**
 * Persistent reminder for admins while maintenance mode is on. Admins keep
 * full access to the app, so this banner keeps the state visible and links
 * straight to the dashboard control.
 */
export default function MaintenanceBanner() {
  const { isAdmin } = useAuth();
  const { enabled } = useMaintenance();

  if (!enabled || !isAdmin) return null;

  return (
    <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[120] pointer-events-none">
      <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-amber-500/30 bg-[#1A1508]/95 px-4 py-2 shadow-lg shadow-black/40 backdrop-blur">
        <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
        <span className="text-amber-300 text-xs font-semibold whitespace-nowrap">
          Maintenance mode is ON
        </span>
        <Link
          to="/admin?tab=controls"
          className="text-[0.68rem] font-semibold text-black bg-amber-400 hover:bg-amber-300 rounded-full px-2.5 py-1 no-underline transition-colors"
        >
          Manage
        </Link>
      </div>
    </div>
  );
}
