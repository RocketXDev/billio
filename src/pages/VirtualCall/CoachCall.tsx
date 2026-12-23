import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DisconnectReason, Track } from "livekit-client";
import { useParticipants } from "@livekit/components-react";
import { FaMicrophoneSlash, FaTimes, FaUserMinus, FaUsers } from "react-icons/fa";
import VirtualCall from "../../components/VirtualCall/VirtualCall";
import { useCallSignals } from "../../components/VirtualCall/callSignalsContext";
import { CallsSupportGate } from "../../lib/callSupport";
import { haptic } from "../../lib/native";
import { confirmDialog, showError, showWarning } from "../../lib/notify";
import { supabase } from "../../lib/supabaseClient";
import {
  answerLobby,
  callParticipantsKey,
  endCall,
  fetchCallParticipants,
  muteInCall,
  removeFromCall,
  startCall,
  type CallParticipant,
  type EndReason,
  type StartedCall,
} from "../../lib/virtualLessons";

// The coach's side of a virtual lesson: starts (or rejoins) the call in a room,
// shows who's waiting in the lobby, lets the coach mute or remove people,
// counts down to the time limit, and ends the call for everyone.

const WARN_AT_SECONDS = 5 * 60;
const SHOW_TIMER_AT_SECONDS = 15 * 60;

type State =
  | { kind: "starting" }
  | { kind: "error"; message: string }
  | { kind: "call"; call: StartedCall; deadline: number }
  | { kind: "dropped" }
  | { kind: "ending" };

function formatClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

