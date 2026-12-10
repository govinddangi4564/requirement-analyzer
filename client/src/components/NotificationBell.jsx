import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
} from "../api.js";

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({
    notifications: [],
    unreadCount: 0,
    emailConfigured: false,
    preferences: null,
  });

  useEffect(() => {
    let cancelled = false;
    getNotifications()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(e) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  async function refresh() {
    try {
      const res = await getNotifications();
      setData(res);
    } catch {
      // ignore transient error
    }
  }

  async function handleReadOne(id) {
    try {
      await markNotificationRead(id);
      setData((prev) => {
        const nextNotifs = prev.notifications.map((n) =>
          n.id === id ? { ...n, read: true } : n
        );
        return {
          ...prev,
          notifications: nextNotifs,
          unreadCount: nextNotifs.filter((n) => !n.read).length,
        };
      });
    } catch {
      // ignore
    }
  }

  async function handleReadAll() {
    try {
      await markAllNotificationsRead();
      setData((prev) => ({
        ...prev,
        unreadCount: 0,
        notifications: prev.notifications.map((n) => ({ ...n, read: true })),
      }));
    } catch {
      // ignore
    }
  }

  async function togglePref(key) {
    if (!data.preferences) return;
    try {
      const nextVal = !data.preferences[key];
      const res = await updateNotificationPreferences({ [key]: nextVal });
      setData((prev) => ({ ...prev, preferences: res.preferences }));
    } catch {
      // ignore
    }
  }

  return (
    <div className="notif-wrap">
      <button
        type="button"
        className="button button-sm notif-bell-btn"
        aria-label={`Notifications (${data.unreadCount} unread)`}
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) refresh();
        }}
      >
        <span aria-hidden="true">🔔</span>
        {data.unreadCount > 0 && <span className="notif-badge">{data.unreadCount}</span>}
      </button>

      {open && (
        <div className="notif-popover card" role="dialog" aria-label="Notifications">
          <div className="project-card-top" style={{ marginBottom: 10 }}>
            <strong>Notifications</strong>
            {data.unreadCount > 0 && (
              <button type="button" className="button button-sm" onClick={handleReadAll}>
                Mark all read
              </button>
            )}
          </div>

          {data.notifications.length === 0 ? (
            <p className="muted small-note">No notifications yet.</p>
          ) : (
            <ul className="notif-list">
              {data.notifications.slice(0, 12).map((n) => (
                <li key={n.id} className={`notif-item ${n.read ? "is-read" : "is-unread"}`}>
                  <Link
                    to={n.linkPath || "/"}
                    onClick={() => {
                      if (!n.read) handleReadOne(n.id);
                      setOpen(false);
                    }}
                  >
                    <strong>{n.title}</strong>
                  </Link>
                  {n.message && <p className="small-text muted">{n.message}</p>}
                  <span className="small-text muted">
                    {new Date(n.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {data.emailConfigured && data.preferences && (
            <div className="editor-section" style={{ marginTop: 12 }}>
              <strong className="small-text">Email alert preferences</strong>
              <label className="radio-label">
                <input
                  type="checkbox"
                  checked={!data.preferences.unsubscribedNonCritical}
                  onChange={() => togglePref("unsubscribedNonCritical")}
                />
                Receive non-critical emails
              </label>
              <label className="radio-label">
                <input
                  type="checkbox"
                  checked={data.preferences.emailOnApproval !== false}
                  onChange={() => togglePref("emailOnApproval")}
                />
                Client approvals &amp; clarifications
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
