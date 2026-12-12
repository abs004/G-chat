import { WifiOff, RefreshCw } from "lucide-react";

/**
 * Shown when the public status endpoint has failed several times in a row.
 *
 * This is deliberately NOT the maintenance page: we do not know whether the
 * app is in maintenance, only that the server cannot be reached. The client
 * keeps polling in the background and this screen disappears automatically
 * once a check succeeds.
 */
export default function ServerUnreachablePage() {
  return (
    <div
      className="min-h-screen bg-[#0D0F12] text-white relative overflow-hidden flex items-center justify-center"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <div className="relative z-10 flex flex-col items-center text-center px-6 max-w-md">
        <img src="/logo.png" alt="G-Chat" className="h-16 w-auto mb-8" />

        <div className="w-20 h-20 rounded-2xl bg-amber-500/10 flex items-center justify-center mb-6 border border-amber-500/20">
          <WifiOff className="w-11 h-11 text-amber-400" />
        </div>

        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-4">
          Can&apos;t reach the server
        </h1>

        <p className="text-[#9CA3AF] text-sm sm:text-base leading-relaxed mb-6">
          We couldn&apos;t check the service status. We&apos;re retrying
          automatically, and this page will recover by itself once the server
          is reachable again.
        </p>

        <div className="flex items-center gap-2 bg-white/[0.04] border border-white/[0.08] rounded-xl px-5 py-3">
          <RefreshCw className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
          <span className="text-[#9CA3AF] text-sm">Retrying&hellip;</span>
        </div>
      </div>

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700;800&display=swap"
        rel="stylesheet"
      />
    </div>
  );
}
