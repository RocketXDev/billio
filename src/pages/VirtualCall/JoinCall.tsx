import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { DisconnectReason } from "livekit-client";
import { PreJoin, type LocalUserChoices } from "@livekit/components-react";
import VirtualCall, { type CallMedia } from "../../components/VirtualCall/VirtualCall";
import { CallsSupportGate } from "../../lib/callSupport";
import {
  normalizeRoomCode,
  virtualJoin,
  VirtualError,
  type GuestPass,
  type GuestPoll,
  type RoomLookup,
} from "../../lib/virtualLessons";

// Students' side of a virtual lesson: mybillioapp.com/join/CODE (or /join to
// type the code). No account: they type their name, check their camera and
// microphone, and wait in the lobby until the coach lets them in. If the coach
// hasn't started yet, they wait here and join the lobby as soon as it starts.
//
// The browser keeps its lobby pass for this tab (sessionStorage), so a refresh
// or a dropped connection doesn't send them back to the end of the line.

type Stage =
  | "loading"
  | "not_found"
  | "prejoin"
  | "not_started"
  | "waiting"
  | "denied"
  | "full"
  | "call"
  | "left"
  | "removed"
  | "ended"
  | "dropped";

type SavedPass = { participantId: string; guestKey: string; name: string };

const passKey = (code: string) => `billio-join-${code}`;

function loadPass(code: string): SavedPass | null {
  try {
    const raw = sessionStorage.getItem(passKey(code));
    return raw ? (JSON.parse(raw) as SavedPass) : null;
  } catch {
    return null;
  }
}

function savePass(code: string, pass: SavedPass) {
  try {
    sessionStorage.setItem(passKey(code), JSON.stringify(pass));
  } catch {
    // Storage blocked: works until the page is refreshed.
  }
}

function forgetPass(code: string) {
  try {
    sessionStorage.removeItem(passKey(code));
  } catch {
    // Nothing to do.
  }
}

function EnterCode() {
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const code = normalizeRoomCode(value);
  return (
    <div className="vc-card">
      <h1>Join a virtual lesson</h1>
      <p>Enter the 6-character code your coach sent you.</p>
      <form
        className="vc-code-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length === 6) navigate(`/join/${code}`);
        }}
      >
        <input
          className="vc-code-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="ABC-123"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          maxLength={8}
          aria-label="Lesson code"
        />
        <button type="submit" className="vc-btn vc-btn-primary" disabled={code.length !== 6}>Join</button>
      </form>
    </div>
  );
}

export default function JoinCall() {
  return (
    <CallsSupportGate>
      <JoinCallScreen />
    </CallsSupportGate>
  );
}

