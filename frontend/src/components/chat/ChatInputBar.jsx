import { useState, useEffect, useRef, useCallback } from "react";
import Picker from "@emoji-mart/react";
import data from "@emoji-mart/data";
import { CornerDownLeft, Gamepad2, X } from "lucide-react";

/**
 * The bottom input bar.
 *
 * Left → right: End/Next, Play (question game), message field, GIF, Send.
 * While a game or invite is active the Play slot is removed so the message
 * field expands into it; an ended chat keeps an invisible placeholder.
 */
const ChatInputBar = ({ input, onInputChange, onKeyDown, onSend, onEnd, onNext, onOpenGame, onOpenGifs, canPlayGame, isActive, localEnded, insertEmoji, replyingTo, cancelReply, botMode = false, showChatControls = false, placeholder, notice = null }) => {
  const [showPicker, setShowPicker] = useState(false);

  const pickerRef = useRef(null);
  const emojiButtonRef = useRef(null);
  const inputRef = useRef(null);

  // Emoji/GIF/reply affordances. 1v1 chats show them unless in bot mode;
  // surfaces like Campus Thread opt in explicitly while still hiding the
  // End/Next/Play controls that only make sense inside a 1v1 conversation.
  const showMessageTools = !botMode || showChatControls;

  const showPlay = Boolean(isActive && !localEnded && canPlayGame);
  // A live game hides Play entirely so the message field can take its space.
  const gameInProgress = Boolean(isActive && !localEnded && !canPlayGame);
  const chatDisabled = !isActive || localEnded;

  // Close picker on outside click
  useEffect(() => {
    if (!showPicker) return;
    const handleClick = (e) => {
      if (
        pickerRef.current && !pickerRef.current.contains(e.target) &&
        emojiButtonRef.current && !emojiButtonRef.current.contains(e.target)
      ) {
        setShowPicker(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showPicker]);

  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;

    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`;
    textarea.style.overflowY =
      textarea.scrollHeight > 120 ? "auto" : "hidden";
  }, [input]);

  // A composer can become disabled while the emoji picker is open (mute,
  // admin-only posting, ended chat); never leave a usable picker behind.
  useEffect(() => {
    if (chatDisabled) setShowPicker(false);
  }, [chatDisabled]);

  const handleEmojiSelect = useCallback((emoji) => {
    insertEmoji?.(emoji);
  }, [insertEmoji]);

  return (
    <div
      className="shrink-0 relative bg-[#111418] border-t border-white/[0.06] px-1.5 sm:px-5 pt-3.5 flex flex-col gap-2.5"
      style={{ fontFamily: "'Sora', sans-serif", paddingBottom: 'max(8px, env(safe-area-inset-bottom))' }}
    >
      {/* Optional restriction banner (e.g. Campus Thread admin-only mode). */}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-center text-[0.68rem] font-medium text-amber-400"
        >
          {notice}
        </div>
      )}

      {/* Desktop picker — floats above the input bar */}
      {showPicker && (
        <div
          ref={pickerRef}
          className="absolute bottom-full left-0 mb-2 z-50"
        >
          <Picker
            data={data}
            onEmojiSelect={handleEmojiSelect}
            theme="dark"
            set="native"
            previewPosition="none"
            skinTonePosition="none"
            maxFrequentRows={2}
            navPosition="bottom"
          />
        </div>
      )}

      {/* Reply preview bar */}
      {replyingTo && showMessageTools && isActive && !localEnded && (
        <div className="flex items-center gap-2 bg-emerald-500/10 border-t border-emerald-500/20 -mx-1.5 sm:-mx-5 -mt-3.5 px-3 pt-2.5 pb-2 mb-1">
          <CornerDownLeft size={14} className="text-emerald-400 shrink-0" />
          <span className="text-emerald-400 text-xs font-medium shrink-0">Replying to:</span>
          <span className="text-[#9CA3AF] text-xs truncate flex-1">
            {replyingTo.content?.length > 50 ? replyingTo.content.slice(0, 50) + "…" : replyingTo.content}
          </span>
          <button
            onClick={cancelReply}
            className="text-[#6B7280] hover:text-white bg-transparent border-none cursor-pointer shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Cancel reply"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Button row */}
      <div className="flex items-center gap-1 sm:gap-2">
        {/* End / Next toggle (real chats only) */}
        {!botMode && (!localEnded && isActive ? (
          <button
            type="button"
            onClick={onEnd}
            aria-label="End chat"
            className="flex items-center justify-center gap-1.5 bg-transparent border border-red-500/40 text-red-400 rounded-xl px-2 sm:px-3.5 min-h-[44px] min-w-[44px] text-xs font-semibold cursor-pointer transition-all duration-200 whitespace-nowrap shrink-0 hover:bg-red-500/10 hover:border-red-500/70"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
            <span className="hidden sm:inline">End</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onNext}
            aria-label="Next chat"
            className="flex items-center justify-center gap-1.5 bg-transparent border border-emerald-500/40 text-emerald-400 rounded-xl px-2 sm:px-3.5 min-h-[44px] min-w-[44px] text-xs font-semibold cursor-pointer transition-all duration-200 whitespace-nowrap shrink-0 hover:bg-emerald-500/10 hover:border-emerald-500/70"
          >
            <span className="hidden sm:inline">Next</span>
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7" />
            </svg>
          </button>
        ))}

        {/*
          Play (question game). During a live game the slot is removed so the
          message field expands into it. Only an ended chat keeps the old
          invisible placeholder.
        */}
        {!botMode && (
          <button
            type="button"
            onClick={onOpenGame}
            disabled={!showPlay}
            tabIndex={showPlay ? 0 : -1}
            aria-hidden={!showPlay}
            aria-label="Play question game"
            title="Question game"
            className={`flex items-center justify-center gap-1.5 bg-transparent border border-emerald-500/40 text-emerald-400 rounded-xl px-2 sm:px-3.5 min-h-[44px] min-w-[44px] text-xs font-semibold transition-all duration-200 whitespace-nowrap shrink-0 hover:bg-emerald-500/10 hover:border-emerald-500/70 ${showPlay ? "cursor-pointer" : gameInProgress ? "hidden" : "invisible pointer-events-none"}`}
          >
            <Gamepad2 size={16} />
            <span className="hidden sm:inline">Play</span>
          </button>
        )}

        {/* Auto-expanding message field */}
        <div className="relative flex-1 min-w-[96px] flex items-center">
          <textarea
            ref={inputRef}
            rows={1}
            placeholder={placeholder || (botMode ? "Message Umesh…" : isActive && !localEnded ? "Type a message…" : "Chat ended")}
            disabled={chatDisabled}
            value={input}
            onChange={onInputChange}
            onKeyDown={onKeyDown}
            autoComplete="off"
            maxLength={1000}
            className="w-full min-h-[44px] max-h-[120px] bg-white/[0.04] border border-white/[0.08] rounded-xl pl-3 pr-3 sm:pl-4 sm:pr-12 py-2.5 text-[#E5E7EB] text-sm outline-none transition-all duration-200 placeholder-[#4B5563] focus:border-emerald-500/50 focus:bg-white/[0.06] disabled:opacity-40 resize-none overflow-y-hidden"
          />

          {/* Emoji trigger lives inside the field (desktop only), so the five
              controls in the bar keep the required left-to-right order. */}
          {showMessageTools && (
            <button
              ref={emojiButtonRef}
              type="button"
              onClick={() => setShowPicker((p) => !p)}
              disabled={chatDisabled}
              aria-label="Emoji"
              className="hidden sm:flex absolute right-0.5 top-1/2 -translate-y-1/2 items-center justify-center min-h-[44px] min-w-[44px] rounded-lg bg-transparent border-none text-[#9CA3AF] hover:text-white hover:bg-white/[0.06] transition-colors duration-200 cursor-pointer disabled:opacity-40 disabled:pointer-events-none disabled:cursor-not-allowed text-lg leading-none"
            >
              😊
            </button>
          )}
        </div>

        {/* GIF picker */}
        {showMessageTools && (
          <button
            type="button"
            onClick={onOpenGifs}
            disabled={chatDisabled}
            aria-label="Send a GIF"
            title="Send a GIF"
            className="flex items-center justify-center w-11 h-11 min-h-[44px] min-w-[44px] rounded-xl bg-white/[0.04] border border-white/[0.08] text-[#9CA3AF] hover:text-white hover:bg-white/[0.08] hover:border-white/[0.14] transition-all duration-200 cursor-pointer shrink-0 disabled:opacity-40 disabled:pointer-events-none disabled:cursor-not-allowed"
          >
            <span className="text-[0.65rem] font-bold tracking-wide">GIF</span>
          </button>
        )}

        {/* Send */}
        <button
          type="button"
          onClick={onSend}
          disabled={chatDisabled}
          aria-label="Send"
          className="w-11 h-11 min-h-[44px] min-w-[44px] bg-emerald-500 border-none rounded-xl text-white flex items-center justify-center cursor-pointer shrink-0 transition-all duration-200 hover:bg-emerald-400 hover:shadow-[0_4px_12px_rgba(16,185,129,0.4)] disabled:opacity-30 disabled:cursor-not-allowed active:scale-95"
        >
          <svg fill="currentColor" viewBox="0 0 24 24" className="w-4 h-4">
            <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
          </svg>
        </button>
      </div>
    </div>
  );
};

export default ChatInputBar;
