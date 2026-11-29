"use client";

/**
 * ScrollAnimation — v4 (non-blocking progressive edition)
 * ────────────────────────────────────────────────────────
 * - Never blocks initial paint with a full-screen loading overlay.
 * - Loads frame 1 immediately with high priority, then batches remaining
 *   WebP frames during idle time so critical JS/CSS/fonts aren't starved.
 * - Idle-pauses the requestAnimationFrame loop when scroll settles.
 */

import { useEffect, useRef, useState } from "react";

const TOTAL_FRAMES = 120;
const INITIAL_EAGER_FRAMES = 12;
const BATCH_SIZE = 8;
const FRAME_PATH = (n: number) =>
  `/ezgif-65262e46052e95d2-webp/ezgif-frame-${String(n).padStart(3, "0")}.webp`;

const ANIMATION_SECTION_IDS = [
  "hero",
  "courses",
  "battle-arena",
  "level-up",
];

interface DrawGeometry {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

function computeGeometry(
  cw: number,
  ch: number,
  iw: number,
  ih: number
): DrawGeometry {
  const scale = Math.max(cw / iw, ch / ih);
  const sw = iw * scale;
  const sh = ih * scale;
  return { sx: (cw - sw) / 2, sy: (ch - sh) / 2, sw, sh };
}

export default function ScrollAnimation() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const imagesRef = useRef<HTMLImageElement[]>([]);
  const currentFrameRef = useRef(0);
  const targetFrameRef = useRef(0);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const geoRef = useRef<DrawGeometry | null>(null);
  const lastDrawnRef = useRef(-1);
  const rafRef = useRef<number>(0);
  const isAnimatingRef = useRef(false);

  const [isReady, setIsReady] = useState(false);

  const drawBlended = (floatIndex: number) => {
    const ctx = ctxRef.current;
    const geo = geoRef.current;
    if (!ctx || !geo) return;

    const clamped = Math.max(0, Math.min(TOTAL_FRAMES - 1, floatIndex));
    const floorIdx = Math.floor(clamped);
    const ceilIdx = Math.min(TOTAL_FRAMES - 1, floorIdx + 1);
    const frac = clamped - floorIdx;

    const imgA = imagesRef.current[floorIdx];
    const imgB = imagesRef.current[ceilIdx];

    if (!imgA?.complete || imgA.naturalWidth === 0) return;

    const { sx, sy, sw, sh } = geo;
    const cw = ctx.canvas.width;
    const ch = ctx.canvas.height;

    ctx.clearRect(0, 0, cw, ch);
    ctx.globalAlpha = 1;
    ctx.drawImage(imgA, sx, sy, sw, sh);

    if (frac > 0.01 && imgB?.complete && imgB.naturalWidth > 0) {
      ctx.globalAlpha = frac;
      ctx.drawImage(imgB, sx, sy, sw, sh);
    }

    ctx.globalAlpha = 1;
  };

  const startLoopRef = useRef<() => void>(() => {});

  // ─── Progressive Preload ──────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const images: HTMLImageElement[] = new Array(TOTAL_FRAMES);
    imagesRef.current = images;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const loadFrame = (i: number, priority: "high" | "low") => {
      if (cancelled || images[i]) return;
      const img = new Image();
      img.fetchPriority = priority;
      img.decoding = "async";
      img.onload = () => {
        if (cancelled) return;
        if ("decode" in img) {
          img.decode().catch(() => {});
        }
        if (i === 0) {
          setIsReady(true);
          const canvas = canvasRef.current;
          if (canvas && img.naturalWidth > 0) {
            geoRef.current = computeGeometry(
              canvas.width,
              canvas.height,
              img.naturalWidth,
              img.naturalHeight
            );
            drawBlended(currentFrameRef.current);
          }
        }
        startLoopRef.current();
      };
      img.src = FRAME_PATH(i + 1);
      images[i] = img;
    };

    // 1. Load frame 0 immediately so the background appears right away
    loadFrame(0, "high");

    // 2. Load initial scroll-ahead frames shortly after first paint
    const eagerTimer = setTimeout(() => {
      if (cancelled) return;
      for (let i = 1; i < INITIAL_EAGER_FRAMES; i++) {
        loadFrame(i, "low");
      }

      // 3. Load remaining frames in small batches to avoid saturating connections
      let nextIdx = INITIAL_EAGER_FRAMES;
      const scheduleBatch = () => {
        if (cancelled || nextIdx >= TOTAL_FRAMES) return;
        const end = Math.min(TOTAL_FRAMES, nextIdx + BATCH_SIZE);
        for (let i = nextIdx; i < end; i++) {
          loadFrame(i, "low");
        }
        nextIdx = end;
        if (nextIdx < TOTAL_FRAMES) {
          idleTimer = setTimeout(scheduleBatch, 120);
        }
      };
      idleTimer = setTimeout(scheduleBatch, 250);
    }, 100);

