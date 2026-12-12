import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext.jsx";
import { SocketProvider } from "./context/SocketContext.jsx";
import { MaintenanceProvider } from "./context/MaintenanceContext.jsx";
import { useMaintenance } from "./context/maintenanceContext.js";
import ProtectedRoute from "./components/common/ProtectedRoute.jsx";
import MaintenanceBanner from "./components/common/MaintenanceBanner.jsx";
import FriendInviteLayer from "./components/friends/FriendInviteLayer.jsx";
import Login from "./pages/Login.jsx";
import Signup from "./pages/Signup.jsx";
import ChatLanding from "./pages/ChatLanding.jsx";
import Chat from "./pages/Chat.jsx";
import CampusThread from "./pages/CampusThread.jsx";
import Friends from "./pages/Friends.jsx";
import VerificationPending from "./pages/VerificationPending.jsx";
import VerifyEmail from "./pages/VerifyEmail.jsx";
import TermsOfUse from "./pages/TermsOfUse.jsx";
import Admin from "./pages/Admin.jsx";
import Settings from "./pages/Settings.jsx";
import Profile from "./pages/Profile.jsx";
import ForgotPassword from "./pages/ForgotPassword.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import AvatarSetup from "./pages/AvatarSetup.jsx";
import MaintenancePage from "./pages/MaintenancePage.jsx";
import ServerUnreachablePage from "./pages/ServerUnreachablePage.jsx";

function RootRedirect() {
  const { token, authReady } = useAuth();
  const termsAccepted = localStorage.getItem("termsAccepted") === "true";
  const nickname = localStorage.getItem("nickname");

  if (!authReady) return null;
  if (!token) return <Navigate to="/login" replace />;
  if (!termsAccepted) return <Navigate to="/terms" replace />;
  if (!nickname) return <Navigate to="/avatar-setup" replace />;
  return <Navigate to="/chat-landing" replace />;
}

function AuthRoute({ children }) {
  const { token, authReady } = useAuth();

  if (!authReady) return null;

  // Already logged in? Don't allow access to login/signup.
  if (token) return <Navigate to="/" replace />;

  return children;
}

/**
 * Requires: authenticated + terms accepted + nickname set.
 * Covers all chat-facing routes so users can't reach the chat without
 * completing the full onboarding flow.
 */
function NicknameRoute({ children }) {
  const { token, authReady } = useAuth();
  const termsAccepted = localStorage.getItem("termsAccepted") === "true";
  const nickname = localStorage.getItem("nickname");

  if (!authReady) return null;
  if (!token) return <Navigate to="/login" replace />;
  if (!termsAccepted) return <Navigate to="/terms" replace />;
  if (!nickname) return <Navigate to="/avatar-setup" replace />;
  return children;
}

/**
 * Public routes stay reachable during maintenance so an admin can sign in
 * (and so password recovery/verification links keep working). Everything else
 * shows MaintenancePage for non-admins.
 */
const PUBLIC_DURING_MAINTENANCE = new Set([
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-pending",
  "/verify-email",
]);

/** Brief neutral screen after login while the fresh status check runs. */
const SessionCheck = () => (
  <div className="min-h-screen bg-[#0D0F12] flex items-center justify-center">
    <span className="w-8 h-8 rounded-full border-2 border-emerald-400/20 border-t-emerald-400 animate-spin" />
  </div>
);

