import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useQuestionGame wires the Question Game socket events for the chat screen.
 * It is UI-free: it exposes the latest server snapshot, an ephemeral list of
 * message-stream cards, and action helpers. QuestionGame.jsx renders both the
 * invite sheet and the cards.
 */

const questionCardKey = (roomId, questionId) => `question:${roomId}:${questionId}`;

/**
 * Builds the one-off line shown when the chosen topic runs out. Keyed by round
 * so a snapshot + question event for the same round never duplicates it.
 */
const fallbackNoticeCard = (roomId, question) => {
  if (!question?.topicExhausted || !question.exhaustedTopicLabel) return null;

  return {
    key: `topic-exhausted:${roomId}:${question.round}`,
    type: "system",
    text: `You've covered all ${question.exhaustedTopicLabel} questions. Moving on to random topics.`,
    createdAt: Date.now(),
  };
};

/**
 * Adds (or refreshes) the current question card and makes it the only active
 * one. Any pending invite card becomes "accepted" once the first question is
 * served. Reconnects reuse the same key so the card is not duplicated.
 */
const upsertQuestionCard = (cards, roomId, question, includeDeep) => {
  const key = questionCardKey(roomId, question.questionId);
  const existing = cards.find((card) => card.key === key);

  const settled = cards.map((card) => {
    if (card.type === "question") {
      return card.active ? { ...card, active: false } : card;
    }
    if (card.type === "invite" && (card.status === "pending" || card.status === "accepting")) {
      return { ...card, status: "accepted" };
    }
    return card;
  });

  const nextCard = {
    key,
    type: "question",
    active: true,
    round: question.round,
    questionId: question.questionId,
    text: question.text,
    topicLabel: question.topicLabel,
    askedToUserId: question.askedToUserId,
    includeDeep: !!includeDeep,
    createdAt: Date.now(),
  };

  const notice = fallbackNoticeCard(roomId, question);
  const hasNotice = notice
    ? settled.some((card) => card.key === notice.key)
    : true;

  if (existing) {
    if (hasNotice) {
      return settled.map((card) =>
        card.key === key ? { ...card, ...nextCard, createdAt: card.createdAt } : card
      );
    }

    // Recovered from a snapshot that arrived without the notice: keep the
    // system line immediately before the question card it belongs to.
    return settled.flatMap((card) =>
      card.key === key
        ? [notice, { ...card, ...nextCard, createdAt: card.createdAt }]
        : [card]
    );
  }

  return [...settled, ...(hasNotice ? [] : [notice]), nextCard];
};

