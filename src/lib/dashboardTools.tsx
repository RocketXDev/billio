import { FaChartLine, FaClock, FaCreditCard, FaFilePdf, FaGoogle, FaRedoAlt, FaRobot, FaUserFriends, FaVideo } from "react-icons/fa";
import type { useLessonTerm } from "../hooks/useLessonTerm";
import { isNativeApp } from "./native";

export interface DashboardTool {
  slug: string;
  icon: React.ReactNode;
  title: string;
  desc: string;
  free: boolean;
  comingSoon?: boolean;
  comingSoonReason?: string;
}

type LessonTerm = ReturnType<typeof useLessonTerm>;

export function getDashboardTools(term: LessonTerm): DashboardTool[] {
  const tools: DashboardTool[] = [
    {
      slug: "recurring-lessons",
      icon: <FaRedoAlt />,
      title: `Recurring ${term.plural}`,
      desc: `Schedule repeating ${term.lowerPlural} for students automatically.`,
      free: true,
    },
    {
      slug: "group-lessons",
      icon: <FaUserFriends />,
      title: `Group ${term.plural}`,
      desc: `Schedule one ${term.lower} for multiple students at once.`,
      free: true,
    },
    {
      slug: "earnings-dashboard",
      icon: <FaChartLine />,
      title: "Earnings Dashboard",
      desc: `Weekly summary, income totals, and ${term.lower} stats at a glance.`,
      free: false,
    },
    {
      slug: "timer",
      icon: <FaClock />,
      title: `${term.singular} Timer`,
      desc: `Start and stop a live timer while teaching a ${term.lower}.`,
      free: false,
    },
    {
      slug: "pdf-invoice",
      icon: <FaFilePdf />,
      title: "PDF Invoices",
      desc: "Bill competitions, choreography, and travel with branded PDF invoices.",
      free: false,
    },
    {
      slug: "assistant",
      icon: <FaRobot />,
      title: "AI Assistant",
      desc: `Create ${term.lowerPlural} and invoices by chatting or speaking naturally.`,
      free: false,
    },
    {
      slug: "google-calendar",
      icon: <FaGoogle />,
      title: "Google Calendar Sync",
      desc: `Two-way sync your ${term.lowerPlural} and events with Google Calendar.`,
      free: false,
      comingSoon: true,
      comingSoonReason: "Currently unavailable — pending Google approval.",
    },
  ];
  // The App Store app leaves out "coming soon" tools: App Review rejects
  // placeholders, and Google's sign-in doesn't work inside apps yet anyway.
  return isNativeApp ? tools.filter((tool) => !tool.comingSoon) : tools;
}

// Tools only some coaches have, listed on More under Group Lessons (when the
// coach has them) and pinnable to the Dashboard like the others. Whether a
// coach has them is decided where they're shown (More, Dashboard), with
// virtualLessonsEnabledFor / paymentsEnabledFor + the connect status.
export function virtualLessonsTool(term: LessonTerm): DashboardTool {
  return {
    slug: "virtual-lessons",
    icon: <FaVideo />,
    title: `Virtual ${term.plural}`,
    desc: `Video ${term.lowerPlural} students join from a link, no account needed.`,
    free: true,
  };
}

export const PAYMENTS_TOOL: DashboardTool = {
  slug: "payments",
  icon: <FaCreditCard />,
  title: "Accept Payments",
  desc: "Let parents pay invoices by card or Apple Pay.",
  free: true,
};

export function getDashboardTool(slug: string, term: LessonTerm) {
  return [...getDashboardTools(term), virtualLessonsTool(term), PAYMENTS_TOOL].find((tool) => tool.slug === slug);
}
