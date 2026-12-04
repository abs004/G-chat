/**
 * A non-user avatar for Umesh. It is deliberately not an image of a person:
 * the bot must never look like another student in the app.
 */
const BotAvatar = ({ size = "md" }) => {
  const large = size === "lg";

  return (
    <span
      aria-hidden="true"
      className={`${
        large ? "h-11 w-11" : "h-9 w-9"
      } flex shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-400`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={large ? "h-6 w-6" : "h-5 w-5"}
      >
        <rect x="4" y="7" width="16" height="12" rx="3" />
        <path d="M12 3v4" />
        <path d="M9 12h.01M15 12h.01" />
        <path d="M9 15h6" />
        <path d="M1.5 11v3M22.5 11v3" />
      </svg>
    </span>
  );
};

export default BotAvatar;
