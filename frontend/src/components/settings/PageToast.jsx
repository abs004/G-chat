/**
 * Small status toast shared by the Profile and Settings pages.
 * Rendered fixed at the bottom on mobile and bottom-right on desktop.
 */
export default function PageToast({ message, type }) {
  if (!message) return null;
  return (
    <div
      className={`fixed bottom-24 sm:bottom-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl text-sm font-medium text-white shadow-xl flex items-center gap-2 z-50 ${
        type === "error" ? "bg-red-500" : "bg-emerald-500"
      }`}
    >
      {type === "success" && (
        <svg
          className="w-4 h-4"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M5 13l4 4L19 7"
          />
        </svg>
      )}
      {message}
    </div>
  );
}
