"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import Lenis from "lenis";

// Extend window type cleanly
declare global {
  interface Window {
    __lenis?: Lenis;
  }
}

export default function SmoothScroll() {
  const pathname = usePathname();
  const isLandingRoute = pathname === "/" || pathname === "/landing";

  useEffect(() => {
    if (!isLandingRoute) return;

    if (typeof window !== "undefined" && !window.location.hash.toLowerCase().startsWith("#ch-")) {
      window.scrollTo(0, 0);
    }

    const lenis = new Lenis({
      duration: 1.4,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)), // expo ease-out
      orientation: "vertical",
      smoothWheel: true,
      touchMultiplier: 1.5,
    });

    window.__lenis = lenis;

    if (typeof window !== "undefined" && !window.location.hash.toLowerCase().startsWith("#ch-")) {
      lenis.scrollTo(0, { immediate: true });
    }

    let rafId = 0;
    function raf(time: number) {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    }
    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
      window.__lenis = undefined;
    };
  }, [isLandingRoute]);

  useEffect(() => {
    if (typeof window !== "undefined" && !window.location.hash.toLowerCase().startsWith("#ch-")) {
      window.scrollTo(0, 0);
      if (window.__lenis) {
        window.__lenis.scrollTo(0, { immediate: true });
      }
    }
  }, [pathname]);

  return null;
}
