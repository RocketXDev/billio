import {
  FaCog,
  FaPlayCircle,
  FaCrown,
  FaUser,
  FaHeadset,
  FaInfoCircle,
  FaShieldAlt,
  FaChevronRight,
  FaHome,
  FaCalendarAlt,
  FaUsers,
  FaFileInvoiceDollar,
  FaEllipsisH,
  FaArrowLeft,
  FaLock,
  FaThumbtack,
  FaGift,
  FaCreditCard,
  FaVideo,
} from "react-icons/fa";
import { Link } from "react-router-dom";
import "./More.css";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { usePlan } from "../../hooks/usePlan";
import { useDashboardWidgets } from "../../hooks/useDashboardWidgets";
import { getDashboardTools, type DashboardTool } from "../../lib/dashboardTools";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import PageTour, { type TourStep } from "../../components/PageTour/PageTour";
import { useFirstVisitTour } from "../../lib/tours";
import { connectStatusKey, fetchConnectAvailable, paymentsEnabledFor, rememberedConnectAvailable } from "../../lib/connect";
import { virtualLessonsEnabledFor } from "../../lib/virtualLessons";

const PAYMENTS_TOOL: DashboardTool = {
  slug: "payments",
  icon: <FaCreditCard />,
  title: "Accept Payments",
  desc: "Let parents pay invoices by card or Apple Pay.",
  free: true,
};

