import { useState, type ReactNode } from "react";
import { FaThLarge, FaUser } from "react-icons/fa";
import "@livekit/components-styles";
import "./VirtualCall.css";
import { Track, type DisconnectReason } from "livekit-client";
import {
  CarouselLayout,
  Chat,
  ConnectionStateToast,
  ControlBar,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  LayoutContextProvider,
  LiveKitRoom,
  ParticipantTile,
  RoomAudioRenderer,
  useCreateLayoutContext,
  usePinnedTracks,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import { showWarning } from "../../lib/notify";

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

function Stage({ title, isCoach, top, banner, side }: Pick<Props, "title" | "isCoach" | "top" | "banner" | "side">) {
  const tracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });
  const layout = useCreateLayoutContext();
  const showChat = layout.widget.state?.showChat ?? false;
  // The expand button on a video enlarges it, with everyone else in a strip;
  // pressing it again goes back to the grid.
  const focused = usePinnedTracks(layout)?.[0];
  const others = focused ? tracks.filter((track) => !sameTrack(track, focused)) : tracks;

  const [preferred, setPreferred] = useState<Layout>(savedLayout);
  const remote = tracks.find((track) => !track.participant.isLocal);
  const local = tracks.find((track) => track.participant.isLocal);
  const oneToOne = tracks.length === 2 && !!remote && !!local;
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
      <div className="vc-layout">
        <header className="vc-top">
          <div className="vc-title">
            <img src="/logo-white.png" alt="" className="vc-logo" />
            <span>{title}</span>
          </div>
          <div className="vc-top-tools">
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
        <div className="vc-main">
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
        <ControlBar
          variation="minimal"
          controls={{ microphone: true, camera: true, chat: true, screenShare: false, settings: false, leave: !isCoach }}
        />
      </div>
    </LayoutContextProvider>
  );
}

export default function VirtualCall({ serverUrl, token, title, isCoach, media, onDisconnected, top, banner, side }: Props) {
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