function JoinCallScreen() {
  const { code: rawCode = "" } = useParams();
  const code = normalizeRoomCode(rawCode);
  const [stage, setStage] = useState<Stage>("loading");
  const [room, setRoom] = useState<RoomLookup | null>(null);
  const [call, setCall] = useState<{ url: string; token: string } | null>(null);
  const [media, setMedia] = useState<CallMedia>({ audio: true, video: true });
  const [problem, setProblem] = useState("");
  const [initialName] = useState(() => loadPass(code)?.name ?? "");
  const nameRef = useRef(initialName);

  // ── Find the room ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    virtualJoin<RoomLookup>({ action: "lookup", code })
      .then((found) => {
        if (cancelled) return;
        setRoom(found);
        // Already asked from this tab (refresh, or coming back): keep their place.
        setStage(loadPass(code) ? "waiting" : "prejoin");
      })
      .catch(() => !cancelled && setStage("not_found"));
    return () => {
      cancelled = true;
    };
  }, [code]);

  // ── Ask to join (lobby) ──────────────────────────────────────────────────
  async function ask(name: string) {
    {
      const saved = loadPass(code);
      setProblem("");
      try {
        const pass = await virtualJoin<GuestPass>({
          action: "request",
          code,
          name,
          participantId: saved?.participantId,
          guestKey: saved?.guestKey,
        });
        savePass(code, { participantId: pass.participantId, guestKey: pass.guestKey, name });
        setStage("waiting");
      } catch (error) {
        const reason = error instanceof VirtualError ? error.code : undefined;
        if (reason === "not_started") setStage("not_started");
        else if (reason === "denied") setStage("denied");
        else if (reason === "full") setStage("full");
        else if (reason === "not_found") setStage("not_found");
        else {
          setProblem(error instanceof Error ? error.message : "Something went wrong. Try again.");
          setStage("prejoin");
        }
      }
    }
  }
  // Effects below call the latest ask() without re-running when it changes.
  const askRef = useRef(ask);
  useEffect(() => {
    askRef.current = ask;
  });

  function onPreJoin(choices: LocalUserChoices) {
    const name = choices.username.trim();
    nameRef.current = name;
    setMedia({
      audio: choices.audioEnabled ? { deviceId: choices.audioDeviceId || undefined } : false,
      video: choices.videoEnabled ? { deviceId: choices.videoDeviceId || undefined } : false,
    });
    ask(name);
  }

  // ── The coach hasn't started: check every few seconds, then join the lobby.
  useEffect(() => {
    if (stage !== "not_started") return;
    const timer = window.setInterval(async () => {
      try {
        const found = await virtualJoin<RoomLookup>({ action: "lookup", code });
        setRoom(found);
        if (found.live) askRef.current(nameRef.current);
      } catch {
        // Try again on the next tick.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [stage, code]);

  // ── Waiting in the lobby: check until the coach answers ──────────────────
  useEffect(() => {
    if (stage !== "waiting") return;
    let stopped = false;
    async function check() {
      const saved = loadPass(code);
      if (!saved) {
        setStage("prejoin");
        return;
      }
      try {
        const result = await virtualJoin<GuestPoll>({ action: "poll", participantId: saved.participantId, guestKey: saved.guestKey });
        if (stopped) return;
        if (result.status === "admitted" && result.url && result.token) {
          setCall({ url: result.url, token: result.token });
          setStage("call");
        } else if (result.status === "denied") {
          setStage("denied");
        } else if (result.status === "ended") {
          setStage("ended");
        } else if (result.status === "left") {
          // From an earlier call in the same room: ask again.
          askRef.current(saved.name);
        }
      } catch (error) {
        if (error instanceof VirtualError && error.code === "not_found") {
          forgetPass(code);
          setStage("prejoin");
        }
      }
    }
    check();
    const timer = window.setInterval(check, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [stage, code]);

  async function cancelWaiting() {
    const saved = loadPass(code);
    if (saved) await virtualJoin({ action: "cancel", participantId: saved.participantId, guestKey: saved.guestKey }).catch(() => undefined);
    setStage("prejoin");
  }

  function onDisconnected(reason?: DisconnectReason) {
    setCall(null);
    if (reason === DisconnectReason.CLIENT_INITIATED) setStage("left");
    else if (reason === DisconnectReason.ROOM_DELETED) setStage("ended");
    else if (reason === DisconnectReason.PARTICIPANT_REMOVED) setStage("removed");
    else setStage("dropped");
  }

  if (stage === "call" && call) {
    return (
      <VirtualCall
        serverUrl={call.url}
        token={call.token}
        title={room?.title || `${room?.coachName ?? "Your coach"}'s lesson`}
        isCoach={false}
        media={media}
        onDisconnected={onDisconnected}
      />
    );
  }

  const coachName = room?.coachName ?? "your coach";
  const heading = room?.title ? room.title : `${coachName}'s virtual lesson`;

  return (
    <div className="vc-scope vc-screen" data-lk-theme="default">
      <img src="/logo-white.png" alt="Billio" className="vc-screen-logo" />

      {!code && <EnterCode />}

      {code && stage === "loading" && <div className="vc-card"><div className="vc-spinner" /></div>}

      {code && stage === "not_found" && (
        <>
          <div className="vc-card">
            <h1>That code didn't work</h1>
            <p>Check the code with your coach, or enter it again below.</p>
          </div>
          <EnterCode />
        </>
      )}

      {stage === "prejoin" && (
        <div className="vc-card">
          <h1>{heading}</h1>
          <p className="vc-prejoin-note">
            {room?.live ? `${coachName} will let you in.` : `${coachName} hasn't started yet. You can get ready now.`}
          </p>
          {problem && <p>{problem}</p>}
          <PreJoin
            defaults={{ username: initialName, videoEnabled: true, audioEnabled: true }}
            onSubmit={onPreJoin}
            onValidate={(values) => values.username.trim().length > 0}
            joinLabel="Ask to join"
            userLabel="Your name"
            micLabel="Microphone"
            camLabel="Camera"
          />
        </div>
      )}

      {stage === "not_started" && (
        <div className="vc-card">
          <div className="vc-spinner" />
          <h1>Waiting for {coachName}</h1>
          <p>The lesson hasn't started yet. You'll join automatically when it does. Keep this page open.</p>
          <button type="button" className="vc-btn" onClick={() => setStage("prejoin")}>Back</button>
        </div>
      )}

      {stage === "waiting" && (
        <div className="vc-card">
          <div className="vc-spinner" />
          <h1>Waiting to be let in</h1>
          <p>{coachName} knows you're here and will let you in shortly.</p>
          <button type="button" className="vc-btn" onClick={cancelWaiting}>Cancel</button>
        </div>
      )}

      {stage === "denied" && (
        <div className="vc-card">
          <h1>You weren't let in</h1>
          <p>If you think this is a mistake, contact {coachName}.</p>
        </div>
      )}

      {stage === "full" && (
        <div className="vc-card">
          <h1>This lesson is full</h1>
          <p>A virtual lesson holds up to 10 people. Contact {coachName}.</p>
        </div>
      )}

      {stage === "removed" && (
        <div className="vc-card">
          <h1>You were removed from the lesson</h1>
          <p>If you think this is a mistake, contact {coachName}.</p>
        </div>
      )}

      {stage === "ended" && (
        <div className="vc-card">
          <h1>The lesson has ended</h1>
          <p>Thanks for joining. You can close this page.</p>
        </div>
      )}

      {(stage === "left" || stage === "dropped") && (
        <div className="vc-card">
          <h1>{stage === "left" ? "You left the lesson" : "You've been disconnected"}</h1>
          <p>
            {stage === "left"
              ? `To come back, ask to join again and ${coachName} will let you in.`
              : "Check your internet connection, then reconnect."}
          </p>
          <button
            type="button"
            className="vc-btn vc-btn-primary"
            onClick={() => (stage === "left" ? ask(nameRef.current || loadPass(code)?.name || "Guest") : setStage("waiting"))}
          >
            {stage === "left" ? "Ask to join again" : "Reconnect"}
          </button>
        </div>
      )}
    </div>
  );
}
