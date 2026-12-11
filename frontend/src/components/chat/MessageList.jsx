import { useEffect, useMemo, useRef } from "react";
import MessageBubble from "./MessageBubble.jsx";
import { QuestionGameCard } from "./QuestionGame.jsx";
import { getAvatarUrl } from "../../utils/avatarUtils.js";

/**
 * Scrollable message list with typing indicator and in-stream game cards.
 *
 * The Campus Thread reuses this component with `variant="thread"` so both
 * surfaces share the same scroll container, bubble spacing and column width.
 * Thread rows carry a server-computed `mine` flag (no sender ids are ever sent)
 * and their identity comes from the resolved per-message profile.
 */
const MessageList = ({
  messages,
  userId,
  isActive,
  isTyping,
  partnerAvatarSeed,
  partnerAvatarOptions,
  partnerNickname,
  onReply,
  unsendMessage,
  onReact,
  gameCards = [],
  gameSecondsLeft = null,
  onAcceptInvite,
  onDeclineInvite,
  onNextQuestion,
  onEndGame,
  botMode = false,
  variant = "chat",
  listRef = null,
  onScroll,
  topContent = null,
  emptyContent = null,
  onOpenProfile = null,
  getMessageMenuActions = null,
  onMenuOpenChange = null,
  menuCloseSignal = 0,
  replyDisabled = false,
}) => {
  const bottomRef = useRef(null);
  const localListRef = useRef(null);
  const containerRef = listRef || localListRef;
  const isThread = variant === "thread";
  const previousFirstKeyRef = useRef(null);

  const timeline = useMemo(() => {
    const items = messages.map((message) => ({
      kind: "message",
      key: `message:${message._id}`,
      at: message.createdAt ? new Date(message.createdAt).getTime() : 0,
      message,
    }));

    for (const card of gameCards) {
      items.push({
        kind: "game",
        key: card.key,
        at: card.createdAt || 0,
        card,
      });
    }

    return items.sort((a, b) => a.at - b.at);
  }, [messages, gameCards]);

  const timelineCount = timeline.length;
  const firstKey = timeline[0]?.key ?? null;

  useEffect(() => {
    const previousFirstKey = previousFirstKeyRef.current;
    previousFirstKeyRef.current = firstKey;

    // Older thread pages are prepended at the top. Jumping to the bottom would
    // lose the reader's position, so skip the auto-scroll for a prepend. The
    // 1v1 chat keeps its original always-scroll-to-bottom behaviour.
    if (
      isThread &&
      previousFirstKey &&
      firstKey &&
      firstKey !== previousFirstKey
    ) {
      return;
    }

    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    // Reaction updates replace message objects without changing the number of
    // items. Depending on the count keeps the scroll position steady when a
    // chip appears or disappears.
  }, [timelineCount, firstKey, isThread]);

  return (
    <div
      ref={containerRef}
      onScroll={onScroll}
      className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 py-4 flex flex-col gap-3"
      style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}
    >
      {topContent}

      {!isThread && !isActive && messages.length > 0 && (
        <div className="flex items-center gap-3 my-3">
          <div className="flex-1 h-px bg-white/[0.06]" />
          <span className="text-[0.7rem] text-[#4B5563] font-medium">Conversation ended</span>
          <div className="flex-1 h-px bg-white/[0.06]" />
        </div>
      )}

      {timeline.map((item, index) => {
        if (item.kind === "game") {
          return (
            <QuestionGameCard
              key={item.key}
              card={item.card}
              userId={userId}
              partnerNickname={partnerNickname}
              secondsLeft={gameSecondsLeft}
              onAccept={onAcceptInvite}
              onDecline={onDeclineInvite}
              onNext={onNextQuestion}
              onEnd={onEndGame}
            />
          );
        }

        const msg = item.message;
        const isOwn = isThread
          ? Boolean(msg.mine)
          : msg.sender?.toString() === userId?.toString();
        const prevItem = index > 0 ? timeline[index - 1] : null;
        const prevMessage = prevItem?.kind === "message" ? prevItem.message : null;
        const prevIsOwn = prevMessage
          ? isThread
            ? Boolean(prevMessage.mine)
            : prevMessage.sender?.toString() === userId?.toString()
          : null;
        // Show the sender's nickname only on the first incoming message of a
        // consecutive group. A game card breaks the group just like a message
        // from the current user would. Thread messages have no sender id, so
        // the resolved public identity (nickname + avatar) is the group key.
        const showNickname = !isOwn && (
          !prevMessage ||
          prevIsOwn ||
          (isThread &&
            ((prevMessage.nickname || "") !== (msg.nickname || "") ||
              (prevMessage.avatarSeed || "default") !==
                (msg.avatarSeed || "default")))
        );

        const bubbleProps = {
          message: msg,
          isOwn,
          showNickname,
          partnerAvatarSeed: !isOwn
            ? isThread
              ? msg.avatarSeed || "default"
              : partnerAvatarSeed
            : undefined,
          partnerAvatarOptions: !isOwn
            ? isThread
              ? msg.avatarOptions || {}
              : partnerAvatarOptions
            : undefined,
          partnerNickname: !isOwn
            ? isThread
              ? msg.nickname
              : partnerNickname
            : undefined,
          onReply,
          unsendMessage,
          onReact,
          replyDisabled: isThread ? Boolean(replyDisabled) : false,
          botMode,
          // Thread-only affordances. 1v1 keeps its existing long-press sheet.
          onOpenProfile: !isOwn && !botMode ? onOpenProfile : null,
          menuActions:
            isThread && typeof getMessageMenuActions === "function"
              ? getMessageMenuActions(msg, { isOwn })
              : null,
          actionMenuLayout: isThread ? "context" : "sheet",
          keyboardMenu: isThread,
          disableTextSelection: isThread,
          onMenuOpenChange: isThread ? onMenuOpenChange : null,
          menuCloseSignal: isThread ? menuCloseSignal : 0,
          unsendLabel: isThread ? "Unsend" : "Delete",
        };

        return <MessageBubble key={item.key} {...bubbleProps} />;
      })}

      {isThread && timelineCount === 0 && emptyContent}

      {/* Typing indicator */}
      {!isThread && isTyping && isActive && (
        <div className="flex items-end gap-2">
          <img
            className="w-9 h-9 object-cover shrink-0"
            src={getAvatarUrl(partnerAvatarSeed || "partner", partnerAvatarOptions)}
            alt="stranger typing"
          />
          <div className="flex items-center gap-1 bg-white/[0.06] border border-white/[0.07] px-3.5 py-3 rounded-2xl rounded-bl-sm">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block"
                style={{ animation: "typingDot 1.2s ease-in-out infinite", animationDelay: `${i * 0.2}s` }}
              />
            ))}
          </div>
        </div>
      )}

      <div ref={bottomRef} />

      <style>{`
        @keyframes typingDot {
          0%, 60%, 100% { opacity: 0.3; transform: translateY(0); }
          30% { opacity: 1; transform: translateY(-3px); }
        }
      `}</style>
    </div>
  );
};

export default MessageList;
