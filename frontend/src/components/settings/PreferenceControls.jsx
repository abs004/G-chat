import useMessageSoundSetting from "../../hooks/useMessageSoundSetting.js";
import usePrivacySettings from "../../hooks/usePrivacySettings.js";

/**
 * Sound + privacy controls used by the Settings page.
 * The state, persistence and API calls live in the hooks so the page can be
 * remounted (refresh, direct URL, back navigation) without changing behavior.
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

function ToggleRow({ label, description, checked, disabled = false, onClick }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex w-full min-h-[56px] items-center justify-between gap-3 rounded-xl bg-white/[0.04] border border-white/[0.08] px-4 py-3 hover:bg-white/[0.06] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-wait"
    >
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold text-white text-sm">{label}</span>
        {description && (
          <span className="text-[#6B7280] text-[0.7rem] leading-snug mt-0.5">
            {description}
          </span>
        )}
      </span>
      <Switch checked={checked} />
    </button>
  );
}

export function MessageSoundToggle() {
  const { enabled, setEnabled } = useMessageSoundSetting();

  return (
    <ToggleRow
      label="Message sounds"
      description="Play a short sound when a new message arrives"
      checked={enabled}
      onClick={() => setEnabled(!enabled)}
    />
  );
}

export function PrivacyToggles({ authenticatedFetch, onNotify }) {
  const {
    appearOffline,
    appearOfflineLoading,
    appearOfflineSaving,
    friendOnlineNotifications,
    friendOnlineLoading,
    friendOnlineSaving,
    threadNotifications,
    threadNotificationsLoading,
    threadNotificationsSaving,
    threadFriendRequestsOptOut,
    threadRequestsLoading,
    threadRequestsSaving,
    handleToggleAppearOffline,
    handleToggleFriendOnlineNotifications,
    handleToggleThreadNotifications,
    handleToggleThreadFriendRequests,
  } = usePrivacySettings({ authenticatedFetch, onNotify });

  return (
    <div className="flex flex-col gap-2">
      <ToggleRow
        label="Appear offline"
        description='Hide your online status from friends and pause "friend is online" alerts about you.'
        checked={appearOffline}
        disabled={appearOfflineLoading || appearOfflineSaving}
        onClick={handleToggleAppearOffline}
      />

      <ToggleRow
        label="Friend online notifications"
        description="Get a notification when a friend comes online. You can also turn this off for individual friends."
        checked={friendOnlineNotifications}
        disabled={friendOnlineLoading || friendOnlineSaving}
        onClick={handleToggleFriendOnlineNotifications}
      />

      <ToggleRow
        label="Campus Thread notifications"
        description="Get a push notification when someone posts in Campus Thread while you're not viewing it. Requires browser notifications to be enabled."
        checked={threadNotifications}
        disabled={
          threadNotificationsLoading || threadNotificationsSaving
        }
        onClick={handleToggleThreadNotifications}
      />

      <ToggleRow
        label="Thread friend requests"
        description="Allow people to send you a friend request from a Campus Thread message. Direct chat requests are unaffected."
        checked={!threadFriendRequestsOptOut}
        disabled={threadRequestsLoading || threadRequestsSaving}
        onClick={handleToggleThreadFriendRequests}
      />
    </div>
  );
}
