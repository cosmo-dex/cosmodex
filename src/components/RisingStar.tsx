'use client';

import { useEffect, useRef } from 'react';

interface RisingStarsProps {
  size?: number;
  width?: number;
  height?: number;
  speed?: number;
}

interface Star {
  x: number;
  y: number;
  radius: number;
  speedY: number;
  opacity: number;
}

/**
 * Lightweight canvas-based rising starfield replacing the heavy 3,500+ CSS
 * box-shadow implementation. Pauses automatically when off-screen or hidden.
 */
export default function RisingStars({
  size = 1024,
  speed = 2.2,
}: RisingStarsProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Cap particle count to keep GPU/CPU overhead minimal while preserving visual density
    const count = Math.min(90, Math.max(30, Math.round(size / 14)));
    let w = canvas.offsetWidth || window.innerWidth;
    let h = canvas.offsetHeight || Math.round(window.innerHeight * 0.45);
    canvas.width = w;
    canvas.height = h;

    const stars: Star[] = Array.from({ length: count }, (_, i) => {
      const tier = i % 7 === 0 ? 1.6 : i % 3 === 0 ? 1.1 : 0.7;
      return {
        x: Math.random() * w,
        y: Math.random() * h,
        radius: tier,
        speedY: (0.15 + tier * 0.12) * speed,
        opacity: 0.25 + Math.random() * 0.65,
      };
    });

    const drawFrame = (advance: boolean) => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        if (advance) {
          s.y -= s.speedY;
          if (s.y < -4) {
            s.y = h + 4;
            s.x = Math.random() * w;
          }
        }
        ctx.globalAlpha = s.opacity;
        ctx.fillRect(s.x, s.y, s.radius * 2, s.radius * 2);
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      w = canvas.offsetWidth || window.innerWidth;
      h = canvas.offsetHeight || Math.round(window.innerHeight * 0.45);
      canvas.width = w;
      canvas.height = h;
      drawFrame(false);
    };

    window.addEventListener('resize', resize, { passive: true });

    if (prefersReducedMotion) {
      drawFrame(false);
      return () => window.removeEventListener('resize', resize);
    }

    let rafId = 0;
    let isVisible = true;

    const tick = () => {
      if (!isVisible || document.hidden) {
        rafId = 0;
        return;
      }
      drawFrame(true);
      rafId = requestAnimationFrame(tick);
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        isVisible = entry.isIntersecting;
        if (isVisible && !rafId && !document.hidden) {
          rafId = requestAnimationFrame(tick);
        }
      },
      { threshold: 0 }
    );
    observer.observe(canvas);

    const onVisibility = () => {
      if (!document.hidden && isVisible && !rafId) {
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
    };
  }, [size, speed]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 w-screen h-[45vh] pointer-events-none z-0"
    />
  );
}