const MaintenanceGate = ({ children }) => {
  const { token, isAdmin } = useAuth();
  const {
    enabled,
    message,
    eta,
    ready,
    envForceOn,
    serverUnreachable,
    checkingLogin,
  } = useMaintenance();
  const location = useLocation();
  const isPublicRoute = PUBLIC_DURING_MAINTENANCE.has(location.pathname);

  // Build-time override: no admin exemption, because force-on exists for
  // backend outages where admin identity cannot be verified. Auth/recovery
  // routes stay reachable so the staff-login link can still be used.
  if (envForceOn && !isPublicRoute) {
    return <MaintenancePage message={message} eta={eta} showStaffLogin />;
  }

  // Several status checks failed in a row: this is a connectivity problem, not
  // necessarily maintenance. Polling continues and the screen recovers itself.
  if (serverUnreachable && !isPublicRoute) {
    return <ServerUnreachablePage />;
  }

  // Fail open until the first status read completes.
  if (!ready) return children;

  // Do not mount protected pages immediately after login while the provider is
  // re-checking the status. Otherwise a stale "off" would let the page fire
  // requests that the backend answers with 503.
  if (checkingLogin && !isAdmin && !isPublicRoute) {
    if (enabled) {
      return (
        <MaintenancePage message={message} eta={eta} showStaffLogin={false} />
      );
    }
    return <SessionCheck />;
  }

  if (enabled && !isAdmin && !isPublicRoute) {
    return (
      <MaintenancePage message={message} eta={eta} showStaffLogin={!token} />
    );
  }
  return children;
};

const RootLayout = () => (
  <AuthProvider>
    <SocketProvider>
      <MaintenanceProvider>
        <MaintenanceBanner />
        <MaintenanceGate>
          <Outlet />
        </MaintenanceGate>
        <FriendInviteLayer />
      </MaintenanceProvider>
    </SocketProvider>
  </AuthProvider>
);

/**
 * Keying Chat by location makes an in-place navigation to /chat (used when a
 * friend-chat-ready event arrives while Chat is already mounted) fully
 * remount it. That fresh mount emits match-me and lets the existing rejoin
 * path deliver match-found instead of the old conversation id swallowing it.
 */
const ChatRoute = () => {
  const location = useLocation();
  return <Chat key={location.key} />;
};

/** Guard for admin-only routes — redirects non-admins to /chat-landing. */
const AdminRoute = ({ children }) => {
  const { token, authReady } = useAuth();
  if (!authReady) return null;
  if (!token) return <Navigate to="/login" replace />;
  const isAdmin = localStorage.getItem("isAdmin") === "true";
  if (!isAdmin) return <Navigate to="/chat-landing" replace />;
  return children;
};

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RootLayout />}>
      {/* Redirect root to login */}
      <Route path="/" element={<RootRedirect />} />
      {/* Public routes */}
      <Route
        path="/login"
        element={
          <AuthRoute>
            <Login />
          </AuthRoute>
        }
      />
      <Route
        path="/signup"
        element={
          <AuthRoute>
            <Signup />
          </AuthRoute>
        }
      />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/verify-pending" element={<VerificationPending />} />
      <Route path="/verify-email" element={<VerifyEmail />} />

      {/* Protected routes — redirect to /login if not authenticated */}
      <Route
        path="/terms"
        element={
          <ProtectedRoute requireTerms={false}>
            <TermsOfUse />
          </ProtectedRoute>
        }
      />
      <Route
        path="/avatar-setup"
        element={
          <ProtectedRoute>
            <AvatarSetup />
          </ProtectedRoute>
        }
      />
      <Route
        path="/chat-landing"
        element={
          <NicknameRoute>
            <ChatLanding />
          </NicknameRoute>
        }
      />
      <Route
        path="/chat"
        element={
          <NicknameRoute>
            <ChatRoute />
          </NicknameRoute>
        }
      />
      <Route
        path="/friends"
        element={
          <NicknameRoute>
            <Friends />
          </NicknameRoute>
        }
      />
      <Route
        path="/campus-thread"
        element={
          <NicknameRoute>
            <CampusThread />
          </NicknameRoute>
        }
      />
      <Route
        path="/profile"
        element={
          <NicknameRoute>
            <Profile />
          </NicknameRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <NicknameRoute>
            <Settings />
          </NicknameRoute>
        }
      />

      {/* Admin — requires full onboarding + admin flag */}
      <Route
        path="/admin"
        element={
          <AdminRoute>
            <Admin />
          </AdminRoute>
        }
      />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Route>
  )
);

export default function App() {
  return <RouterProvider router={router} />;
}

