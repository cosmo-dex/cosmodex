"use client";

import { useEffect, useRef } from "react";

const TOTAL_FRAMES = 120;
const MAX_CONCURRENT_LOADS = 4;
const FRAME_PATH = (index: number) =>
  "/ezgif-65262e46052e95d2-webp/ezgif-frame-" + String(index + 1).padStart(3, "0") + ".webp";
const ANIMATION_SECTION_IDS = ["hero", "courses", "battle-arena", "level-up"];

export default function ScrollAnimation() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { alpha: false, desynchronized: true });
    if (!canvas || !ctx) return;

    const sections = ANIMATION_SECTION_IDS.flatMap((id) => {
      const section = document.getElementById(id);
      return section ? [section] : [];
    });
    const frames: Array<HTMLImageElement | undefined> = new Array(TOTAL_FRAMES);
    const requested = new Set<number>();
    const pending = new Set<HTMLImageElement>();
    let animationEnd = 1;
    let current = 0;
    let target = 0;
    let direction = 1;
    let animationFrame = 0;
    let hasScrolled = false;
    let lastBase: HTMLImageElement | undefined;
    let lastBlend: HTMLImageElement | undefined;
    let lastFraction = -1;

    const draw = (position: number) => {
      const floor = Math.floor(position);
      const ceiling = Math.min(floor + 1, TOTAL_FRAMES - 1);
      let base = frames[floor];
      // Keep a nearby decoded frame visible during fast jumps or failed requests.
      for (let distance = 1; !base && distance < TOTAL_FRAMES; distance++) {
        base = frames[floor - distance] ?? frames[floor + distance];
      }
      if (!base) return;

      const blend = base === frames[floor] && ceiling !== floor ? frames[ceiling] : undefined;
      const fraction = blend ? position - floor : 0;
      if (base === lastBase && blend === lastBlend && Math.abs(fraction - lastFraction) < 0.008) return;
      lastBase = base;
      lastBlend = blend;
      lastFraction = fraction;

      const scale = Math.max(canvas.width / base.naturalWidth, canvas.height / base.naturalHeight);
      const width = base.naturalWidth * scale;
      const height = base.naturalHeight * scale;
      const x = (canvas.width - width) / 2;
      const y = (canvas.height - height) / 2;

      ctx.drawImage(base, x, y, width, height);
      if (blend && fraction > 0.01) {
        ctx.globalAlpha = fraction;
        ctx.drawImage(blend, x, y, width, height);
        ctx.globalAlpha = 1;
      }
      canvas.style.opacity = "1";
    };

    const scheduleDraw = () => {
      if (!animationFrame) animationFrame = requestAnimationFrame(animate);
    };

    const loadNearbyFrames = () => {
      if (!hasScrolled || pending.size >= MAX_CONCURRENT_LOADS) return;

      const frame = Math.floor(target);
      const indices = [frame, frame + 1, Math.floor(current), Math.ceil(current)];
      // Prioritize the visible blend and the frames ahead of the scroll direction.
      for (let distance = 1; distance <= 8; distance++) {
        indices.push(frame + distance * direction);
        if (distance <= 3) indices.push(frame - distance * direction);
      }

      for (const index of indices) {
        if (pending.size >= MAX_CONCURRENT_LOADS) break;
        if (index < 0 || index >= TOTAL_FRAMES || requested.has(index)) continue;

        requested.add(index);
        const image = new Image();
        pending.add(image);
        image.fetchPriority = "low";
        image.onload = image.onerror = () => {
          pending.delete(image);
          if (image.naturalWidth) frames[index] = image;
          scheduleDraw();
        };
        image.src = FRAME_PATH(index);
      }
    };

    function animate() {
      animationFrame = 0;
      const difference = target - current;
      const distance = Math.abs(difference);
      const factor = distance > 8 ? 0.22 : distance > 2 ? 0.16 : 0.10;
      current = distance < 0.015 ? target : current + difference * factor;
      loadNearbyFrames();
      draw(current);
      if (current !== target) scheduleDraw();
    }

    const updateTarget = () => {
      const next = Math.max(0, Math.min(1, window.scrollY / animationEnd)) * (TOTAL_FRAMES - 1);
      if (next !== target) {
        direction = next > target ? 1 : -1;
        target = next;
        hasScrolled = true;
        scheduleDraw();
      }
    };

    const measureSections = () => {
      const scrollY = window.scrollY;
      animationEnd = Math.max(1, ...sections.map((section) => section.getBoundingClientRect().bottom + scrollY));
      updateTarget();
    };

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      lastBase = undefined;
      measureSections();
      draw(current);
    };

    resize();
    const observer = new ResizeObserver(measureSections);
    sections.forEach((section) => observer.observe(section));
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("scroll", updateTarget, { passive: true });

    return () => {
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", updateTarget);
      for (const image of pending) {
        image.onload = null;
        image.onerror = null;
      }
      canvas.style.opacity = "0";
    };
  }, []);

  return (
    <>
      <div
        aria-hidden="true"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1,
          pointerEvents: "none",
          background: "center / cover no-repeat url(" + FRAME_PATH(0) + ")",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            width: "100%",
            height: "100%",
            display: "block",
            opacity: 0,
            filter: "blur(1px)",
          }}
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
            "linear-gradient(to top, rgba(5,5,8,0.75) 0%, transparent 32%)",
            "linear-gradient(to right, rgba(5,5,8,0.30) 0%, transparent 14%, transparent 86%, rgba(5,5,8,0.30) 100%)",
          ].join(", "),
        }}
      />
    </>
  );
}
