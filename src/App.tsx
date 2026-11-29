import { Routes, Route, useLocation, useNavigate, Navigate } from "react-router-dom";
import { Suspense, useEffect, useRef } from "react";
import ProtectedRoute from './pages/ProtectedRoute/ProtectedRoute';
import LandingPage from "./pages/LandingPage/LandingPage";
import DesktopLayout from "./components/DesktopLayout/DesktopLayout";
import { captureReferralCode } from "./lib/referral";
import { lazyPage } from "./lib/lazyPage";
import { isNativeApp } from "./lib/native";
import { startPush } from "./lib/push";
import { supabase } from "./lib/supabaseClient";

// The landing page ships in the main bundle (first thing visitors see);
// every other page downloads on first visit (see lib/lazyPage).
const Login = lazyPage(() => import("./pages/Login/Login"));
const Signup = lazyPage(() => import("./pages/Signup/Signup"));
const Dashboard = lazyPage(() => import("./pages/Dashboard/Dashboard"));
const EmailConfirmed = lazyPage(() => import("./pages/EmailConfirmed/EmailConfirmed"));
const VerifyEmail = lazyPage(() => import("./pages/VerifyEmail/VerifyEmail"));
const UpdatePassword = lazyPage(() => import("./pages/UpdatePassword/UpdatePassword"));
const ForgotPassword = lazyPage(() => import("./pages/ForgotPassword/ForgotPassword"));
const PasswordUpdated = lazyPage(() => import("./pages/PasswordUpdated/PasswordUpdated"));
const Lessons = lazyPage(() => import("./pages/Lessons/Lessons"));
const Students = lazyPage(() => import("./pages/Students/Students"));
const Invoices = lazyPage(() => import("./pages/Invoices/Invoices"));
const Profile = lazyPage(() => import("./pages/Profile/Profile"));
const Privacy = lazyPage(() => import("./pages/Privacy/Privacy"));
const Terms = lazyPage(() => import("./pages/Terms/Terms"));
const AppEntry = lazyPage(() => import("./pages/AppEntry/AppEntry"));
const SmsOptIn = lazyPage(() => import("./pages/SmsOptIn/SmsOptIn"));
const Upgrade = lazyPage(() => import("./pages/Upgrade/Upgrade"));
const Support = lazyPage(() => import("./pages/Support/Support"));
const More = lazyPage(() => import("./pages/More/More"));
const CoachingTimer = lazyPage(() => import("./pages/CoachingTimer/CoachingTimer"));
const AiAssistant = lazyPage(() => import("./pages/AiAssistant/AiAssistant"));
const About = lazyPage(() => import("./pages/About/About"));
const Tutorials = lazyPage(() => import("./pages/Tutorials/Tutorials"));
const BlogIndex = lazyPage(() => import("./pages/Blog/BlogIndex"));
const BlogPost = lazyPage(() => import("./pages/Blog/BlogPost"));
const Settings = lazyPage(() => import("./pages/Settings/Settings"));
const MarkInvoicePaid = lazyPage(() => import("./pages/MarkInvoicePaid/MarkInvoicePaid"));
const RecurringLessons = lazyPage(() => import("./pages/RecurringLessons/RecurringLessons"));
const GroupLessons = lazyPage(() => import("./pages/GroupLessons/GroupLessons"));
const GoogleCalendar = lazyPage(() => import("./pages/GoogleCalendar/GoogleCalendar"));
const EarningsDashboard = lazyPage(() => import("./pages/EarningsDashboard/EarningsDashboard"));
const PdfInvoice = lazyPage(() => import("./pages/PdfInvoice/PdfInvoice"));
const Referrals = lazyPage(() => import("./pages/Referrals/Referrals"));
const Payments = lazyPage(() => import("./pages/Payments/Payments"));
const VirtualLessons = lazyPage(() => import("./pages/VirtualLessons/VirtualLessons"));
const CoachCall = lazyPage(() => import("./pages/VirtualCall/CoachCall"));
const JoinCall = lazyPage(() => import("./pages/VirtualCall/JoinCall"));

const SITE_URL = "https://www.mybillioapp.com";

