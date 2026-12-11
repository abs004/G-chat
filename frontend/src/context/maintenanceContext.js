import { createContext, useContext } from "react";

/** Holds the public maintenance state shared by the gate, banner and admin UI. */
const MaintenanceContext = createContext(null);

export const useMaintenance = () => {
  const ctx = useContext(MaintenanceContext);
  if (!ctx) {
    throw new Error("useMaintenance must be used within MaintenanceProvider");
  }
  return ctx;
};

export default MaintenanceContext;
