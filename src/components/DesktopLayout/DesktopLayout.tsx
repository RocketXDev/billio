import { useEffect, useState } from "react";
import { NavLink, useNavigate, useLocation } from "react-router-dom";
import { supabase } from "../../lib/supabaseClient";
import { forgetPushToken } from "../../lib/push";
import { forgetAppStoreUser } from "../../lib/appStoreBilling";
import { resetTours } from "../../lib/tours";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { showError } from "../../lib/notify";
import { deleteNotification, markNotificationRead, notificationLink, visibleNotifications } from "../../lib/notifications";
import "./DesktopLayout.css";
import { PullToRefresh } from "../PullToRefresh/PullToRefresh";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import {
  FaHome,
  FaCalendarAlt,
  FaUsers,
  FaFileInvoiceDollar,
  FaUser,
  FaCog,
  FaCrown,
  FaSignOutAlt,
  FaBell,
  FaTrash,
  FaEllipsisH,
  FaGift
} from "react-icons/fa";

type Props = { children: React.ReactNode };

function DesktopLayout({ children }: Props) {
  const navigate = useNavigate();
  const { coachId } = useCoachIdentity();
  const location = useLocation();
  const term = useLessonTerm();
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [, setInitials] = useState("?");
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);

  const pageTitles: Record<string, string> = {
    "/dashboard": "Dashboard",
    "/lessons": term.plural,
    "/students": "Students",
    "/invoices": "Invoices",
    "/profile": "Profile",
    "/settings": "Settings",
    "/upgrade": "Upgrade",
    "/referrals": "Refer & Earn",
    "/more": "More",
    "/payments": "Accept Payments",
    "/virtual-lessons": `Virtual ${term.plural}`,
    "/earnings-dashboard": "Earnings",
    "/recurring-lessons": `Recurring ${term.plural}`,
    "/timer": `${term.singular} Timer`,
    "/pdf-invoice": "PDF Invoice",
  };

  const pageTitle = pageTitles[location.pathname] ?? "";
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  useEffect(() => {
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      setEmail(user.email ?? "");

      const { data: profile } = await supabase
        .from("profiles")
        .select("id, full_name, avatar_url")
        .eq("user_id", user.id)
        .single();

      if (profile) {
        setFullName(profile.full_name ?? "");
        setAvatarUrl(profile.avatar_url ?? "");
        const name = profile.full_name ?? user.email ?? "";
        setInitials(
          name
            .split(" ")
            .map((n: string) => n[0])
            .join("")
            .slice(0, 1)
            .toUpperCase()
        );
      }

      if (!profile) return;

      const { data: notifData } = await supabase
        .from("notifications")
        .select("*")
        .eq("profile_id", profile.id)
        .order("created_at", { ascending: false });

      if (notifData) setNotifications(visibleNotifications(notifData));
    }
    load();
  }, []);

  const handleLogout = async () => {
    await forgetPushToken();
    await forgetAppStoreUser();
    await supabase.auth.signOut();
    navigate("/login");
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `desktop-nav-link${isActive ? " active" : ""}`;

  async function markRead(notification: any) {
    if (notification.type === "onboarding") {
      navigate("/dashboard");
    }
    if (notification.type === "subscription_expiring") {
      navigate("/upgrade");
    }
    // "Complete tutorials again": replay every walkthrough, starting here.
    if (notification.type === "tutorial_reset") {
      setNotifOpen(false);
      await resetTours(coachId);
      navigate("/dashboard");
    }
    const link = notificationLink(notification);
    if (link) {
      setNotifOpen(false);
      navigate(link);
    }
    const error = await markNotificationRead(notification);
    if (error) return;
    setNotifications((prev) =>
      prev.map((n) => (n.id === notification.id ? { ...n, is_read: true } : n))
    );
  }

  async function deleteNotif(notification: any, e: React.MouseEvent) {
    e.stopPropagation();
    const error = await deleteNotification(notification);
    if (error) {
      showError("delete the notification", error);
      return;
    }
    setNotifications((prev) => prev.filter((n) => n.id !== notification.id));
  }

  return (
    <div className="desktop-shell">
      <PullToRefresh />
      {/* ── Sidebar ── */}
      <aside className="desktop-sidebar">
        <img
          src="/logo.png"
          alt="Billio"
          className="desktop-sidebar-logo"
        />

        <nav className="desktop-sidebar-nav">
          <NavLink to="/dashboard" className={navLinkClass}>
            <FaHome /> Dashboard
          </NavLink>
          <NavLink to="/lessons" className={navLinkClass}>
            <FaCalendarAlt /> {term.plural}
          </NavLink>
          <NavLink to="/students" className={navLinkClass}>
            <FaUsers /> Students
          </NavLink>
          <NavLink to="/invoices" className={navLinkClass}>
            <FaFileInvoiceDollar /> Invoices
          </NavLink>
          <NavLink to="/more" className={navLinkClass}>
            <FaEllipsisH /> More
          </NavLink>

          <div className="desktop-sidebar-divider" />

          <NavLink to="/profile" className={navLinkClass}>
            <FaUser /> Profile
          </NavLink>
          <NavLink to="/settings" className={navLinkClass}>
            <FaCog /> Settings
          </NavLink>
          <NavLink to="/upgrade" className={navLinkClass}>
            <FaCrown /> Upgrade
          </NavLink>
          <NavLink to="/referrals" className={navLinkClass}>
            <FaGift /> Refer &amp; Earn
          </NavLink>
        </nav>

        <div className="desktop-sidebar-user">
          <div className="side-menu-avatar">
            {avatarUrl ? (
              <img src={avatarUrl} alt="Coach avatar" />
            ) : (
              fullName ? fullName.charAt(0).toUpperCase() : "B"
            )}
          </div>
          <div className="desktop-sidebar-user-info">
            <strong>{fullName || "User"}</strong>
            <span>{email}</span>
          </div>
        </div>

        <button className="desktop-sidebar-logout" onClick={handleLogout}>
          <FaSignOutAlt /> Log out
        </button>
      </aside>

      {/* ── Main content ── */}
      <main className="desktop-main">
        <header className="desktop-topbar">
          <h1 className="desktop-topbar-title">{pageTitle}</h1>

          <div className="desktop-topbar-right">
            <div className="desktop-bell-wrapper">
              <button
                className="desktop-bell-btn"
                data-tour="bell"
                onClick={() => setNotifOpen((o) => !o)}
              >
                <FaBell />
                {unreadCount > 0 && (
                  <span className="desktop-bell-badge">
                    {unreadCount > 99 ? "99+" : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <>
                  <div
                    className="desktop-notif-backdrop"
                    onClick={() => setNotifOpen(false)}
                  />
                  <div className="desktop-notif-dropdown">
                    <div className="desktop-notif-header">
                      <span>Notifications</span>
                      <button onClick={() => setNotifOpen(false)}>×</button>
                    </div>
                    {notifications.length === 0 ? (
                      <p className="desktop-notif-empty">No notifications yet.</p>
                    ) : (
                      <div className="desktop-notif-list">
                        {notifications.map((n) => (
                          <div
                            key={n.id}
                            className={`desktop-notif-item ${n.is_read ? "read" : "unread"}`}
                            onClick={() => markRead(n)}
                          >
                            <div className="desktop-notif-body">
                              <strong>{n.title}</strong>
                              <p>{n.message}</p>
                            </div>
                            <div className="desktop-notif-meta">
                              <span>
                                {new Date(n.created_at).toLocaleDateString()}
                              </span>
                              <button
                                className="desktop-notif-delete"
                                onClick={(e) => deleteNotif(n, e)}
                              >
                                <FaTrash />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <div className="desktop-content">
          {children}
        </div>
      </main>
    </div>
  );
}

export default DesktopLayout;
