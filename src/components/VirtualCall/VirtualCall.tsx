import { useEffect, useRef, useState, type ReactNode } from "react";
import { keepScreenOn } from "../../lib/screenAwake";
import { FaSyncAlt, FaThLarge, FaUser } from "react-icons/fa";
import "@livekit/components-styles";
import "./VirtualCall.css";
import { AudioPresets, Track, type DisconnectReason, type LocalVideoTrack, type ScreenShareCaptureOptions, type TrackPublishOptions } from "livekit-client";
import {
  CarouselLayout,
  Chat,
  ChatIcon,
  ChatToggle,
  ConnectionStateToast,
  DisconnectButton,
  LeaveIcon,
  MediaDeviceMenu,
  TrackToggle,
  useLocalParticipantPermissions,
  usePersistentUserChoices,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  LayoutContextProvider,
  LiveKitRoom,
  ParticipantTile,
  RoomAudioRenderer,
  isTrackReference,
  useCreateLayoutContext,
  useLocalParticipant,
  useMediaDevices,
  usePinnedTracks,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import { showWarning } from "../../lib/notify";
import { CallSignalsProvider, HandsBar, ReactionsButton, ReactionsOverlay } from "./CallSignals";
import BlurToggle from "./BlurToggle";
import NoiseControl from "./NoiseControl";

// The video call screen for virtual lessons, shared by the coach
// (pages/VirtualCall/CoachCall) and students (pages/VirtualCall/JoinCall).
// LiveKit's own components draw the video grid, the controls and the chat;
// the pages add their extras through the slots below, rendered inside the
// call so they can use LiveKit's hooks (who's in the call, their tracks).
//
// Its stylesheet loads with this component (only on the call pages), not with
// the other pages' styles: everything in it is scoped to .vc-scope / .lk-*.

export type CallMedia = {
  audio: boolean | { deviceId?: string };
  video: boolean | { deviceId?: string };
};

type Props = {
  serverUrl: string;
  token: string;
  title: string;
  /** Coaches end the call from their own button; students get Leave. */
  isCoach: boolean;
  media?: CallMedia;
  onDisconnected: (reason?: DisconnectReason) => void;
  /** Top bar, right side (timer, people, end). */
  top?: ReactNode;
  /** Under the top bar (the coach's lobby requests). */
  banner?: ReactNode;
  /** Beside the video (the coach's people panel). */
  side?: ReactNode;
};

// 1:1 calls open in "speaker" view (the other person full screen, you in a
// corner), like FaceTime; the Grid button switches to side by side. The
// choice is remembered on this device.
type Layout = "speaker" | "grid";
const LAYOUT_KEY = "billio-call-layout";

function savedLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "speaker";
  } catch {
    return "speaker";
  }
}

const sameTrack = (a?: TrackReferenceOrPlaceholder, b?: TrackReferenceOrPlaceholder) =>
  !!a && !!b && a.participant.identity === b.participant.identity && a.source === b.source;

