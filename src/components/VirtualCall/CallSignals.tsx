// Raise hand and emoji reactions in a virtual lesson. Both travel as small
// LiveKit data messages between the people in the call: nothing is stored and
// the server isn't involved (tokens already allow data, used by the chat).
//
// - Reactions float up from the bottom corner with the sender's name.
// - A raised hand shows in a strip under the top bar for everyone, and in the
//   coach's People panel. The person lowers it, or the coach does. Someone who
//   joins later is told about hands already up (each raiser repeats it).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FaHandPaper, FaRegSmile, FaTimes } from "react-icons/fa";
import { RoomEvent, type Participant } from "livekit-client";
import { useDataChannel, useLocalParticipant, useRoomContext } from "@livekit/components-react";

const TOPIC = "billio-signals";
import { SignalsContext, useCallSignals, type Floating, type Signals } from "./callSignalsContext";

const REACTIONS = ["👍", "👏", "❤️", "😂", "🎉", "🔥"] as const;
const REACTION_MS = 3500;
const MAX_FLOATING = 12;

type Message =
  | { kind: "reaction"; emoji: string }
  // `identity` set: the coach lowering someone else's hand.
  | { kind: "hand"; raised: boolean; identity?: string };

const isCoachIdentity = (identity?: string) => !!identity && identity.startsWith("coach-");
const nameOf = (p?: Participant) => p?.name || (isCoachIdentity(p?.identity) ? "Coach" : "Guest");

function decode(payload: Uint8Array): Message | null {
  try {
    const msg = JSON.parse(new TextDecoder().decode(payload));
    if (msg?.kind === "reaction" && (REACTIONS as readonly string[]).includes(msg.emoji)) return { kind: "reaction", emoji: msg.emoji };
    if (msg?.kind === "hand" && typeof msg.raised === "boolean") {
      return { kind: "hand", raised: msg.raised, identity: typeof msg.identity === "string" ? msg.identity : undefined };
    }
  } catch {
    // Not ours: ignore.
  }
  return null;
}

export function CallSignalsProvider({ children }: { children: ReactNode }) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const isCoach = isCoachIdentity(localParticipant.identity);
  const [hands, setHands] = useState<Map<string, string>>(new Map());
  const [floating, setFloating] = useState<Floating[]>([]);
  const nextId = useRef(0);
  const lastReaction = useRef(0);
  const myHandUp = hands.has(localParticipant.identity);

  const float = useCallback((emoji: string, name: string) => {
    const id = ++nextId.current;
    setFloating((prev) => [...prev.slice(-(MAX_FLOATING - 1)), { id, emoji, name }]);
    window.setTimeout(() => setFloating((prev) => prev.filter((f) => f.id !== id)), REACTION_MS);
  }, []);

  const setHand = useCallback((identity: string, name: string, raised: boolean) => {
    setHands((prev) => {
      if (raised === prev.has(identity)) return prev;
      const next = new Map(prev);
      if (raised) next.set(identity, name);
      else next.delete(identity);
      return next;
    });
  }, []);

  // A stable handler: LiveKit rebuilds its message listener whenever this
  // function changes, which could drop a message arriving in between.
  const onMessage = useCallback(
    (msg: { payload: Uint8Array; from?: Participant }) => {
      const message = decode(msg.payload);
      const from = msg.from;
      if (!message || !from) return;
      if (message.kind === "reaction") {
        float(message.emoji, nameOf(from));
        return;
      }
      // Only the coach may change someone else's hand.
      const target = message.identity && message.identity !== from.identity ? message.identity : from.identity;
      if (target !== from.identity && !isCoachIdentity(from.identity)) return;
      const name = target === from.identity
        ? nameOf(from)
        : nameOf(room.remoteParticipants.get(target) ?? (target === localParticipant.identity ? localParticipant : undefined));
      setHand(target, name, message.raised);
    },
    [float, setHand, room, localParticipant],
  );
  const { send } = useDataChannel(TOPIC, onMessage);

  const broadcast = useCallback(
    (message: Message) => {
      try {
        send(new TextEncoder().encode(JSON.stringify(message)), { reliable: true }).catch(() => {
          // Not connected yet / dropped: the next action tries again.
        });
      } catch {
        // Same: never let a reaction break the call screen.
      }
    },
    [send],
  );

  const react = useCallback(
    (emoji: string) => {
      const now = Date.now();
      if (now - lastReaction.current < 300) return;
      lastReaction.current = now;
      float(emoji, "You");
      broadcast({ kind: "reaction", emoji });
    },
    [broadcast, float],
  );

  const setMyHand = useCallback(
    (raised: boolean) => {
      setHand(localParticipant.identity, "You", raised);
      broadcast({ kind: "hand", raised });
    },
    [broadcast, localParticipant.identity, setHand],
  );

  const lowerHand = useCallback(
    (identity: string) => {
      if (identity === localParticipant.identity) return setMyHand(false);
      if (!isCoach) return;
      setHand(identity, "", false);
      broadcast({ kind: "hand", raised: false, identity });
    },
    [broadcast, isCoach, localParticipant.identity, setHand, setMyHand],
  );

  // Someone joins: repeat a raised hand so they see it. Someone leaves: their
  // hand goes down.
  const myHandRef = useRef(myHandUp);
  useEffect(() => {
    myHandRef.current = myHandUp;
  }, [myHandUp]);
  useEffect(() => {
    const joined = () => {
      if (myHandRef.current) broadcast({ kind: "hand", raised: true });
    };
    const left = (p: Participant) => setHand(p.identity, "", false);
    room.on(RoomEvent.ParticipantConnected, joined);
    room.on(RoomEvent.ParticipantDisconnected, left);
    return () => {
      room.off(RoomEvent.ParticipantConnected, joined);
      room.off(RoomEvent.ParticipantDisconnected, left);
    };
  }, [room, broadcast, setHand]);

  const value = useMemo<Signals>(
    () => ({ hands, myHandUp, isCoach, floating, react, setMyHand, lowerHand }),
    [hands, myHandUp, isCoach, floating, react, setMyHand, lowerHand],
  );
  return <SignalsContext.Provider value={value}>{children}</SignalsContext.Provider>;
}

