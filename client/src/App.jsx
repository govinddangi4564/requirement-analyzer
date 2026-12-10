import { lazy, Suspense } from "react";
import { Link, Route, Routes, useNavigate } from "react-router-dom";
import { useAuth } from "./context/AuthContext.jsx";
import { FeatureFlagsProvider, useFeatureFlags } from "./context/FeatureFlagsContext.jsx";
import { ThemeProvider, useTheme } from "./context/ThemeContext.jsx";
import NotificationBell from "./components/NotificationBell.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import HomePage from "./pages/HomePage.jsx";
import AnalysisPage from "./pages/AnalysisPage.jsx";
import ProjectsPage from "./pages/ProjectsPage.jsx";
import ProjectDetailPage from "./pages/ProjectDetailPage.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import RegisterPage from "./pages/RegisterPage.jsx";
import ShareViewPage from "./pages/ShareViewPage.jsx";

const SettingsPage = lazy(() => import("./pages/SettingsPage.jsx"));

function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  return (
    <button
      type="button"
      className="button button-sm"
      onClick={toggleTheme}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
    >
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}

export default function App() {
  const { user, logout } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  return (
    <ThemeProvider>
    <FeatureFlagsProvider>
      <div className="app">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <header className="site-header no-print">
        <div className="header-inner">
          <Link to="/" className="brand" aria-label="Requirement Analyzer home">
            <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
            <span>Requirement Analyzer</span>
          </Link>
          {user && (
            <nav className="primary-nav" aria-label="Primary">
              <Link className="nav-link" to="/">New Intake</Link>
              <Link className="nav-link" to="/projects">Projects</Link>
              <Link className="nav-link" to="/settings">Settings</Link>
            </nav>
          )}
          <div className="header-right">
            <ThemeToggle />
            {user ? (
              <div className="user-bar">
                {isEnabled("FEATURE_NOTIFICATIONS") && <NotificationBell />}
                <span className="header-label">
                  {user.workspaceName || "Workspace"} · <strong>{user.name}</strong>
                </span>
                <span className="role-badge">{user.role}</span>
                <button type="button" className="button-sm" onClick={handleLogout}>
                  Sign out
                </button>
              </div>
            ) : (
              <nav className="auth-nav" aria-label="Authentication">
                <Link className="text-link" to="/login">Sign in</Link>
                <Link className="button button-sm" to="/register">Register</Link>
              </nav>
            )}
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="container">
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/share/:token" element={<ShareViewPage />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <HomePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/projects"
            element={
              <ProtectedRoute>
                <ProjectsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/projects/:id"
            element={
              <ProtectedRoute>
                <ProjectDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/analyses/:id"
            element={
              <ProtectedRoute>
                <AnalysisPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="card">Loading settings...</div>}>
                  <SettingsPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </div>
    </FeatureFlagsProvider>
    </ThemeProvider>
  );
}