// Counts down to the deadline; warns 5 minutes before, and calls onTimeUp at 0.
// The clock is read in the timer, not while drawing.
function Countdown({ deadline, onTimeUp }: { deadline: number; onTimeUp: () => void }) {
  const [left, setLeft] = useState<number | null>(null);
  const onTimeUpRef = useRef(onTimeUp);
  useEffect(() => {
    onTimeUpRef.current = onTimeUp;
  }, [onTimeUp]);
  useEffect(() => {
    let warned = false;
    let fired = false;
    const tick = () => {
      const seconds = (deadline - Date.now()) / 1000;
      setLeft(seconds);
      if (seconds <= WARN_AT_SECONDS && !warned) {
        warned = true;
        haptic("warning");
        const mins = Math.max(1, Math.ceil(seconds / 60));
        showWarning(`This call ends in ${mins} minute${mins === 1 ? "" : "s"}.`, `${mins} minute${mins === 1 ? "" : "s"} left`);
      }
      if (seconds <= 0 && !fired) {
        fired = true;
        onTimeUpRef.current();
      }
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  if (left === null || left > SHOW_TIMER_AT_SECONDS) return null;
  return <span className={`vc-timer${left <= WARN_AT_SECONDS ? " warn" : ""}`}>{formatClock(left)} left</span>;
}

const ALONE_LIMIT_SECONDS = 10 * 60;

// Once a student has been in the call and everyone else has left, the call
// ends after 10 minutes unless someone comes back.
function AloneWatcher({ onEmpty }: { onEmpty: () => void }) {
  const participants = useParticipants();
  const others = participants.filter((p) => !p.isLocal).length;
  const othersRef = useRef(others);
  const onEmptyRef = useRef(onEmpty);
  useEffect(() => {
    othersRef.current = others;
    onEmptyRef.current = onEmpty;
  }, [others, onEmpty]);
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    let hadStudent = false;
    let aloneSince: number | null = null;
    let fired = false;
    const timer = window.setInterval(() => {
      if (othersRef.current > 0) {
        hadStudent = true;
        aloneSince = null;
        setLeft(null);
        return;
      }
      if (!hadStudent) return;
      aloneSince ??= Date.now();
      const seconds = ALONE_LIMIT_SECONDS - (Date.now() - aloneSince) / 1000;
      setLeft(seconds);
      if (seconds <= 0 && !fired) {
        fired = true;
        onEmptyRef.current();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (left === null) return null;
  return (
    <div className="vc-lobby" role="status">
      <div className="vc-lobby-row">
        <span>Everyone has left. The call ends in <strong>{formatClock(left)}</strong> unless someone rejoins.</span>
      </div>
    </div>
  );
}

function LobbyBanner({ waiting, onAnswer }: { waiting: CallParticipant[]; onAnswer: (p: CallParticipant, admit: boolean) => void }) {
  if (!waiting.length) return null;
  return (
    <div className="vc-lobby" role="status">
      {waiting.map((p) => (
        <div key={p.id} className="vc-lobby-row">
          <span>
            <strong>{p.display_name}</strong> wants to join
          </span>
          <span className="vc-lobby-actions">
            <button type="button" className="vc-btn" onClick={() => onAnswer(p, false)}>Deny</button>
            <button type="button" className="vc-btn vc-btn-primary" onClick={() => onAnswer(p, true)}>Admit</button>
          </span>
        </div>
      ))}
    </div>
  );
}

// Inside the call: LiveKit knows who's connected and their microphones.
function PeoplePanel({ rows, onClose }: { rows: CallParticipant[]; onClose: () => void }) {
  const participants = useParticipants();
  const hands = useCallSignals()?.hands;
  const remote = participants.filter((p) => !p.isLocal);

  async function mute(row: CallParticipant | undefined, trackSid: string | undefined) {
    if (!row || !trackSid) return;
    try {
      await muteInCall(row.id, trackSid);
    } catch (error) {
      showError("mute them", error);
    }
  }

  async function remove(row: CallParticipant | undefined, name: string) {
    if (!row) return;
    const ok = await confirmDialog({
      title: `Remove ${name}?`,
      message: "They'll leave the call and have to ask to join again.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeFromCall(row.id);
    } catch (error) {
      showError("remove them", error);
    }
  }

  return (
    <aside className="vc-side" aria-label="People in the call">
      <div className="vc-side-head">
        <span>In the call ({remote.length + 1})</span>
        <button type="button" className="vc-btn" onClick={onClose} aria-label="Close"><FaTimes /></button>
      </div>
      <div className="vc-person">
        <span className="vc-person-name"><strong>You</strong><small>Host</small></span>
      </div>
      {remote.map((p) => {
        const row = rows.find((r) => r.identity === p.identity);
        const mic = p.getTrackPublication(Track.Source.Microphone);
        const name = p.name || row?.display_name || "Guest";
        const micOn = !!mic && !mic.isMuted;
        return (
          <div key={p.identity} className="vc-person">
            <span className="vc-person-name">
              <strong>{hands?.has(p.identity) && <span aria-label="Hand raised">✋ </span>}{name}</strong>
              <small>{micOn ? "Microphone on" : "Muted"}</small>
            </span>
            <span className="vc-person-actions">
              <button type="button" className="vc-btn" disabled={!micOn || !row} onClick={() => mute(row, mic?.trackSid)} aria-label={`Mute ${name}`}>
                <FaMicrophoneSlash />
              </button>
              <button type="button" className="vc-btn" disabled={!row} onClick={() => remove(row, name)} aria-label={`Remove ${name}`}>
                <FaUserMinus />
              </button>
            </span>
          </div>
        );
      })}
      {remote.length === 0 && <p className="vc-prejoin-note">Students appear here once you admit them.</p>}
    </aside>
  );
}

export default function CoachCall() {
  return (
    <CallsSupportGate>
      <CoachCallScreen />
    </CallsSupportGate>
  );
}

function CoachCallScreen() {
  const { roomId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ kind: "starting" });
  const [peopleOpen, setPeopleOpen] = useState(false);
  const ending = useRef(false);

  // Starts (or rejoins) the call; state changes only once the server answers.
  const begin = useCallback(
    (isCancelled: () => boolean = () => false) =>
      startCall(roomId).then(
        (call) => {
          if (isCancelled()) return;
          ending.current = false;
          setState({ kind: "call", call, deadline: Date.now() + call.secondsLeft * 1000 });
        },
        (error) => {
          if (isCancelled()) return;
          setState({ kind: "error", message: error instanceof Error ? error.message : "Couldn't start the call." });
        },
      ),
    [roomId],
  );

  useEffect(() => {
    let cancelled = false;
    begin(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [begin]);

  function start() {
    setState({ kind: "starting" });
    begin();
  }

  const callId = state.kind === "call" ? state.call.callId : "";

  // Who's in the call and the lobby: live updates, plus a slow check in case a
  // live update is missed.
  const { data: rows = [] } = useQuery({
    queryKey: callParticipantsKey(callId),
    queryFn: () => fetchCallParticipants(callId),
    enabled: !!callId,
    refetchInterval: 5000,
  });
  useEffect(() => {
    if (!callId) return;
    const channel = supabase
      .channel(`virtual-call-${callId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "virtual_participants", filter: `call_id=eq.${callId}` },
        () => queryClient.invalidateQueries({ queryKey: callParticipantsKey(callId) }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [callId, queryClient]);

  const waiting = rows.filter((r) => r.status === "waiting" && !r.is_coach);
  const waitingCount = waiting.length;
  const lastWaiting = useRef(0);
  useEffect(() => {
    if (waitingCount > lastWaiting.current) haptic("light");
    lastWaiting.current = waitingCount;
  }, [waitingCount]);

  async function answer(p: CallParticipant, admit: boolean) {
    try {
      await answerLobby(p.id, admit);
      await queryClient.invalidateQueries({ queryKey: callParticipantsKey(callId) });
    } catch (error) {
      showError(admit ? "let them in" : "turn them away", error);
    }
  }

  const finish = useCallback(
    async (reason: EndReason) => {
      if (state.kind !== "call" || ending.current) return;
      ending.current = true;
      const endedCallId = state.call.callId;
      setState({ kind: "ending" });
      try {
        await endCall(endedCallId, reason);
      } catch (error) {
        showError("end the call", error);
      }
      queryClient.invalidateQueries({ queryKey: ["virtual-lessons"] });
      navigate("/virtual-lessons", { replace: true, state: { endedCallId } });
    },
    [state, navigate, queryClient],
  );

  async function confirmEnd() {
    const ok = await confirmDialog({
      title: "End the lesson for everyone?",
      message: "Everyone leaves the call.",
      confirmLabel: "End lesson",
      destructive: true,
    });
    if (ok) finish("ended_by_coach");
  }

  const onEmpty = useCallback(() => {
    showWarning("Everyone left more than 10 minutes ago.", "The call has ended");
    finish("everyone_left");
  }, [finish]);

  const onTimeUp = useCallback(() => {
    if (state.kind !== "call") return;
    const outOfHours = state.call.limit === "hours";
    showWarning(
      outOfHours ? "You've used your virtual lesson hours for this month." : "Calls can last up to 3 hours.",
      "The call has ended",
    );
    finish(outOfHours ? "out_of_hours" : "time_limit");
  }, [state, finish]);

  function onDisconnected(reason?: DisconnectReason) {
    if (ending.current) return;
    // The call was ended on the server (limit reached, or ended elsewhere).
    if (reason === DisconnectReason.ROOM_DELETED) {
      const endedCallId = state.kind === "call" ? state.call.callId : undefined;
      queryClient.invalidateQueries({ queryKey: ["virtual-lessons"] });
      navigate("/virtual-lessons", { replace: true, state: { endedCallId } });
      return;
    }
    setState({ kind: "dropped" });
  }

  if (state.kind === "call") {
    const { call } = state;
    return (
      <VirtualCall
        serverUrl={call.url}
        token={call.token}
        title={call.room.kind === "personal" ? "Your room" : call.room.title || "Virtual lesson"}
        isCoach
        onDisconnected={onDisconnected}
        top={
          <>
            <Countdown deadline={state.deadline} onTimeUp={onTimeUp} />
            <button type="button" className="vc-btn" onClick={() => setPeopleOpen((open) => !open)} aria-pressed={peopleOpen} aria-label="People">
              <FaUsers /> <span className="vc-btn-label">People</span>
              {waitingCount > 0 && <span className="vc-badge">{waitingCount}</span>}
            </button>
            <button type="button" className="vc-btn vc-btn-danger" onClick={confirmEnd}>End</button>
          </>
        }
        banner={
          <>
            <AloneWatcher onEmpty={onEmpty} />
            <LobbyBanner waiting={waiting} onAnswer={answer} />
          </>
        }
        side={peopleOpen ? <PeoplePanel rows={rows} onClose={() => setPeopleOpen(false)} /> : null}
      />
    );
  }

  return (
    <div className="vc-scope vc-screen" data-lk-theme="default">
      <img src="/logo-white.png" alt="Billio" className="vc-screen-logo" />
      <div className="vc-card">
        {(state.kind === "starting" || state.kind === "ending") && (
          <>
            <div className="vc-spinner" />
            <h1>{state.kind === "starting" ? "Starting your call…" : "Ending the call…"}</h1>
            {state.kind === "starting" && <p>Your browser may ask to use your camera and microphone.</p>}
          </>
        )}
        {state.kind === "error" && (
          <>
            <h1>Couldn't start the call</h1>
            <p>{state.message}</p>
            <div className="vc-card-actions">
              <button type="button" className="vc-btn" onClick={() => navigate("/virtual-lessons")}>Back</button>
              <button type="button" className="vc-btn vc-btn-primary" onClick={start}>Try again</button>
            </div>
          </>
        )}
        {state.kind === "dropped" && (
          <>
            <h1>You've been disconnected</h1>
            <p>The call is still on for your students. Rejoin to continue.</p>
            <div className="vc-card-actions">
              <button type="button" className="vc-btn" onClick={() => navigate("/virtual-lessons")}>Back</button>
              <button type="button" className="vc-btn vc-btn-primary" onClick={start}>Rejoin</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
