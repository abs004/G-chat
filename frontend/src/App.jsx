import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, Navigate, Outlet } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext.jsx";
import { SocketProvider } from "./context/SocketContext.jsx";
import ProtectedRoute from "./components/common/ProtectedRoute.jsx";
import Login from "./pages/Login.jsx";
import Signup from "./pages/Signup.jsx";
import ChatLanding from "./pages/ChatLanding.jsx";
import Chat from "./pages/Chat.jsx";
import VerificationPending from "./pages/VerificationPending.jsx";
import VerifyEmail from "./pages/VerifyEmail.jsx";
import TermsOfUse from "./pages/TermsOfUse.jsx";
import Admin from "./pages/Admin.jsx";
import Settings from "./pages/Settings.jsx";
import ForgotPassword from "./pages/ForgotPassword.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import AvatarSetup from "./pages/AvatarSetup.jsx";
import MaintenancePage from "./pages/MaintenancePage.jsx";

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

const RootLayout = () => (
  <AuthProvider>
    <SocketProvider>
      <Outlet />
    </SocketProvider>
  </AuthProvider>
);

/** Guard for admin-only routes — redirects non-admins to /chat-landing. */
const AdminRoute = ({ children }) => {
  const { token, authReady } = useAuth();
  if (!authReady) return null;
  if (!token) return <Navigate to="/login" replace />;
  const isAdmin = localStorage.getItem("isAdmin") === "true";
  if (!isAdmin) return <Navigate to="/chat-landing" replace />;
  return children;
};

/**
 * Shows MaintenancePage instead of the chat when maintenance mode is on,
 * unless the logged-in user is an admin. Every other route is unaffected.
 */
const MaintenanceRoute = ({ children }) => {
  const isMaintenanceMode = import.meta.env.VITE_MAINTENANCE_MODE === "true";
  const isAdmin = localStorage.getItem("isAdmin") === "true";
  if (isMaintenanceMode && !isAdmin) return <MaintenancePage />;
  return children;
};

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RootLayout />}>
      {/* Redirect root to login */}
      <Route path="/" element={<RootRedirect />} />
      {/* Public routes */}
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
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
            <MaintenanceRoute>
              <Chat />
            </MaintenanceRoute>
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