// Per-route <title> and meta description for public pages. This is a
// client-rendered SPA sharing one index.html, so every route otherwise
// inherits the same title/description ("/" keeps index.html's own, which is
// already correct — everything else here overrides it after mount).
const PAGE_META: Record<string, { title: string; description: string }> = {
  "/login": {
    title: "Login | Billio",
    description: "Log in to your Billio account to manage students, schedule lessons, and track invoices.",
  },
  "/signup": {
    title: "Sign Up Free | Billio",
    description: "Create your free Billio account — no credit card required. Start scheduling lessons and automating invoices today.",
  },
  "/about": {
    title: "About Billio | Billing Made Simple for Coaches",
    description: "Learn about Billio, the mobile-first scheduling and invoicing app built for coaches, tutors, instructors, teachers, nannies, and therapists.",
  },
  "/blog": {
    title: "Blog | Billio",
    description: "Scheduling, billing, and admin advice for coaches, tutors, instructors, and music educators — from the team building Billio.",
  },
  "/tutorials": {
    title: "Tutorials | Billio",
    description: "Short video tutorials showing how to schedule lessons, send invoices and get paid with Billio.",
  },
  "/support": {
    title: "Support | Billio",
    description: "Get help with Billio — contact our support team for questions about scheduling, invoicing, billing, or your account.",
  },
  "/privacy": {
    title: "Privacy Policy | Billio",
    description: "Read Billio's Privacy Policy to learn how we collect, use, and protect your information. We never sell your personal data.",
  },
  "/terms": {
    title: "Terms of Service | Billio",
    description: "Read Billio's Terms and Conditions covering use of the app, billing, and your account.",
  },
  "/sms-opt-in": {
    title: "SMS Consent | Billio",
    description: "Details on Billio's SMS messaging program, consent, and how to opt out of text message reminders.",
  },
};

