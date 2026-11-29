import type { ReactNode } from "react";
import "@livekit/components-styles";
import "./VirtualCall.css";
import { Track, type DisconnectReason } from "livekit-client";
import {
  Chat,
  ConnectionStateToast,
  ControlBar,
  GridLayout,
  LayoutContextProvider,
  LiveKitRoom,
  ParticipantTile,
  RoomAudioRenderer,
  useCreateLayoutContext,
  useTracks,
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

function Stage({ title, isCoach, top, banner, side }: Pick<Props, "title" | "isCoach" | "top" | "banner" | "side">) {
  const tracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });
  const layout = useCreateLayoutContext();
  const showChat = layout.widget.state?.showChat ?? false;

  return (
    <LayoutContextProvider value={layout}>
      <div className="vc-layout">
        <header className="vc-top">
          <div className="vc-title">
            <img src="/logo-white.png" alt="" className="vc-logo" />
            <span>{title}</span>
          </div>
          <div className="vc-top-tools">{top}</div>
        </header>
        {banner}
        <div className="vc-main">
          <div className="vc-grid">
            <GridLayout tracks={tracks}>
              <ParticipantTile />
            </GridLayout>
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
