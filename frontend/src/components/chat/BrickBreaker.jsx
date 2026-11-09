import { useEffect, useRef, useState } from "react";
import { Heart } from "lucide-react";

// Logical playfield (portrait). The canvas is scaled to fit its container.
const LOGO_SRC = "/logo.png";
const LOGO_H = 140;      // logo height in game units (the board is 540 tall)
const LOGO_ALPHA = 0.28; // 0 = invisible, 1 = fully solid

const W = 360;
const H = 540;

const COLS = 10;
const BRICK_SIDE = 12;
const BRICK_GAP = 3;
const BRICK_H = 14;
const BRICK_TOP = 28;
const BRICK_W = (W - BRICK_SIDE * 2 - BRICK_GAP * (COLS - 1)) / COLS;

const MAX_SCALE = 1.4; // keeps the board from getting huge on big monitors

const PADDLE_W = 76;
const PADDLE_H = 12;
const PADDLE_Y = H - 34;
const BALL_R = 6;
const MAX_BOUNCE = Math.PI / 3;
const BASE_SPEED = 4.6; // px per 60fps frame
const LEVEL_SPEEDUP = 0.5;
const START_LIVES = 3;
const STORAGE_KEY = "gchat_brickbreaker_best";

const EMPTY = 0;
const STANDARD = 1;
const DURABLE = 2; // two hits
const STEEL = 9; // indestructible

const ROW_COLORS = ["#34D399", "#10B981", "#14B8A6", "#06B6D4", "#38BDF8", "#818CF8"];