const useQuestionGame = ({ conversationId, isActive, localEnded, socket, socketRef }) => {
  const [game, setGame] = useState(null);
  const [cards, setCards] = useState([]);
  const [topics, setTopics] = useState([]);
  const [notice, setNotice] = useState(null); // { message, type }
  const [now, setNow] = useState(() => Date.now());

  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const noticeTimerRef = useRef(null);
  const cardSeqRef = useRef(0);

  const showNotice = useCallback((message, type = "info", duration = 4000) => {
    setNotice({ message, type });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, duration);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // ── Socket listeners ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return undefined;

    const applySnapshot = (snapshot) => {
      if (!snapshot?.active) {
        setGame(null);
        setCards((prev) =>
          prev.map((card) => {
            if (card.type === "question" && card.active) {
              return { ...card, active: false };
            }
            if (card.type === "invite" && card.status === "pending") {
              return { ...card, status: "closed" };
            }
            return card;
          })
        );
        return;
      }

      const currentId = conversationIdRef.current;
      if (!currentId) return;
      if (snapshot.roomId && snapshot.roomId !== currentId) return;

      setGame(snapshot);

      setCards((prev) => {
        if (snapshot.phase === "invited" && snapshot.invite) {
          const key = `invite:${snapshot.roomId}:${snapshot.invite.expiresAt}`;
          if (prev.some((card) => card.key === key)) return prev;

          return [
            ...prev,
            {
              key,
              type: "invite",
              isInviter: !!snapshot.invite.isInviter,
              fromName: snapshot.invite.fromName || "Your partner",
              topicLabel: snapshot.topicLabel,
              includeDeep: !!snapshot.includeDeep,
              status: "pending",
              expiresAt: snapshot.invite.expiresAt,
              createdAt: Date.now(),
            },
          ];
        }

        if (snapshot.question) {
          return upsertQuestionCard(
            prev,
            snapshot.roomId,
            snapshot.question,
            snapshot.includeDeep
          );
        }

        return prev;
      });
    };

    const onInvite = (payload = {}) => {
      const currentId = conversationIdRef.current;
      if (!currentId) return;
      if (payload.roomId && payload.roomId !== currentId) return;

      const roomId = payload.roomId || currentId;

      setGame({
        active: true,
        roomId,
        phase: "invited",
        topic: null,
        topicLabel: payload.topicLabel,
        includeDeep: !!payload.includeDeep,
        roundsPlayed: 0,
        invite: {
          isInviter: false,
          fromName: payload.fromName || "Your partner",
          expiresAt: payload.expiresAt,
        },
      });

      setCards((prev) => {
        const key = `invite:${roomId}:${payload.expiresAt}`;
        if (prev.some((card) => card.key === key)) return prev;

        return [
          ...prev,
          {
            key,
            type: "invite",
            isInviter: false,
            fromName: payload.fromName || "Your partner",
            topicLabel: payload.topicLabel,
            includeDeep: !!payload.includeDeep,
            status: "pending",
            expiresAt: payload.expiresAt,
            createdAt: Date.now(),
          },
        ];
      });
    };

    const onQuestion = (payload = {}) => {
      const currentId = conversationIdRef.current;
      if (!currentId) return;
      if (payload.roomId && payload.roomId !== currentId) return;

      const roomId = payload.roomId || currentId;

      setGame((prev) => {
        const base =
          prev && prev.roomId === roomId
            ? prev
            : {
              active: true,
              roomId,
              phase: "active",
              topic: null,
              topicLabel: payload.topicLabel,
              includeDeep: !!payload.includeDeep,
              roundsPlayed: 0,
            };

        return {
          ...base,
          active: true,
          phase: "active",
          roundsPlayed: payload.round,
          includeDeep: !!payload.includeDeep,
          current: payload,
        };
      });

      setCards((prev) =>
        upsertQuestionCard(prev, roomId, payload, payload.includeDeep)
      );
    };

    const onClosed = (payload = {}) => {
      const currentId = conversationIdRef.current;
      if (!currentId) return;
      if (payload.roomId && payload.roomId !== currentId) return;

      setGame(null);

      setCards((prev) => {
        const inviteStatus =
          payload.reason === "invite-expired"
            ? "expired"
            : payload.reason === "declined"
              ? "declined"
              : "closed";
        const settled = prev.map((card) => {
          if (card.type === "question" && card.active) {
            return { ...card, active: false };
          }
          if (card.type === "invite" && (card.status === "pending" || card.status === "accepting")) {
            return { ...card, status: inviteStatus };
          }
          return card;
        });

        if (payload.silent || !payload.message) return settled;

        return [
          ...settled,
          {
            key: `system:${++cardSeqRef.current}`,
            type: "system",
            text: payload.message,
            createdAt: Date.now(),
          },
        ];
      });
    };

    const onInviteDeclined = (payload = {}) => {
      const currentId = conversationIdRef.current;
      if (!currentId) return;
      if (payload.roomId && payload.roomId !== currentId) return;

      setGame(null);

      setCards((prev) => {
        const settled = prev.map((card) =>
          card.type === "invite" &&
            (card.status === "pending" || card.status === "accepting")
            ? { ...card, status: "declined" }
            : card
        );

        return [
          ...settled,
          {
            key: `system:${++cardSeqRef.current}`,
            type: "system",
            text: payload.message || "Your partner declined the invite.",
            createdAt: Date.now(),
          },
        ];
      });
    };

    const onError = (payload = {}) => {
      setCards((prev) =>
        prev.map((card) =>
          card.status === "accepting" ? { ...card, status: "pending" } : card
        )
      );
      showNotice(payload.message || "The game hit a snag. Please try again.", "error");
    };

    const onTopics = (payload = {}) => {
      if (Array.isArray(payload.topics)) setTopics(payload.topics);
    };

    const onMatchFound = ({ conversationId: convId } = {}) => {
      if (!convId) return;
      if (conversationIdRef.current && conversationIdRef.current !== convId) return;

      conversationIdRef.current = convId;
      setGame(null);
      setCards([]);
      // match-found is emitted after the server has re-joined this socket to
      // the room, so this is the safe point to resync a reconnect.
      socket.emit("qgame:state", { conversationId: convId });
    };

    const onDisconnect = (reason) => {
      if (reason === "io client disconnect") return;
      setGame(null);
      setCards((prev) =>
        prev.map((card) =>
          card.type === "question" && card.active ? { ...card, active: false } : card
        )
      );
    };

    socket.on("qgame:state", applySnapshot);
    socket.on("qgame:invite", onInvite);
    socket.on("qgame:question", onQuestion);
    socket.on("qgame:closed", onClosed);
    socket.on("qgame:invite-declined", onInviteDeclined);
    socket.on("qgame:error", onError);
    socket.on("qgame:topics", onTopics);
    socket.on("match-found", onMatchFound);
    socket.on("disconnect", onDisconnect);

    socket.emit("qgame:topics");
    if (conversationIdRef.current) {
      socket.emit("qgame:state", { conversationId: conversationIdRef.current });
    }

    return () => {
      socket.off("qgame:state", applySnapshot);
      socket.off("qgame:invite", onInvite);
      socket.off("qgame:question", onQuestion);
      socket.off("qgame:closed", onClosed);
      socket.off("qgame:invite-declined", onInviteDeclined);
      socket.off("qgame:error", onError);
      socket.off("qgame:topics", onTopics);
      socket.off("match-found", onMatchFound);
      socket.off("disconnect", onDisconnect);
    };
  }, [socket, showNotice]);

  // A new conversation starts with a clean card stream.
  useEffect(() => {
    setGame(null);
    setCards([]);
    setNotice(null);
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    if (socketRef.current && conversationId) {
      socketRef.current.emit("qgame:state", { conversationId });
    }
  }, [conversationId, socketRef]);

  useEffect(() => {
    if (isActive && !localEnded) return;

    setGame(null);
    setCards((prev) =>
      prev.map((card) => {
        if (card.type === "question" && card.active) return { ...card, active: false };
        if (card.type === "invite" && card.status === "pending") {
          return { ...card, status: "closed" };
        }
        return card;
      })
    );
  }, [isActive, localEnded]);

  // ── Invite countdown ─────────────────────────────────────────────────────
  const expiresAt = game?.phase === "invited" ? game.invite?.expiresAt : null;

  useEffect(() => {
    if (!expiresAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const secondsLeft = expiresAt
    ? Math.max(0, Math.ceil((expiresAt - now) / 1000))
    : null;

  // ── Actions ──────────────────────────────────────────────────────────────
  const emitGame = useCallback(
    (action, payload = {}) => {
      const id = conversationIdRef.current;
      if (!id) return;
      socketRef.current?.emit(`qgame:${action}`, {
        conversationId: id,
        ...payload,
      });
    },
    [socketRef]
  );

  const play = useCallback(
    ({ topic = null, includeDeep = false } = {}) =>
      emitGame("invite", { topic, includeDeep }),
    [emitGame]
  );

  const acceptInvite = useCallback(() => {
    setCards((prev) =>
      prev.map((card) =>
        card.type === "invite" && card.status === "pending"
          ? { ...card, status: "accepting" }
          : card
      )
    );
    emitGame("accept");
  }, [emitGame]);

  const declineInvite = useCallback(() => {
    setCards((prev) =>
      prev.map((card) =>
        card.type === "invite" && card.status === "pending"
          ? { ...card, status: "declined" }
          : card
      )
    );
    setGame(null);
    emitGame("decline");
  }, [emitGame]);

  const nextQuestion = useCallback(() => emitGame("next"), [emitGame]);
  const endGame = useCallback(() => emitGame("end"), [emitGame]);
  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    game,
    cards,
    topics,
    notice,
    secondsLeft,
    play,
    acceptInvite,
    declineInvite,
    nextQuestion,
    endGame,
    dismissNotice,
  };
};

export default useQuestionGame;