function App() {
  const location = useLocation();
  const navigate = useNavigate();

  // App Store app: push notifications for whoever is signed in (no-op on the web).
  useEffect(() => {
    if (!isNativeApp) return;
    const begin = () => startPush((path) => navigate(path)).catch((err) => console.warn("Push setup failed:", err));
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) begin();
    });
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN") begin();
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  // Captured once, on the very first render, before any effect below has a
  // chance to overwrite them — these are index.html's original tags, used
  // as the fallback for any route not in PAGE_META. og:title/og:description
  // differ from the plain title/description in index.html, so each needs
  // its own original value rather than reusing one for the other.
  const defaultMetaRef = useRef({
    title: document.title,
    description: document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
    ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "",
    ogDescription: document.querySelector('meta[property="og:description"]')?.getAttribute("content") ?? "",
    ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "",
    ogType: document.querySelector('meta[property="og:type"]')?.getAttribute("content") ?? "website",
    twitterTitle: document.querySelector('meta[name="twitter:title"]')?.getAttribute("content") ?? "",
    twitterDescription: document.querySelector('meta[name="twitter:description"]')?.getAttribute("content") ?? "",
    twitterImage: document.querySelector('meta[name="twitter:image"]')?.getAttribute("content") ?? "",
  });

  // A referral link (`?ref=CODE`) can land on any public route — the landing
  // page, /signup, or /login. Stash the code here, once, wherever it arrives;
  // it gets attached to the coach record after they sign up and reach the
  // dashboard, which can be several sessions later.
  useEffect(() => {
    captureReferralCode(location.search);
  }, [location.search]);

  // This is a client-rendered SPA with one index.html for every route, so
  // there's no per-page canonical tag from the server. Keep a single
  // <link rel="canonical"> in <head> in sync with the current path instead —
  // a static one in index.html would point every route at "/", which is
  // worse than having none (Google would treat every other page as a
  // duplicate of the homepage).
  useEffect(() => {
    const path = location.pathname === "/" ? "/" : location.pathname.replace(/\/+$/, "");
    const canonicalUrl = `${SITE_URL}${path}`;

    let link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = document.createElement("link");
      link.setAttribute("rel", "canonical");
      document.head.appendChild(link);
    }
    link.setAttribute("href", canonicalUrl);

    // og:url was previously static (always the homepage) — every shared
    // page looked like a duplicate of "/" in link previews. Keep it in sync
    // with the canonical URL for every route, including blog posts.
    const ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (ogUrl) ogUrl.setAttribute("content", canonicalUrl);
  }, [location.pathname]);

  useEffect(() => {
    // Individual blog posts (/blog/:slug) set their own title/description/
    // canonical from post data in BlogPost.tsx — bail out here so this
    // effect (which only knows the static PAGE_META map) doesn't stomp on
    // them. Effects run child-first on mount, so without this guard this
    // effect would run after BlogPost's and overwrite it back to the
    // index.html defaults.
    if (/^\/blog\/.+/.test(location.pathname)) return;

    // Unmapped routes (incl. "/") fall back to index.html's own original
    // tags — captured once on first render, before any route here has had
    // a chance to overwrite them, so navigating from e.g. /privacy back to
    // "/" within the SPA (no full reload) correctly restores them instead
    // of leaving the previous page's title/description stuck.
    const pageMeta = PAGE_META[location.pathname];
    const defaults = defaultMetaRef.current;
    const title = pageMeta?.title ?? defaults.title;
    const description = pageMeta?.description ?? defaults.description;
    const ogTitleValue = pageMeta?.title ?? defaults.ogTitle;
    const ogDescriptionValue = pageMeta?.description ?? defaults.ogDescription;

    document.title = title;

    const descTag = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (descTag) descTag.setAttribute("content", description);

    const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]');
    if (ogTitle) ogTitle.setAttribute("content", ogTitleValue);

    const ogDesc = document.querySelector<HTMLMetaElement>('meta[property="og:description"]');
    if (ogDesc) ogDesc.setAttribute("content", ogDescriptionValue);

    // Reset the image/type/Twitter tags to their defaults on every
    // non-blog-post route. Blog posts set their own (post hero image,
    // og:type "article") in BlogPost.tsx — this is what restores the
    // defaults once you navigate away from one.
    const ogImage = document.querySelector<HTMLMetaElement>('meta[property="og:image"]');
    if (ogImage) ogImage.setAttribute("content", defaults.ogImage);

    const ogType = document.querySelector<HTMLMetaElement>('meta[property="og:type"]');
    if (ogType) ogType.setAttribute("content", defaults.ogType);

    const twitterTitle = document.querySelector<HTMLMetaElement>('meta[name="twitter:title"]');
    if (twitterTitle) twitterTitle.setAttribute("content", ogTitleValue || defaults.twitterTitle);

    const twitterDescription = document.querySelector<HTMLMetaElement>('meta[name="twitter:description"]');
    if (twitterDescription) twitterDescription.setAttribute("content", ogDescriptionValue || defaults.twitterDescription);

    const twitterImage = document.querySelector<HTMLMetaElement>('meta[name="twitter:image"]');
    if (twitterImage) twitterImage.setAttribute("content", defaults.twitterImage);
  }, [location.pathname]);

  return (
    <Suspense fallback={<div className="route-loading" aria-busy="true" />}>
    <Routes>
      {/* The App Store app skips the marketing page: /app sends the coach
          to the dashboard, or to login when signed out. */}
      <Route path="/" element={isNativeApp ? <Navigate to="/app" replace /> : <LandingPage />} />
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/email-confirmed" element={<EmailConfirmed />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/update-password" element={<UpdatePassword />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/password-updated" element={<PasswordUpdated />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/sms-opt-in" element={<SmsOptIn />} />
      <Route path="/support" element={<Support />} />
      <Route path="/about" element={<About />} />
      <Route path="/tutorials" element={<Tutorials />} />
      <Route path="/blog" element={<BlogIndex />} />
      <Route path="/blog/:slug" element={<BlogPost />} />
      <Route path="/mark-invoice-paid" element={<MarkInvoicePaid />} />
      <Route path="/pay" element={<MarkInvoicePaid />} />
      {/* Students join virtual lessons here: no account needed. */}
      <Route path="/join" element={<JoinCall />} />
      <Route path="/join/:code" element={<JoinCall />} />

      <Route
        path="/app"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <AppEntry />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Dashboard />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lessons"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Lessons />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/students"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Students />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/invoices"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Invoices />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/profile"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Profile />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/settings"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Settings />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/payments"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Payments />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/virtual-lessons/call/:roomId"
        element={
          <ProtectedRoute>
            <CoachCall />
          </ProtectedRoute>
        }
      />
      <Route
        path="/virtual-lessons"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <VirtualLessons />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/more"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <More />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/timer"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <CoachingTimer />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/assistant"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <AiAssistant />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/recurring-lessons"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <RecurringLessons />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/group-lessons"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <GroupLessons />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/google-calendar"
        element={isNativeApp ? <Navigate to="/more" replace /> : (
          <ProtectedRoute>
            <DesktopLayout>
              <GoogleCalendar />
            </DesktopLayout>
          </ProtectedRoute>
        )}
      />

      <Route 
        path="/earnings-dashboard" 
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <EarningsDashboard />
            </DesktopLayout>
          </ProtectedRoute>
        } 
      />

      <Route 
        path="/pdf-invoice" 
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <PdfInvoice />
            </DesktopLayout>
          </ProtectedRoute>
        } 
      />

      <Route
        path="/upgrade"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Upgrade />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/referrals"
        element={
          <ProtectedRoute>
            <DesktopLayout>
              <Referrals />
            </DesktopLayout>
          </ProtectedRoute>
        }
      />

    </Routes>
    </Suspense>
  );
}

export default App;