const LEVELS = [
  [
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  ],
  [
    [0, 0, 0, 0, 2, 2, 0, 0, 0, 0],
    [0, 0, 0, 2, 1, 1, 2, 0, 0, 0],
    [0, 0, 2, 1, 1, 1, 1, 2, 0, 0],
    [0, 2, 1, 1, 2, 2, 1, 1, 2, 0],
    [2, 1, 1, 1, 1, 1, 1, 1, 1, 2],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  ],
  [
    [9, 1, 2, 1, 9, 9, 1, 2, 1, 9],
    [1, 9, 1, 2, 1, 1, 2, 1, 9, 1],
    [2, 1, 9, 1, 2, 2, 1, 9, 1, 2],
    [1, 2, 1, 9, 1, 1, 9, 1, 2, 1],
    [9, 1, 2, 1, 9, 9, 1, 2, 1, 9],
    [1, 1, 1, 2, 1, 1, 2, 1, 1, 1],
  ],
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const readBest = () => {
  try {
    return parseInt(localStorage.getItem(STORAGE_KEY) || "0", 10) || 0;
  } catch {
    return 0;
  }
};

const writeBest = (n) => {
  try {
    localStorage.setItem(STORAGE_KEY, String(n));
  } catch {
    /* storage may be blocked */
  }
};

const buildBricks = (levelIndex) => {
  const bricks = [];
  LEVELS[levelIndex].forEach((row, r) => {
    row.forEach((type, c) => {
      if (type === EMPTY) return;
      const hp = type === DURABLE ? 2 : type === STEEL ? Infinity : 1;
      bricks.push({
        x: BRICK_SIDE + c * (BRICK_W + BRICK_GAP),
        y: BRICK_TOP + r * (BRICK_H + BRICK_GAP),
        type,
        hp,
        maxHp: hp,
        row: r,
        alive: true,
      });
    });
  });
  return bricks;
};

/**
 * Brick Breaker mini game shown while waiting for a match.
 * - Touch: drag anywhere to move the paddle, tap to launch.
 * - Mouse: move to steer, click to launch. Keyboard: arrows + space.
 * `frozen` stops the game and ignores input (used when a match is found).
 */
export default function BrickBreaker({ frozen = false }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const frozenRef = useRef(frozen);
  const [boxW, setBoxW] = useState(null);
  const [hud, setHud] = useState(() => ({
    level: 1,
    score: 0,
    best: readBest(),
    lives: START_LIVES,
  }));

  useEffect(() => {
    frozenRef.current = frozen;
  }, [frozen]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const ctx = canvas ? canvas.getContext("2d") : null;
    if (!canvas || !wrap || !ctx) return undefined;

    const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;

    const logo = new Image();
    let logoReady = false;
    logo.onload = () => {
      logoReady = true;
    };
    logo.src = LOGO_SRC;

    const g = {
      state: "ready", // ready | playing | paused | cleared | over | won
      pausedFrom: "playing",
      level: 0,
      score: 0,
      best: readBest(),
      lives: START_LIVES,
      speed: BASE_SPEED,
      bricks: buildBricks(0),
      paddle: { x: (W - PADDLE_W) / 2, y: PADDLE_Y, w: PADDLE_W, h: PADDLE_H },
      ball: { x: W / 2, y: PADDLE_Y - BALL_R - 1, dx: 0, dy: 0 },
      keys: { left: false, right: false },
      pointer: null,
      view: { scale: 1, dpr: 1 },
      last: 0,
      raf: 0,
    };

    /* ---------- HUD / persistence ---------- */
    const syncHud = () =>
      setHud({
        level: g.level + 1,
        score: g.score,
        best: Math.max(g.best, g.score),
        lives: g.lives,
      });

    const saveBest = () => {
      if (g.score > g.best) {
        g.best = g.score;
        writeBest(g.best);
      }
    };

    /* ---------- game flow ---------- */
    const dock = () => {
      g.ball.dx = 0;
      g.ball.dy = 0;
      g.ball.x = g.paddle.x + g.paddle.w / 2;
      g.ball.y = g.paddle.y - BALL_R - 1;
      g.state = "ready";
    };

    const launch = () => {
      const angle = -Math.PI / 2 + (Math.random() * 0.5 - 0.25);
      g.ball.dx = Math.cos(angle) * g.speed;
      g.ball.dy = Math.sin(angle) * g.speed;
      g.state = "playing";
    };

    const loseLife = () => {
      g.lives -= 1;
      if (g.lives <= 0) {
        g.lives = 0;
        g.state = "over";
        saveBest();
      } else {
        dock();
      }
      syncHud();
    };

    const nextLevel = () => {
      g.level += 1;
      g.speed = BASE_SPEED + g.level * LEVEL_SPEEDUP;
      g.bricks = buildBricks(g.level);
      dock();
      syncHud();
    };

    const restart = () => {
      g.level = 0;
      g.score = 0;
      g.lives = START_LIVES;
      g.speed = BASE_SPEED;
      g.bricks = buildBricks(0);
      g.paddle.x = (W - PADDLE_W) / 2;
      dock();
      syncHud();
    };

    const action = () => {
      if (frozenRef.current) return;
      switch (g.state) {
        case "ready":
          launch();
          break;
        case "cleared":
          nextLevel();
          break;
        case "over":
        case "won":
          restart();
          break;
        case "paused":
          g.state = g.pausedFrom;
          g.last = 0;
          break;
        default:
          break;
      }
    };

    /* ---------- physics ---------- */
    const keepAngle = () => {
      // Avoid a ball that bounces almost horizontally forever.
      const b = g.ball;
      const minY = g.speed * 0.28;
      if (Math.abs(b.dy) < minY) {
        b.dy = (b.dy < 0 ? -1 : 1) * minY;
        const dxMag = Math.sqrt(Math.max(g.speed * g.speed - b.dy * b.dy, 0));
        b.dx = (b.dx < 0 ? -1 : 1) * dxMag;
      }
    };

    const paddleHit = () => {
      const b = g.ball;
      const p = g.paddle;
      if (b.dy <= 0) return;
      if (
        b.y + BALL_R >= p.y &&
        b.y <= p.y + p.h * 0.5 &&
        b.x + BALL_R >= p.x &&
        b.x - BALL_R <= p.x + p.w
      ) {
        const rel = clamp((b.x - (p.x + p.w / 2)) / (p.w / 2), -1, 1);
        const angle = rel * MAX_BOUNCE;
        b.dx = g.speed * Math.sin(angle);
        b.dy = -g.speed * Math.cos(angle);
        b.y = p.y - BALL_R - 0.5;
      }
    };

    const damage = (br) => {
      if (br.type === STEEL) return;
      br.hp -= 1;
      if (br.hp <= 0) {
        br.alive = false;
        g.score += br.type === DURABLE ? 30 : 10 + g.level * 5;
      } else {
        g.score += 5;
      }
      syncHud();
    };

    const brickHit = () => {
      const b = g.ball;
      for (const br of g.bricks) {
        if (!br.alive) continue;
        if (
          b.x + BALL_R < br.x ||
          b.x - BALL_R > br.x + BRICK_W ||
          b.y + BALL_R < br.y ||
          b.y - BALL_R > br.y + BRICK_H
        ) {
          continue;
        }
        const cx = br.x + BRICK_W / 2;
        const cy = br.y + BRICK_H / 2;
        const ox = BRICK_W / 2 + BALL_R - Math.abs(b.x - cx);
        const oy = BRICK_H / 2 + BALL_R - Math.abs(b.y - cy);
        if (ox < oy) {
          const left = b.x < cx;
          b.dx = left ? -Math.abs(b.dx) : Math.abs(b.dx);
          b.x += left ? -ox : ox;
        } else {
          const above = b.y < cy;
          b.dy = above ? -Math.abs(b.dy) : Math.abs(b.dy);
          b.y += above ? -oy : oy;
        }
        damage(br);
        keepAngle();
        return true;
      }
      return false;
    };

    const breakableLeft = () => g.bricks.some((br) => br.alive && br.type !== STEEL);

    const movePaddle = (dt) => {
      const p = g.paddle;
      if (g.keys.left) p.x -= 6 * dt;
      if (g.keys.right) p.x += 6 * dt;
      p.x = clamp(p.x, 0, W - p.w);
    };

    const updateBall = (dt) => {
      const b = g.ball;
      const travel = Math.hypot(b.dx, b.dy) * dt;
      const steps = Math.max(1, Math.ceil(travel / (BALL_R * 0.8)));
      const sdt = dt / steps;

      for (let i = 0; i < steps; i += 1) {
        b.x += b.dx * sdt;
        b.y += b.dy * sdt;

        if (b.x - BALL_R <= 0) {
          b.x = BALL_R;
          b.dx = Math.abs(b.dx);
          keepAngle();
        } else if (b.x + BALL_R >= W) {
          b.x = W - BALL_R;
          b.dx = -Math.abs(b.dx);
          keepAngle();
        }
        if (b.y - BALL_R <= 0) {
          b.y = BALL_R;
          b.dy = Math.abs(b.dy);
          keepAngle();
        }

        paddleHit();

        if (brickHit() && !breakableLeft()) {
          if (g.level >= LEVELS.length - 1) {
            g.state = "won";
            saveBest();
          } else {
            g.state = "cleared";
          }
          syncHud();
          return;
        }

        if (b.y - BALL_R > H) {
          loseLife();
          return;
        }
      }
    };

    /* ---------- drawing ---------- */
    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    const drawBrick = (br) => {
      const damaged = br.type === DURABLE && br.hp < br.maxHp;
      let fill;
      if (br.type === STEEL) fill = "#334155";
      else if (br.type === DURABLE) fill = damaged ? "#64748B" : "#94A3B8";
      else fill = ROW_COLORS[br.row % ROW_COLORS.length];

      ctx.fillStyle = fill;
      roundRect(br.x, br.y, BRICK_W, BRICK_H, 3);
      ctx.fill();
      if (br.type === STEEL) {
        ctx.strokeStyle = "#475569";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.fillStyle = "rgba(255,255,255,0.2)";
      ctx.fillRect(br.x + 2, br.y + 2, BRICK_W - 4, 2);

      if (damaged) {
        ctx.strokeStyle = "rgba(0,0,0,0.5)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(br.x + BRICK_W * 0.3, br.y + 2);
        ctx.lineTo(br.x + BRICK_W * 0.45, br.y + BRICK_H - 2);
        ctx.moveTo(br.x + BRICK_W * 0.7, br.y + 2);
        ctx.lineTo(br.x + BRICK_W * 0.55, br.y + BRICK_H - 2);
        ctx.stroke();
      }

      if (br.type === STEEL) {
        ctx.fillStyle = "rgba(0,0,0,0.4)";
        ctx.beginPath();
        ctx.arc(br.x + 4, br.y + 4, 1.2, 0, Math.PI * 2);
        ctx.arc(br.x + BRICK_W - 4, br.y + 4, 1.2, 0, Math.PI * 2);
        ctx.arc(br.x + 4, br.y + BRICK_H - 4, 1.2, 0, Math.PI * 2);
        ctx.arc(br.x + BRICK_W - 4, br.y + BRICK_H - 4, 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const drawPaddle = () => {
      const p = g.paddle;
      ctx.save();
      ctx.shadowColor = "rgba(16,185,129,0.65)";
      ctx.shadowBlur = 14;
      const grad = ctx.createLinearGradient(0, p.y, 0, p.y + p.h);
      grad.addColorStop(0, "#6EE7B7");
      grad.addColorStop(1, "#059669");
      ctx.fillStyle = grad;
      roundRect(p.x, p.y, p.w, p.h, 6);
      ctx.fill();
      ctx.restore();
    };

    const drawBall = () => {
      const b = g.ball;
      ctx.save();
      ctx.shadowColor = "rgba(110,231,183,0.9)";
      ctx.shadowBlur = 12;
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const overlay = (title, sub, color = "#34D399") => {
      ctx.fillStyle = "rgba(13,15,18,0.78)";
      ctx.fillRect(0, 0, W, H);
      ctx.textAlign = "center";
      ctx.fillStyle = color;
      ctx.font = "700 26px Sora, system-ui, sans-serif";
      ctx.fillText(title, W / 2, H / 2 - 6);
      ctx.fillStyle = "#9CA3AF";
      ctx.font = "500 13px Sora, system-ui, sans-serif";
      ctx.fillText(sub, W / 2, H / 2 + 20);
    };

    const draw = () => {
      const s = g.view.scale * g.view.dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(s, 0, 0, s, 0, 0);

      if (logoReady && logo.naturalHeight) {
        const lw = (logo.naturalWidth / logo.naturalHeight) * LOGO_H;
        ctx.save();
        ctx.globalAlpha = LOGO_ALPHA;
        ctx.drawImage(logo, (W - lw) / 2, (H - LOGO_H) / 2, lw, LOGO_H);
        ctx.restore();
      }

      for (const br of g.bricks) {
        if (br.alive) drawBrick(br);
      }
      drawPaddle();
      drawBall();

      if (g.state === "ready") {
        ctx.textAlign = "center";
        ctx.fillStyle = "rgba(167,243,208,0.8)";
        ctx.font = "600 12px Sora, system-ui, sans-serif";
        ctx.fillText(
          coarse ? "Drag to move · Tap to launch" : "Move mouse · Click to launch",
          W / 2,
          H - 72
        );
      } else if (g.state === "paused") {
        overlay("Paused", "Tap to resume");
      } else if (g.state === "cleared") {
        overlay(`Level ${g.level + 1} cleared!`, "Tap to continue");
      } else if (g.state === "over") {
        overlay("Game over", `Score ${g.score} · tap to retry`, "#F87171");
      } else if (g.state === "won") {
        overlay("You win!", `Score ${g.score} · tap to play again`, "#FCD34D");
      }
    };

    /* ---------- loop ---------- */
    const loop = (ts) => {
      g.raf = requestAnimationFrame(loop);
      // Normalise to 60fps so 90/120Hz phones don't run the game faster.
      const dt = g.last ? Math.min((ts - g.last) / 16.667, 2.5) : 1;
      g.last = ts;

      if (!frozenRef.current) {
        if (g.state === "ready" || g.state === "playing") movePaddle(dt);
        if (g.state === "ready") {
          g.ball.x = g.paddle.x + g.paddle.w / 2;
          g.ball.y = g.paddle.y - BALL_R - 1;
        } else if (g.state === "playing") {
          updateBall(dt);
        }
      }
      draw();
    };

    /* ---------- sizing ---------- */
    const fit = () => {
      const box = wrap.getBoundingClientRect();
      if (box.width < 10 || box.height < 10) return;
      const scale = Math.min(box.width / W, box.height / H, MAX_SCALE);
      const cssW = Math.floor(W * scale);
      const cssH = Math.floor(H * scale);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      g.view = { scale: cssW / W, dpr };
      setBoxW(cssW);
    };

    /* ---------- input ---------- */
    const onDown = (e) => {
      if (frozenRef.current) return;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* not supported */
      }
      g.pointer = {
        id: e.pointerId,
        type: e.pointerType,
        sx: e.clientX,
        sy: e.clientY,
        px: g.paddle.x,
        moved: false,
        t: performance.now(),
      };
      if (e.pointerType === "mouse") action();
    };

    const onMove = (e) => {
      if (frozenRef.current) return;
      if (g.state !== "ready" && g.state !== "playing") return;
      const rect = canvas.getBoundingClientRect();
      const k = rect.width / W;
      if (!k) return;

      if (e.pointerType === "mouse") {
        g.paddle.x = clamp((e.clientX - rect.left) / k - g.paddle.w / 2, 0, W - g.paddle.w);
        return;
      }
      const p = g.pointer;
      if (!p || p.id !== e.pointerId) return;
      const dx = e.clientX - p.sx;
      if (Math.abs(dx) > 8 || Math.abs(e.clientY - p.sy) > 8) p.moved = true;
      g.paddle.x = clamp(p.px + dx / k, 0, W - g.paddle.w);
    };

    const onUp = () => {
      const p = g.pointer;
      g.pointer = null;
      if (frozenRef.current || !p || p.type === "mouse") return;
      if (!p.moved && performance.now() - p.t < 500) action();
    };

    const onCancel = () => {
      g.pointer = null;
    };

    const onKeyDown = (e) => {
      if (e.key === "ArrowLeft") {
        g.keys.left = true;
        e.preventDefault();
      } else if (e.key === "ArrowRight") {
        g.keys.right = true;
        e.preventDefault();
      } else if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) action();
      }
    };

    const onKeyUp = (e) => {
      if (e.key === "ArrowLeft") g.keys.left = false;
      if (e.key === "ArrowRight") g.keys.right = false;
    };

    const onVisibility = () => {
      if (document.hidden && g.state === "playing") {
        g.pausedFrom = "playing";
        g.state = "paused";
      }
    };

    const onContextMenu = (e) => e.preventDefault();

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);

    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onCancel);
    canvas.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    document.addEventListener("visibilitychange", onVisibility);

    syncHud();
    g.raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(g.raf);
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("visibilitychange", onVisibility);
      saveBest();
    };
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex shrink-0 items-center justify-between self-center px-1 pb-2 text-[11px] font-semibold tracking-wider text-[#6B7280]"
        style={{ width: boxW ?? "100%" }}
      >
        <span>
          LEVEL <b className="text-white">{hud.level}</b>
        </span>
        <span>
          SCORE <b className="text-emerald-400">{hud.score}</b>
        </span>
        <span>
          BEST <b className="text-white">{Math.max(hud.best, hud.score)}</b>
        </span>
        <span className="flex gap-0.5" aria-label={`${hud.lives} lives left`}>
          {Array.from({ length: START_LIVES }).map((_, i) => (
            <Heart
              key={i}
              size={14}
              className={i < hud.lives ? "fill-emerald-400 text-emerald-400" : "text-white/20"}
            />
          ))}
        </span>
      </div>

      <div ref={wrapRef} className="relative min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          aria-label="Brick breaker mini game"
          style={{
            position: "absolute",
            inset: 0,
            margin: "auto",
            display: "block",
            touchAction: "none",
            userSelect: "none",
            WebkitTapHighlightColor: "transparent",
            borderRadius: 16,
            background:
              "radial-gradient(circle at 50% 0%, rgba(16,185,129,0.10), transparent 60%), radial-gradient(circle at 50% 50%, rgba(16,185,129,0.08), transparent 42%), #0B0D10",
            boxShadow: "0 0 0 1px rgba(16,185,129,0.35), 0 0 28px rgba(16,185,129,0.10)",
          }}
        />
      </div>
    </div>
  );
}