export default function More() {
  const navigate = useNavigate();
  const { isPro, isFree, planLoading } = usePlan();
  const { pinned, togglePinned, widgetsLoading } = useDashboardWidgets();
  const term = useLessonTerm();
  const DASHBOARD_TOOLS = getDashboardTools(term);
  const { coachId } = useCoachIdentity();
  const paymentsEnabled = paymentsEnabledFor(coachId);
  const { data: paymentsAvailable } = useQuery({
    queryKey: connectStatusKey(coachId),
    queryFn: () => fetchConnectAvailable(coachId),
    enabled: paymentsEnabled,
    // Coaches on the payments list see the row at once while the server
    // confirms; one it turned down before stays hidden.
    initialData: () => rememberedConnectAvailable(coachId) ?? true,
    initialDataUpdatedAt: 0,
  });
  const showPayments = paymentsEnabled && paymentsAvailable;

  // Virtual lessons: open to every plan (Free coaches see how to get hours on
  // the page itself). Order: Group Lessons, Virtual Lessons, Accept Payments.
  const virtualTool: DashboardTool = {
    slug: "virtual-lessons",
    icon: <FaVideo />,
    title: `Virtual ${term.plural}`,
    desc: `Video ${term.lowerPlural} students join from a link, no account needed.`,
    free: true,
  };
  const showVirtual = virtualLessonsEnabledFor(coachId);
  const tools = DASHBOARD_TOOLS.flatMap((tool) =>
    tool.slug === "group-lessons"
      ? [tool, ...(showVirtual ? [virtualTool] : []), ...(showPayments ? [PAYMENTS_TOOL] : [])]
      : [tool]
  );

  // First-visit walkthrough (components/PageTour, lib/tours.ts).
  const moreTour = useFirstVisitTour("more", !planLoading && !widgetsLoading);
  const moreTourSteps: TourStep[] = [
    {
      // The first tool card: the whole section is taller than a phone screen.
      target: '[data-tour="more-tools"] .more-card',
      title: "Extra tools",
      text: "Recurring and group lessons, earnings, a timer and more.",
    },
    {
      target: '[data-tour="more-pin"]',
      title: "Pin your favorites",
      text: "Pinned tools show up on your Dashboard.",
    },
  ];

  if (planLoading || widgetsLoading) {
    return (
      <div className="loading-screen">
        <div className="billio-loader">
          <div className="billio-loader-glow" />
          <img className="billio-loader-logo" src="/logo.png" alt="Billio" />
        </div>
      </div>
    );
  }

  return (
    <div className="more-page">

      <div className="more-header">
        <div className="more-header logo-wrapper">
          <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
            <FaArrowLeft />
          </button>
          <img src="/logo.png" alt="Billio" />
        </div>
        <h1>More</h1>
        <p>Extra tools, account settings, and support.</p>
      </div>

      {/* ── Coaching Tools ── */}
      <section className="more-section" data-tour="more-tools">
        <h2>Coaching Tools</h2>
        <div className="more-grid">
          {tools.map(({ slug, icon, title, desc, free, comingSoon, comingSoonReason }) => {
            const locked = !free && !isPro;
            const isPinned = pinned.includes(slug);

            if (comingSoon) {
              return (
                <div
                  key={slug}
                  className="more-card more-card-locked more-card-coming-soon"
                  title={comingSoonReason || "Currently unavailable."}
                >
                  <div className="more-icon more-icon-locked">{icon}</div>
                  <div><h3>{title}</h3><p>{desc}</p></div>
                  <span className="pro-only-bubble" style={{ position: "static", transform: "none" }}>
                    Currently unavailable
                  </span>
                </div>
              );
            }

            const canPin = isPro && slug !== PAYMENTS_TOOL.slug && slug !== "virtual-lessons";
            const pinBtn = canPin && (
              <button
                type="button"
                className={`more-pin-btn${isPinned ? " active" : ""}`}
                data-tour="more-pin"
                title={isPinned ? "Remove from Dashboard" : "Add to Dashboard"}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  togglePinned(slug);
                }}
              >
                <FaThumbtack />
              </button>
            );

            if (locked) {
              return (
                <div key={slug} className="more-card more-card-locked">
                  <div className="more-icon more-icon-locked">{icon}</div>
                  <div><h3>{title}</h3><p>{desc}</p></div>
                  <span className="pro-only-bubble" style={{ position: "static", transform: "none" }}>
                    <FaLock style={{ fontSize: 8 }} /> Pro only
                  </span>
                </div>
              );
            }

            return (
              <Link key={slug} to={`/${slug}`} className={`more-card${canPin ? " pinnable" : ""}`}>
                <div className="more-icon">{icon}</div>
                <div><h3>{title}</h3><p>{desc}</p></div>
                {pinBtn}
                <FaChevronRight className="more-arrow" />
              </Link>
            );
          })}
        </div>
      </section>

      {/* ── Account ── */}
      <section className="more-section">
        <h2>Account</h2>
        <div className="more-list">
          {isFree && (
            <Link to="/upgrade" className="more-list-item more-upgrade-item">
              <FaCrown /><span>Upgrade to Pro</span><FaChevronRight />
            </Link>
          )}
          <Link to="/settings" className="more-list-item">
            <FaCog /><span>Settings</span><FaChevronRight />
          </Link>
          <Link to="/tutorials" className="more-list-item">
            <FaPlayCircle /><span>Tutorials</span><FaChevronRight />
          </Link>
          <Link to="/upgrade" className="more-list-item">
            <FaCrown /><span>Subscription</span><FaChevronRight />
          </Link>
          <Link to="/referrals" className="more-list-item has-badge">
            <FaGift /><span>Refer &amp; Earn</span>
            <span className="more-list-badge">Free month</span>
            <FaChevronRight />
          </Link>
          <Link to="/profile" className="more-list-item">
            <FaUser /><span>Profile</span><FaChevronRight />
          </Link>
        </div>
      </section>

      {/* ── Help ── */}
      <section className="more-section">
        <h2>Help</h2>
        <div className="more-list">
          <Link to="/support" className="more-list-item">
            <FaHeadset /><span>Support</span><FaChevronRight />
          </Link>
          <Link to="/about" className="more-list-item">
            <FaInfoCircle /><span>About Billio</span><FaChevronRight />
          </Link>
          <Link to="/privacy" className="more-list-item">
            <FaShieldAlt /><span>Privacy Policy</span><FaChevronRight />
          </Link>
        </div>
      </section>

      <nav className="bottom-nav">
        <div className="nav-item" onClick={() => navigate("/dashboard")}><FaHome /><span>Dashboard</span></div>
        <div className="nav-item" onClick={() => navigate("/lessons")}><FaCalendarAlt /><span>{term.plural}</span></div>
        <div className="nav-item" onClick={() => navigate("/students")}><FaUsers /><span>Students</span></div>
        <div className="nav-item" onClick={() => navigate("/invoices")}><FaFileInvoiceDollar /><span>Invoices</span></div>
        <div className="nav-item active" onClick={() => navigate("/more")}><FaEllipsisH /><span>More</span></div>
      </nav>

      {moreTour.open && <PageTour steps={moreTourSteps} onDone={moreTour.finish} />}
    </div>
  );
}
