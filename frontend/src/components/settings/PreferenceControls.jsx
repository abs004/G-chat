import useMessageSoundSetting from "../../hooks/useMessageSoundSetting.js";
import usePrivacySettings from "../../hooks/usePrivacySettings.js";

/**
 * Sound + privacy controls shared by the landing-page drawer and the full
 * Settings page. `compact` only tightens spacing and shortens copy for the
 * drawer; the state, persistence and API calls are identical in both places.
 */

function Switch({ checked }) {
  return (
    <span
      aria-hidden="true"
      className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
        checked ? "bg-emerald-500" : "bg-white/[0.12]"
      }`}
    >
      <span
        className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </span>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  disabled = false,
  onClick,
  compact = false,
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center justify-between gap-3 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.06] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-wait ${
        compact ? "min-h-[48px] px-3 py-2" : "min-h-[56px] px-4 py-3"
      }`}
    >
      <span className="flex min-w-0 flex-col">
        <span
          className={`font-semibold text-white ${
            compact ? "text-[0.8rem] leading-snug" : "text-sm"
          }`}
        >
          {label}
        </span>
        {description && (
          <span
            className={`text-[#6B7280] ${
              compact
                ? "text-[0.68rem] leading-snug mt-0.5"
                : "text-[0.7rem] leading-snug mt-0.5"
            }`}
          >
            {description}
          </span>
        )}
      </span>
      <Switch checked={checked} />
    </button>
  );
}

export function MessageSoundToggle({ compact = false }) {
  const { enabled, setEnabled } = useMessageSoundSetting();

  return (
    <ToggleRow
      label="Message sounds"
      description={
        compact
          ? "Play a sound for new messages"
          : "Play a short sound when a new message arrives"
      }
      checked={enabled}
      onClick={() => setEnabled(!enabled)}
      compact={compact}
    />
  );
}

export function PrivacyToggles({
  authenticatedFetch,
  onNotify,
  compact = false,
}) {
  const {
    appearOffline,
    appearOfflineLoading,
    appearOfflineSaving,
    friendOnlineNotifications,
    friendOnlineLoading,
    friendOnlineSaving,
    threadFriendRequestsOptOut,
    threadRequestsLoading,
    threadRequestsSaving,
    handleToggleAppearOffline,
    handleToggleFriendOnlineNotifications,
    handleToggleThreadFriendRequests,
  } = usePrivacySettings({ authenticatedFetch, onNotify });

  return (
    <div className="flex flex-col gap-2">
      <ToggleRow
        label="Appear offline"
        description={
          compact
            ? "Hide your online status from friends."
            : 'Hide your online status from friends and pause "friend is online" alerts about you.'
        }
        checked={appearOffline}
        disabled={appearOfflineLoading || appearOfflineSaving}
        onClick={handleToggleAppearOffline}
        compact={compact}
      />

      <ToggleRow
        label="Friend online notifications"
        description={
          compact
            ? "Get notified when a friend comes online."
            : "Get a notification when a friend comes online. You can also turn this off for individual friends."
        }
        checked={friendOnlineNotifications}
        disabled={friendOnlineLoading || friendOnlineSaving}
        onClick={handleToggleFriendOnlineNotifications}
        compact={compact}
      />

      <ToggleRow
        label="Thread friend requests"
        description={
          compact
            ? "Allow friend requests from Campus Thread."
            : "Allow people to send you a friend request from a Campus Thread message. Direct chat requests are unaffected."
        }
        checked={!threadFriendRequestsOptOut}
        disabled={threadRequestsLoading || threadRequestsSaving}
        onClick={handleToggleThreadFriendRequests}
        compact={compact}
      />
    </div>
  );
}