/** Top-bar button: a row of emoji and Raise hand. */
export function ReactionsButton() {
  const signals = useCallSignals();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!signals) return null;
  return (
    <div className="vc-react-wrap" ref={wrap}>
      <button
        type="button"
        className={`vc-btn${signals.myHandUp ? " vc-btn-on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Reactions"
      >
        {signals.myHandUp ? <FaHandPaper /> : <FaRegSmile />}
        <span className="vc-btn-label">React</span>
      </button>
      {open && (
        <div className="vc-react-menu" role="menu">
          <div className="vc-react-emojis">
            {REACTIONS.map((emoji) => (
              <button key={emoji} type="button" role="menuitem" className="vc-react-emoji" onClick={() => signals.react(emoji)} aria-label={`React ${emoji}`}>
                {emoji}
              </button>
            ))}
          </div>
          <button
            type="button"
            role="menuitem"
            className="vc-react-hand"
            onClick={() => {
              signals.setMyHand(!signals.myHandUp);
              setOpen(false);
            }}
          >
            <FaHandPaper /> {signals.myHandUp ? "Lower hand" : "Raise hand"}
          </button>
        </div>
      )}
    </div>
  );
}

/** Under the top bar: whose hands are up. */
export function HandsBar() {
  const signals = useCallSignals();
  const { localParticipant } = useLocalParticipant();
  if (!signals || signals.hands.size === 0) return null;
  return (
    <div className="vc-hands" aria-live="polite">
      {[...signals.hands].map(([identity, name]) => {
        const mine = identity === localParticipant.identity;
        const canLower = mine || signals.isCoach;
        return (
          <span key={identity} className="vc-hand">
            <span aria-hidden="true">✋</span> {mine ? "You" : name}
            {canLower && (
              <button type="button" onClick={() => signals.lowerHand(identity)} aria-label={mine ? "Lower your hand" : `Lower ${name}'s hand`}>
                <FaTimes />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** Emoji floating up from the bottom corner. */
export function ReactionsOverlay() {
  const signals = useCallSignals();
  if (!signals || signals.floating.length === 0) return null;
  return (
    <div className="vc-reactions" aria-hidden="true">
      {signals.floating.map((f, i) => (
        <div key={f.id} className="vc-reaction" style={{ left: `${(i % 4) * 14}px` }}>
          <span className="vc-reaction-emoji">{f.emoji}</span>
          <span className="vc-reaction-name">{f.name}</span>
        </div>
      ))}
    </div>
  );
}
