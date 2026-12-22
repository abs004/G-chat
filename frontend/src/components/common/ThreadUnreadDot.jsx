/**
 * Accessible unread indicator for Campus Thread entry points.
 *
 * Callers position it absolutely so toggling the dot never changes layout.
 * The visible dot is decorative; the label and visually hidden text announce
 * the state to assistive technology.
 */
export default function ThreadUnreadDot({ show = false, className = "" }) {
  if (!show) return null;

  return (
    <span
      role="status"
      aria-label="New messages in Campus Thread"
      className={`pointer-events-none inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-red-500 ring-2 ring-[#111418] ${className}`}
    >
      <span className="sr-only">New messages in Campus Thread</span>
    </span>
  );
}
