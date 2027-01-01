import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  FaArrowLeft, FaHome, FaCalendarAlt, FaUsers,
  FaFileInvoiceDollar, FaEllipsisH, FaTrophy,
  FaChartBar, FaExclamationCircle, FaFileCsv,
  FaChevronLeft, FaChevronRight, FaCalendarWeek,
} from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import ExportRecordsDialog from "./ExportRecordsDialog";
import { lessonMonthQuery, shiftMonth } from "../../lib/lessonRange";
import { weeklyEarnings } from "../../lib/weeklyEarnings";
import { fetchAllRows } from "../../lib/fetchAllRows";
import { yearRange, yearTotals, type YearLesson } from "../../lib/yearEarnings";
import "./EarningsDashboard.css";

export default function EarningsDashboard() {
  const navigate = useNavigate();
  const { coachId, identityLoading } = useCoachIdentity();
  const term = useLessonTerm();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  // Weekly breakdown: this month to start with; the arrows, or a month
  // picked in the Monthly Revenue chart, switch it.
  const todayString = new Date().toLocaleDateString("en-CA");
  const currentMonth = todayString.slice(0, 7);
  const [weekMonth, setWeekMonth] = useState(currentMonth);
  // Year to Date: this year to start with; the arrows go back to earlier
  // years (full-year totals) and forward again to this year.
  const currentYear = Number(todayString.slice(0, 4));
  const [ytdYear, setYtdYear] = useState(currentYear);

  useEffect(() => { if (!coachId && !identityLoading) navigate("/login"); }, [coachId, identityLoading]);

  // Aggregation (sums/counts/group-bys) happens in Postgres via the
  // get_earnings_summary RPC instead of pulling every lesson/invoice a coach
  // has ever created to the client and reducing them here — see
  // scripts/add_earnings_summary_rpc.sql. Own query key (not the shared
  // ["lessons"/"invoices", coachId] used elsewhere), so it can't go stale
  // relative to, or interfere with, other pages' caches.
  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ["earnings-summary", coachId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_earnings_summary", { p_coach_id: coachId });
      if (error) throw error;
      return data as {
        thisMonth: { revenue: number; count: number };
        ytd: { revenue: number; count: number; monthsWithRevenue: number };
        allTime: { revenue: number; paidCount: number };
        unpaidLessons: { total: number; count: number };
        unpaidInvoices: { total: number; count: number };
        monthly: { key: string; revenue: number; count: number }[];
        topStudents: { name: string; revenue: number; count: number }[];
        byType: { type: string; amount: number }[];
      };
    },
    enabled: !!coachId,
  });

  // The month's lessons, the same query (and cache) as the Lessons page.
  const { data: weekMonthLessons, isLoading: weeksLoading } = useQuery({
    ...lessonMonthQuery(coachId, weekMonth),
    enabled: !!coachId,
  });

  // How far back the Year to Date arrows go: the year of the first lesson.
  const { data: firstLessonDate } = useQuery({
    queryKey: ["earnings-first-lesson", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("lessons")
        .select("lesson_date")
        .eq("coach_id", coachId!)
        .order("lesson_date", { ascending: true })
        .limit(1);
      if (error) throw error;
      return (data?.[0]?.lesson_date as string | undefined) ?? null;
    },
    enabled: !!coachId,
  });
  const years = yearRange(firstLessonDate, currentYear);

  // An earlier year's totals, added up from that year's lessons (the RPC
  // only covers this year). Own key: it selects only these three columns.
  const pastYear = ytdYear < currentYear;
  const { data: pastYearTotals, isLoading: pastYearLoading } = useQuery({
    queryKey: ["earnings-year", coachId, ytdYear],
    queryFn: async () => {
      const rows = await fetchAllRows<YearLesson>((from, to) =>
        supabase
          .from("lessons")
          .select("lesson_date, rate, billing_status")
          .eq("coach_id", coachId!)
          .gte("lesson_date", `${ytdYear}-01-01`)
          .lt("lesson_date", `${ytdYear + 1}-01-01`)
          .order("lesson_date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      );
      return yearTotals(rows);
    },
    enabled: !!coachId && pastYear,
  });

  // Gate on the data actually being present, not just `isLoading` — react-query
  // reports `isLoading: false` while a query is still `enabled: false` (i.e.
  // before coachId resolves), which would otherwise let stats render as zero
  // before the real numbers arrive.
  const loading = identityLoading || !coachId || summaryLoading || summary === undefined;

  const now = new Date();

  // ── This month ──
  const thisMonthRevenue = summary?.thisMonth.revenue ?? 0;
  const thisMonthCount = summary?.thisMonth.count ?? 0;

  // avg weekly: divide by weeks elapsed this month (at least 1)
  const dayOfMonth = now.getDate();
  const weeksElapsed = Math.max(1, Math.ceil(dayOfMonth / 7));
  const thisMonthAvgWeekly = thisMonthRevenue / weeksElapsed;

  // ── YTD ──
  const ytdRevenue = summary?.ytd.revenue ?? 0;
  const ytdCount = summary?.ytd.count ?? 0;
  const monthsWithRevenue = summary?.ytd.monthsWithRevenue ?? 0;
  const ytdAvgMonthly = monthsWithRevenue > 0 ? ytdRevenue / monthsWithRevenue : 0;
  // What the Year to Date cards show: this year from the RPC, or an earlier year.
  const shownYear = pastYear
    ? { revenue: pastYearTotals?.revenue ?? 0, count: pastYearTotals?.count ?? 0, avg: pastYearTotals?.avgMonthly ?? 0 }
    : { revenue: ytdRevenue, count: ytdCount, avg: ytdAvgMonthly };

  // ── All time ──
  const allTimeRevenue = summary?.allTime.revenue ?? 0;
  const allTimePaidCount = summary?.allTime.paidCount ?? 0;

  // ── Outstanding ──
  const unpaidInvoiceTotal = summary?.unpaidInvoices.total ?? 0;
  const unpaidInvoiceCount = summary?.unpaidInvoices.count ?? 0;
  const unpaidLessonsTotal = summary?.unpaidLessons.total ?? 0;
  const unpaidLessonCount = summary?.unpaidLessons.count ?? 0;

  // ── Monthly chart (last 12 months) ──
  const monthlyData = (summary?.monthly ?? []).map((m) => {
    const [year, month] = m.key.split("-").map(Number);
    const d = new Date(year, month - 1, 1);
    const label = d.toLocaleDateString("en-US", { month: "short" });
    const fullLabel = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { key: m.key, label, fullLabel, revenue: m.revenue, count: m.count };
  });
  const maxRevenue = Math.max(...monthlyData.map(m => m.revenue), 1);

  const selectedMonthData = selectedMonth
    ? monthlyData.find(m => m.key === selectedMonth) ?? null
    : null;

  // ── Weeks of the chosen month ──
  const weeks = weeklyEarnings(weekMonth, weekMonthLessons ?? [], todayString);
  const maxWeek = Math.max(...weeks.map((w) => w.taught + w.scheduled), 1);
  const weekMonthTaught = weeks.reduce((sum, w) => sum + w.taught, 0);
  const weekMonthPaid = weeks.reduce((sum, w) => sum + w.paid, 0);
  const weekMonthScheduled = weeks.reduce((sum, w) => sum + w.scheduled, 0);
  const [weekYear, weekMonthNumber] = weekMonth.split("-").map(Number);
  const weekMonthLabel = new Date(weekYear, weekMonthNumber - 1, 1)
    .toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const lastWeekMonth = shiftMonth(currentMonth, 2);

  // ── Top students ──
  const topStudents = summary?.topStudents ?? [];

  // ── Revenue by type ──
  const typeEntries: [string, number][] = (summary?.byType ?? []).map(t => [t.type, t.amount]);
  const typeTotal = typeEntries.reduce((sum, [, v]) => sum + v, 0);
  const typeColors = ["#6366f1","#22c55e","#f59e0b","#3b82f6","#ec4899","#14b8a6"];

  // ── Insights ──
  const withRevenue = monthlyData.filter(m => m.revenue > 0);
  const bestMonth = withRevenue.length > 0 ? withRevenue.reduce((a, b) => a.revenue > b.revenue ? a : b) : null;
  const worstMonth = withRevenue.length > 1 ? withRevenue.reduce((a, b) => a.revenue < b.revenue ? a : b) : null;

  function fmt(n: number) {
    return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0 });
  }
  function fmtDec(n: number) {
    return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  if (loading) {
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
    <div className="ed-page">
      <div className="ed-header">
        <div className="ed-header-top">
          <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
            <FaArrowLeft />
          </button>
          <img src="/logo.png" alt="Billio" className="about-logo" />
        </div>
        <div className="ed-header-inner">
          <h1 className="ed-title">Earnings</h1>
          <p className="ed-subtitle">{now.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</p>
        </div>
      </div>

      <div className="ed-body">

        {/* ── This Month ── */}
        <div className="ed-section-label">This Month</div>
        <div className="ed-stat-grid">
          <div className="ed-stat-card ed-stat-green">
            <div className="ed-stat-icon" style={{ background: "#dcfce7", color: "#16a34a" }}>
              <FaFileInvoiceDollar />
            </div>
            <span>Revenue</span>
            <StatValue text={String(fmtDec(thisMonthRevenue))} />
            <p>paid {term.lowerPlural}</p>
          </div>
          <div className="ed-stat-card ed-stat-purple">
            <div className="ed-stat-icon" style={{ background: "#ede9fe", color: "var(--primary-purple)" }}>
              <FaCalendarAlt />
            </div>
            <span>{term.plural}</span>
            <StatValue text={String(thisMonthCount)} />
            <p>taught this month</p>
          </div>
          <div className="ed-stat-card ed-stat-blue">
            <div className="ed-stat-icon" style={{ background: "#dbeafe", color: "#2563eb" }}>
              <FaChartBar />
            </div>
            <span>Avg/Week</span>
            <StatValue text={String(fmt(thisMonthAvgWeekly))} />
            <p>per week</p>
          </div>
        </div>

        {/* ── Weeks of a month ── */}
        <div className="ed-section-label">
          <FaCalendarWeek style={{ marginRight: 6, fontSize: 12 }} />
          Weekly
        </div>
        <div className="ed-group-card ed-weeks" data-testid="weekly-earnings">
          <div className="ed-weeks-nav">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => setWeekMonth((m) => shiftMonth(m, -1))}
            >
              <FaChevronLeft />
            </button>
            <strong>{weekMonthLabel}</strong>
            <button
              type="button"
              aria-label="Next month"
              disabled={weekMonth >= lastWeekMonth}
              onClick={() => setWeekMonth((m) => shiftMonth(m, 1))}
            >
              <FaChevronRight />
            </button>
          </div>

          {weeksLoading ? (
            <div className="billio-mini-spinner" style={{ margin: "18px auto" }} />
          ) : (
            <>
              {weeks.map((w) => {
                const unpaid = Math.max(0, w.taught - w.paid);
                const nothing = w.taughtCount === 0 && w.scheduledCount === 0;
                return (
                  <div key={w.from} className={`ed-week-row${w.isCurrent ? " current" : ""}${w.isFuture ? " future" : ""}`}>
                    <div className="ed-name-amount-row">
                      <strong>
                        {w.label}
                        {w.isCurrent && <span className="ed-week-tag">This week</span>}
                      </strong>
                      <span>{w.isFuture ? (w.scheduled > 0 ? fmtDec(w.scheduled) : "—") : fmtDec(w.taught)}</span>
                    </div>
                    <div className="ed-week-track">
                      <div className="ed-week-paid" style={{ width: `${(w.paid / maxWeek) * 100}%` }} />
                      <div className="ed-week-unpaid" style={{ width: `${(unpaid / maxWeek) * 100}%` }} />
                      <div className="ed-week-scheduled" style={{ width: `${(w.scheduled / maxWeek) * 100}%` }} />
                    </div>
                    <p>
                      {nothing
                        ? w.isFuture ? "Nothing scheduled yet" : `No ${term.lowerPlural}`
                        : [
                            w.taughtCount > 0 && `${w.taughtCount} ${w.taughtCount === 1 ? term.lower : term.lowerPlural}`,
                            w.paid > 0 && `${fmtDec(w.paid)} paid`,
                            w.scheduledCount > 0 &&
                              (w.isFuture
                                ? `${w.scheduledCount} scheduled`
                                : `${w.scheduledCount} more scheduled (${fmtDec(w.scheduled)})`),
                          ].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                );
              })}

              <div className="ed-weeks-total">
                <span>{weekMonth > currentMonth ? "Scheduled this month" : weekMonth === currentMonth ? "Month so far" : "Month total"}</span>
                <strong>
                  {fmtDec(weekMonth > currentMonth ? weekMonthScheduled : weekMonthTaught)}
                  {weekMonth <= currentMonth && <small> ({fmtDec(weekMonthPaid)} paid)</small>}
                </strong>
              </div>

              <div className="ed-weeks-legend">
                <span><i className="ed-week-paid" /> Paid</span>
                <span><i className="ed-week-unpaid" /> Not paid yet</span>
                <span><i className="ed-week-scheduled" /> Scheduled</span>
              </div>
            </>
          )}
        </div>

        {/* ── YTD, with arrows to earlier years ── */}
        <div className="ed-section-label ed-year-label">
          <span>{pastYear ? `Full Year — ${ytdYear}` : `Year to Date — ${ytdYear}`}</span>
          <span className="ed-year-nav">
            <button
              type="button"
              aria-label="Previous year"
              disabled={ytdYear <= years.first}
              onClick={() => setYtdYear((y) => y - 1)}
            >
              <FaChevronLeft />
            </button>
            <button
              type="button"
              aria-label="Next year"
              disabled={ytdYear >= years.last}
              onClick={() => setYtdYear((y) => y + 1)}
            >
              <FaChevronRight />
            </button>
          </span>
        </div>
        {pastYear && pastYearLoading ? (
          <div className="billio-mini-spinner" style={{ margin: "18px auto" }} />
        ) : (
          <div className="ed-stat-grid" data-testid="year-earnings">
            <div className="ed-stat-card ed-stat-green">
              <div className="ed-stat-icon" style={{ background: "#dcfce7", color: "#16a34a" }}>
                <FaFileInvoiceDollar />
              </div>
              <span>Revenue</span>
              <StatValue text={String(fmtDec(shownYear.revenue))} />
              <p>{ytdYear}</p>
            </div>
            <div className="ed-stat-card ed-stat-purple">
              <div className="ed-stat-icon" style={{ background: "#ede9fe", color: "var(--primary-purple)" }}>
                <FaCalendarAlt />
              </div>
              <span>{term.plural}</span>
              <StatValue text={String(shownYear.count)} />
              <p>{pastYear ? `in ${ytdYear}` : "this year"}</p>
            </div>
            <div className="ed-stat-card ed-stat-blue">
              <div className="ed-stat-icon" style={{ background: "#dbeafe", color: "#2563eb" }}>
                <FaChartBar />
              </div>
              <span>Avg/Month</span>
              <StatValue text={String(fmt(shownYear.avg))} />
              <p>monthly avg</p>
            </div>
          </div>
        )}

        {/* ── Outstanding ── */}
        <div className="ed-section-label">Outstanding</div>
        <div className="ed-outstanding-row">
          <div className="ed-outstanding-card">
            <div className="ed-outstanding-icon" style={{ background: "#fff7ed", color: "#f59e0b" }}>
              <FaFileInvoiceDollar />
            </div>
            <div>
              <StatValue text={String(fmtDec(unpaidInvoiceTotal))} />
              <span>{unpaidInvoiceCount} unpaid {unpaidInvoiceCount === 1 ? "invoice" : "invoices"}</span>
            </div>
          </div>
          <div className="ed-outstanding-card">
            <div className="ed-outstanding-icon" style={{ background: "#fef2f2", color: "#ef4444" }}>
              <FaExclamationCircle />
            </div>
            <div>
              <StatValue text={String(fmtDec(unpaidLessonsTotal))} />
              <span>{unpaidLessonCount} unbilled {unpaidLessonCount === 1 ? term.lower : term.lowerPlural}</span>
            </div>
          </div>
        </div>

        {/* ── Monthly chart ── */}
        <div className="ed-section-label">
          <FaChartBar style={{ marginRight: 6, fontSize: 12 }} />
          Monthly Revenue
        </div>

        {/* Selected month detail */}
        {selectedMonthData && (
          <div className="ed-month-detail">
            <div className="ed-month-detail-header">
              <span>{selectedMonthData.fullLabel}</span>
              <button type="button" onClick={() => setSelectedMonth(null)}>×</button>
            </div>
            <div className="ed-month-detail-stats">
              <div>
                <span>Revenue</span>
                <strong>{fmtDec(selectedMonthData.revenue)}</strong>
              </div>
              <div>
                <span>{term.plural}</span>
                <strong>{selectedMonthData.count}</strong>
              </div>
              <div>
                <span>Avg/week</span>
                <strong>{fmt(selectedMonthData.revenue / 4)}</strong>
              </div>
            </div>
          </div>
        )}

        <div className="ed-chart-card">
          <div className="ed-bar-chart">
            {monthlyData.map((m) => {
              const heightPct = maxRevenue > 0 ? (m.revenue / maxRevenue) * 100 : 0;
              const isCurrent = m.key === now.toLocaleDateString("en-CA").slice(0, 7);
              const isSelected = m.key === selectedMonth;
              return (
                <button key={m.key} type="button" className="ed-bar-col"
                  onClick={() => {
                    setSelectedMonth(isSelected ? null : m.key);
                    if (!isSelected) setWeekMonth(m.key);
                  }}>
                  <div className="ed-bar-track">
                    <div className={`ed-bar-fill${isCurrent ? " current" : ""}${isSelected ? " selected" : ""}`}
                      style={{ height: `${Math.max(heightPct, m.revenue > 0 ? 3 : 0)}%` }} />
                  </div>
                  <span className={`ed-bar-label${isCurrent ? " current" : ""}${isSelected ? " selected" : ""}`}>
                    {m.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Top students ── */}
        {topStudents.length > 0 && (
          <>
            <div className="ed-section-label">
              <FaTrophy style={{ marginRight: 6, fontSize: 12 }} />
              Top Students
            </div>
            <div className="ed-group-card">
              {topStudents.map((s, i) => {
                const pct = topStudents[0].revenue > 0 ? (s.revenue / topStudents[0].revenue) * 100 : 0;
                const medals = ["🥇","🥈","🥉","4️⃣","5️⃣"];
                return (
                  <div key={s.name} className="ed-student-row">
                    <span className="ed-rank">{medals[i]}</span>
                    <div className="ed-student-info">
                      <div className="ed-name-amount-row">
                        <strong>{s.name}</strong>
                        <span>{fmtDec(s.revenue)}</span>
                      </div>
                      <div className="ed-bar-track-thin">
                        <div className="ed-bar-fill-thin" style={{ width: `${pct}%` }} />
                      </div>
                      <p>{s.count} {s.count === 1 ? term.lower : term.lowerPlural}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ── Revenue by type ── */}
        {typeEntries.length > 0 && (
          <>
            <div className="ed-section-label">Revenue by Type</div>
            <div className="ed-group-card">
              {typeEntries.map(([type, amount], i) => {
                const pct = typeTotal > 0 ? (amount / typeTotal) * 100 : 0;
                const color = typeColors[i % typeColors.length];
                return (
                  <div key={type} className="ed-type-row">
                    <div className="ed-type-dot" style={{ background: color }} />
                    <div className="ed-student-info">
                      <div className="ed-name-amount-row">
                        <strong style={{ textTransform: "capitalize" }}>{type}</strong>
                        <span>{fmtDec(amount)}</span>
                      </div>
                      <div className="ed-bar-track-thin">
                        <div className="ed-bar-fill-thin" style={{ width: `${pct}%`, background: color }} />
                      </div>
                      <p>{pct.toFixed(0)}% of revenue</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ── Insights ── */}
        <div className="ed-section-label">Insights</div>
        <div className="ed-insights-grid">
          <div className="ed-insight-card">
            <span>All-time Revenue</span>
            <strong>{fmtDec(allTimeRevenue)}</strong>
            <p>{allTimePaidCount} paid lessons total</p>
          </div>
          <div className="ed-insight-card">
            <span>{now.getFullYear()} Revenue</span>
            <strong>{fmtDec(ytdRevenue)}</strong>
            <p>{ytdCount} lessons this year</p>
          </div>
          {bestMonth && (
            <div className="ed-insight-card ed-insight-green">
              <span>Best Month</span>
              <strong>{bestMonth.label}</strong>
              <p>{fmtDec(bestMonth.revenue)}</p>
            </div>
          )}
          {worstMonth && worstMonth.key !== bestMonth?.key && (
            <div className="ed-insight-card ed-insight-orange">
              <span>Slowest Month</span>
              <strong>{worstMonth.label}</strong>
              <p>{fmtDec(worstMonth.revenue)}</p>
            </div>
          )}
        </div>

        {/* ── Export ── */}
        <div className="ed-section-label">Your records</div>
        <button type="button" className="ed-export-entry" onClick={() => setShowExport(true)}>
          <span className="ed-export-entry-icon" aria-hidden="true"><FaFileCsv /></span>
          <span>
            <strong>Export to spreadsheet</strong>
            <small>Download your {term.lowerPlural} and earnings for any period as a CSV</small>
          </span>
        </button>

        <div style={{ height: 20 }} />
      </div>

      {showExport && coachId && (
        <ExportRecordsDialog coachId={coachId} term={term} onClose={() => setShowExport(false)} />
      )}

      <nav className="bottom-nav">
        <div className="nav-item" onClick={() => navigate("/dashboard")}><FaHome /><span>Dashboard</span></div>
        <div className="nav-item" onClick={() => navigate("/lessons")}><FaCalendarAlt /><span>{term.plural}</span></div>
        <div className="nav-item" onClick={() => navigate("/students")}><FaUsers /><span>Students</span></div>
        <div className="nav-item" onClick={() => navigate("/invoices")}><FaFileInvoiceDollar /><span>Invoices</span></div>
        <div className="nav-item" onClick={() => navigate("/more")}><FaEllipsisH /><span>More</span></div>
      </nav>
    </div>
  );
}

/** A stat card's number, on one line; long amounts shrink to fit (see the CSS). */
function StatValue({ text }: { text: string }) {
  return <strong style={{ "--chars": text.length } as React.CSSProperties}>{text}</strong>;
}
