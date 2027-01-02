import { Bell, BellOff, Clock, Maximize2, PhoneOff } from "lucide-react";

interface OverlayFooterProps {
  alertsMuted: boolean;
  autoExpiryEnabled: boolean;
  isEndingBusy: boolean;
  isHost: boolean;
  onClear?: () => void;
  onEndMeeting: () => void;
  onExpandToPanel: () => void;
  onMuteAlerts: () => void;
  onToggleAutoExpiry: () => void;
  pendingCount?: number;
}

export function OverlayFooter({
  isHost,
  alertsMuted,
  isEndingBusy,
  autoExpiryEnabled,
  onClear,
  pendingCount = 0,
  onEndMeeting,
  onMuteAlerts,
  onExpandToPanel,
  onToggleAutoExpiry,
}: OverlayFooterProps) {
  return (
    <div className="island-actions">
      <button
        aria-label={alertsMuted ? "Unmute alerts" : "Mute alerts"}
        aria-pressed={alertsMuted}
        onClick={onMuteAlerts}
        title={alertsMuted ? "Unmute alerts" : "Mute alerts"}
        type="button"
      >
        {alertsMuted ? (
          <BellOff size={16} strokeWidth={1.7} />
        ) : (
          <Bell size={16} strokeWidth={1.7} />
        )}
      </button>

      <button
        aria-label={
          autoExpiryEnabled
            ? "Disable alert auto-expiry"
            : "Enable alert auto-expiry"
        }
        aria-pressed={!autoExpiryEnabled}
        onClick={onToggleAutoExpiry}
        title={
          autoExpiryEnabled
            ? "Alerts expire automatically"
            : "Alerts persist (don't expire)"
        }
        type="button"
      >
        <Clock size={16} strokeWidth={1.7} />
      </button>

      <button
        aria-label="Expand to panel"
        onClick={onExpandToPanel}
        title="Expand to full panel"
        type="button"
      >
        <Maximize2 size={16} strokeWidth={1.7} />
      </button>

      {onClear && (
        <button
          aria-label="Dismiss all alerts"
          className="clear-notices"
          onClick={onClear}
          type="button"
        >
          Dismiss all{pendingCount > 0 ? ` (+${pendingCount})` : ""}
        </button>
      )}
      <button
        aria-busy={isEndingBusy}
        aria-label={isHost ? "End meeting" : "Leave meeting"}
        className="island-end"
        disabled={isEndingBusy}
        onClick={onEndMeeting}
        type="button"
      >
        <PhoneOff size={14} />
        {isHost ? "End" : "Leave"}
      </button>
    </div>
  );
}
