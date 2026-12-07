// "Offline" pill at the top of the screen while there's no connection. The
// app keeps showing the data it last loaded (lib/offline.ts).
import { FaWifi } from "react-icons/fa";
import { useOnline } from "../../lib/offline";
import "./OfflineNotice.css";

export default function OfflineNotice() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline-notice" role="status">
      <FaWifi aria-hidden="true" />
      <span>
        <strong>Offline</strong> · showing your last update. Changes need a connection for now.
      </span>
    </div>
  );
}