// How long this call has been on (since this device joined): "4:05", "1:02:30".
function CallTimer() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = String(seconds % 60).padStart(2, "0");
  return (
    <span className="vc-timer" aria-label="Call length">
      {h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`}
    </span>
  );
}

// Screen sharing with sound. The computer's sound comes with the screen when
// the browser allows it: Chrome on Windows (Entire Screen + "Also share system
// audio"), Chrome 141+ on macOS 14.2+, or any Chrome tab ("Also share tab
// audio"). Safari never shares sound. Voice clean-up (echo cancellation, noise
// suppression, volume levelling) is off and the sound is sent in music
// quality, so a song or a routine's music comes through as it is.
//
// The computer's sound also includes the call itself (everyone's voices), so
// people would hear themselves back a moment late. restrictOwnAudio (Chrome
// on Windows and Mac) takes Billio's own sound out of it. Where the browser
// can't do that, the whole computer's sound isn't offered; a Chrome tab's
// sound still is, since Billio's own tab can't be shared (selfBrowserSurface).
function canRemoveOwnSound() {
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() as (MediaTrackSupportedConstraints & { restrictOwnAudio?: boolean }) | undefined;
  return !!supported?.restrictOwnAudio;
}
function shareCapture(): ScreenShareCaptureOptions {
  const removeOwnSound = canRemoveOwnSound();
  return {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      ...(removeOwnSound ? { restrictOwnAudio: true } : {}),
    } as ScreenShareCaptureOptions["audio"],
    systemAudio: removeOwnSound ? "include" : "exclude",
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
  };
}
const SHARE_PUBLISH: TrackPublishOptions = { audioPreset: AudioPresets.musicHighQualityStereo, dtx: false, red: false };

const canShareScreen = () => typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

// The bottom bar: LiveKit's own buttons (same look as its ControlBar), with
// the screen share set up for sound as above.
function CallControls({ isCoach }: { isCoach: boolean }) {
  const permissions = useLocalParticipantPermissions();
  const { localParticipant } = useLocalParticipant();
  // Remembered for the next call, as LiveKit's own bar did.
  const { saveAudioInputEnabled, saveVideoInputEnabled, saveAudioInputDeviceId, saveVideoInputDeviceId } = usePersistentUserChoices();
  const [shareable] = useState(canShareScreen);
  const [silentShare, setSilentShare] = useState(false);
  const hintTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hintTimer.current), []);

  function onShareChange(enabled: boolean) {
    window.clearTimeout(hintTimer.current);
    if (!enabled) {
      setSilentShare(false);
      return;
    }
    // The sound track arrives with the screen if the browser shared any.
    hintTimer.current = window.setTimeout(() => {
      const hasSound = !!localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
      setSilentShare(!hasSound);
      if (!hasSound) hintTimer.current = window.setTimeout(() => setSilentShare(false), 15000);
    }, 1500);
  }

  const can = (source: Track.Source) =>
    !!permissions?.canPublish && (permissions.canPublishSources.length === 0 || permissions.canPublishSources.some((s) => String(s) === String(sourceNumber(source))));

  return (
    <>
      {silentShare && (
        <div className="vc-share-hint" role="status">
          {canRemoveOwnSound() ? (
            <span>
              Your screen is shared without sound. To include your computer's sound, stop and share again: pick
              <strong> Entire Screen</strong> and turn on <strong>Also share system audio</strong>, or pick a
              <strong> Chrome tab</strong> and turn on <strong>Also share tab audio</strong>. Safari can't share sound.
            </span>
          ) : (
            <span>
              Your screen is shared without sound. To share sound, play it in another <strong>Chrome tab</strong>, then
              stop and share again: pick that tab and turn on <strong>Also share tab audio</strong>. Safari can't share sound.
            </span>
          )}
          <button type="button" onClick={() => setSilentShare(false)} aria-label="Close">×</button>
        </div>
      )}
      <div className="lk-control-bar">
        {can(Track.Source.Microphone) && (
          <div className="lk-button-group">
            <TrackToggle source={Track.Source.Microphone} showIcon onChange={(on, byUser) => byUser && saveAudioInputEnabled(on)} />
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="audioinput" onActiveDeviceChange={(_kind, id) => saveAudioInputDeviceId(id ?? "default")} />
            </div>
          </div>
        )}
        {can(Track.Source.Camera) && (
          <div className="lk-button-group">
            <TrackToggle source={Track.Source.Camera} showIcon onChange={(on, byUser) => byUser && saveVideoInputEnabled(on)} />
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="videoinput" onActiveDeviceChange={(_kind, id) => saveVideoInputDeviceId(id ?? "default")} />
            </div>
          </div>
        )}
        {shareable && can(Track.Source.ScreenShare) && (
          <TrackToggle
            source={Track.Source.ScreenShare}
            captureOptions={shareCapture()}
            publishOptions={SHARE_PUBLISH}
            showIcon
            onChange={onShareChange}
            aria-label="Share screen"
          />
        )}
        {!!permissions?.canPublishData && (
          <ChatToggle aria-label="Chat">
            <ChatIcon />
          </ChatToggle>
        )}
        {!isCoach && (
          <DisconnectButton aria-label="Leave">
            <LeaveIcon />
          </DisconnectButton>
        )}
      </div>
    </>
  );
}

// LiveKit's permission list uses numbers for sources (camera 1, mic 2, screen 3).
function sourceNumber(source: Track.Source) {
  switch (source) {
    case Track.Source.Camera: return 1;
    case Track.Source.Microphone: return 2;
    case Track.Source.ScreenShare: return 3;
    default: return 0;
  }
}

// Phones and tablets: one tap between the front and back camera (e.g. to film
// a skater on the ice). Shown only with a camera on and two cameras to pick.
function FlipCamera() {
  const { localParticipant, isCameraEnabled } = useLocalParticipant();
  const cameras = useMediaDevices({ kind: "videoinput" });
  const [touch] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [busy, setBusy] = useState(false);
  if (!touch || !isCameraEnabled || cameras.length < 2) return null;

  async function flip() {
    if (busy) return;
    const next = facing === "user" ? "environment" : "user";
    const track = localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    if (!track) return;
    setBusy(true);
    try {
      await track.restartTrack({ facingMode: next });
      setFacing(next);
    } catch {
      showWarning("Billio couldn't switch cameras on this device.", "Camera didn't switch");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="vc-btn" onClick={flip} disabled={busy} aria-label="Flip camera">
      <FaSyncAlt />
      <span className="vc-btn-label">Flip</span>
    </button>
  );
}

function Stage({ title, isCoach, top, banner, side }: Pick<Props, "title" | "isCoach" | "top" | "banner" | "side">) {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const cameras = tracks.filter((track) => track.source === Track.Source.Camera);
  const layout = useCreateLayoutContext();
  const showChat = layout.widget.state?.showChat ?? false;
  // The expand button on a video enlarges it, with everyone else in a strip;
  // pressing it again goes back to the grid.
  const focused = usePinnedTracks(layout)?.[0];
  const others = focused ? tracks.filter((track) => !sameTrack(track, focused)) : tracks;

  // Someone else shares their screen: it fills the view (like Zoom) until
  // they stop. Your own share isn't enlarged for you (it would mirror itself).
  const shares = tracks
    .filter(isTrackReference)
    .filter((track) => track.publication.source === Track.Source.ScreenShare && track.publication.isSubscribed);
  const shareKey = shares.map((track) => track.publication.trackSid).join(",");
  const pinnedShare = useRef<string | null>(null);
  useEffect(() => {
    const first = shares[0];
    if (first && pinnedShare.current === null) {
      layout.pin.dispatch?.({ msg: "set_pin", trackReference: first });
      pinnedShare.current = first.publication.trackSid;
    } else if (pinnedShare.current && !shares.some((track) => track.publication.trackSid === pinnedShare.current)) {
      layout.pin.dispatch?.({ msg: "clear_pin" });
      pinnedShare.current = null;
    }
    // shareKey stands for `shares` (a new array every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareKey]);

  const [preferred, setPreferred] = useState<Layout>(savedLayout);
  const remote = cameras.find((track) => !track.participant.isLocal);
  const local = cameras.find((track) => track.participant.isLocal);
  const oneToOne = tracks.length === 2 && cameras.length === 2 && !!remote && !!local;
  const speaker = !focused && oneToOne && preferred === "speaker";

  function switchLayout() {
    const next: Layout = preferred === "speaker" ? "grid" : "speaker";
    setPreferred(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Not remembered; still switches.
    }
  }

  return (
    <LayoutContextProvider value={layout}>
      <CallSignalsProvider>
      <div className="vc-layout">
        <header className="vc-top">
          <div className="vc-title">
            <img src="/logo-white.png" alt="" className="vc-logo" />
            <span>{title}</span>
            <CallTimer />
          </div>
          <div className="vc-top-tools">
            <ReactionsButton />
            <NoiseControl />
            <BlurToggle />
            <FlipCamera />
            {oneToOne && !focused && (
              <button type="button" className="vc-btn" onClick={switchLayout} aria-label={speaker ? "Grid view" : "Speaker view"}>
                {speaker ? <FaThLarge /> : <FaUser />}
                <span className="vc-btn-label">{speaker ? "Grid" : "Speaker"}</span>
              </button>
            )}
            {top}
          </div>
        </header>
        {banner}
        <HandsBar />
        <div className="vc-main">
          <ReactionsOverlay />
          <div className="vc-grid">
            {speaker && remote && local ? (
              <div className="vc-speaker">
                <ParticipantTile trackRef={remote} className="vc-speaker-main" />
                <ParticipantTile trackRef={local} className="vc-speaker-self" />
              </div>
            ) : focused ? (
              <FocusLayoutContainer className="vc-focus">
                <CarouselLayout tracks={others}>
                  <ParticipantTile />
                </CarouselLayout>
                <FocusLayout trackRef={focused} />
              </FocusLayoutContainer>
            ) : (
              <GridLayout tracks={tracks}>
                <ParticipantTile />
              </GridLayout>
            )}
          </div>
          {side}
          <Chat className="vc-chat" style={showChat ? undefined : { display: "none" }} />
        </div>
        <CallControls isCoach={isCoach} />
      </div>
      </CallSignalsProvider>
    </LayoutContextProvider>
  );
}

export default function VirtualCall({ serverUrl, token, title, isCoach, media, onDisconnected, top, banner, side }: Props) {
  // The phone stays awake for the whole call.
  useEffect(() => keepScreenOn(), []);
  return (
    <LiveKitRoom
      serverUrl={serverUrl}
      token={token}
      connect
      audio={media?.audio ?? true}
      video={media?.video ?? true}
      options={{ adaptiveStream: true, dynacast: true }}
      data-lk-theme="default"
      className="vc-scope vc-room"
      onDisconnected={onDisconnected}
      onMediaDeviceFailure={() =>
        showWarning(
          "Billio couldn't use your camera or microphone. Check that your browser is allowed to use them, then turn them on with the buttons below.",
          "Camera or microphone blocked",
        )
      }
    >
      <Stage title={title} isCoach={isCoach} top={top} banner={banner} side={side} />
      <RoomAudioRenderer />
      <ConnectionStateToast />
    </LiveKitRoom>
  );
}