    return () => {
      cancelled = true;
      clearTimeout(eagerTimer);
      if (idleTimer) clearTimeout(idleTimer);
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // ─── Canvas setup + resize ────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    ctxRef.current = canvas.getContext("2d", {
      alpha: false,
      desynchronized: true,
    });

    const resize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;

      const ref = imagesRef.current.find(
        (img) => img?.complete && img.naturalWidth > 0
      );
      geoRef.current = ref
        ? computeGeometry(w, h, ref.naturalWidth, ref.naturalHeight)
        : null;

      drawBlended(currentFrameRef.current);
    };

    resize();
    window.addEventListener("resize", resize, { passive: true });
    return () => window.removeEventListener("resize", resize);
  }, []);

  // ─── Scroll → target frame (via Lenis) ───────────────────────────────────
  useEffect(() => {
    let cachedEnd = 0;
    let lastMeasureScroll = -1;

    const getEnd = (scrollY: number): number => {
      if (Math.abs(scrollY - lastMeasureScroll) > 200 || cachedEnd === 0) {
        let end = 0;
        for (const id of ANIMATION_SECTION_IDS) {
          const el = document.getElementById(id);
          if (el) {
            const bottom = el.offsetTop + el.offsetHeight;
            if (bottom > end) end = bottom;
          }
        }
        cachedEnd = end || window.innerHeight * 5;
        lastMeasureScroll = scrollY;
      }
      return cachedEnd;
    };

    const onScroll = ({ scroll }: { scroll: number }) => {
      const end = getEnd(scroll);
      const raw = scroll / Math.max(end, 1);
      const progress = Math.max(0, Math.min(1, raw));
      targetFrameRef.current = progress * (TOTAL_FRAMES - 1);
      startLoopRef.current();
    };

    let unsubscribe: (() => void) | null = null;

    const attach = () => {
      const lenis = window.__lenis;
      if (!lenis) return false;
      lenis.on("scroll", onScroll);
      unsubscribe = () => lenis.off("scroll", onScroll);
      onScroll({ scroll: lenis.scroll });
      return true;
    };

    if (!attach()) {
      const iv = setInterval(() => {
        if (attach()) clearInterval(iv);
      }, 50);
      return () => {
        clearInterval(iv);
        unsubscribe?.();
      };
    }
    return () => unsubscribe?.();
  }, []);

  // ─── On-demand RAF render loop (idles when settled) ───────────────────────
  useEffect(() => {
    const animate = () => {
      const target = targetFrameRef.current;
      const current = currentFrameRef.current;
      const diff = target - current;
      const absDiff = Math.abs(diff);

      const factor = absDiff > 8 ? 0.22 : absDiff > 2 ? 0.16 : 0.10;
      const next = absDiff < 0.015 ? target : current + diff * factor;
      currentFrameRef.current = next;

      if (Math.abs(next - lastDrawnRef.current) >= 0.008) {
        lastDrawnRef.current = next;
        drawBlended(next);
      }

      if (absDiff < 0.015) {
        isAnimatingRef.current = false;
        return;
      }

      rafRef.current = requestAnimationFrame(animate);
    };

    startLoopRef.current = () => {
      if (isAnimatingRef.current) return;
      isAnimatingRef.current = true;
      rafRef.current = requestAnimationFrame(animate);
    };

    return () => {
      cancelAnimationFrame(rafRef.current);
      isAnimatingRef.current = false;
    };
  }, []);

  return (
    <>
      <div
        ref={wrapperRef}
        aria-hidden="true"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1,
          pointerEvents: "none",
          opacity: isReady ? 1 : 0,
          transition: "opacity 0.6s ease",
          willChange: "opacity",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
          }}
          aria-hidden="true"
        />
      </div>

      <div
        aria-hidden="true"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 2,
          pointerEvents: "none",
          background: [
            "linear-gradient(to bottom, rgba(5,5,8,0.60) 0%, transparent 20%)",
            "linear-gradient(to top,    rgba(5,5,8,0.75) 0%, transparent 32%)",
            "linear-gradient(to right,  rgba(5,5,8,0.30) 0%, transparent 14%, transparent 86%, rgba(5,5,8,0.30) 100%)",
          ].join(", "),
        }}
      />

      <style>{`
        canvas[aria-hidden="true"] {
          filter: blur(1px);
        }
      `}</style>
    </>
  );
}
