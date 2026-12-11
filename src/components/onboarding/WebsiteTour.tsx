"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Rocket,
  Swords,
  ChevronRight,
  Menu,
} from "lucide-react";

/* ───────────────────── Tour Step Data ───────────────────── */

interface TourStep {
  id: string;
  selector: string; // DOM selector to highlight
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  description: string;
  gradient: string;
  glowColor: string;
  accentColor: string;
  particleColor: string;
}

const MOBILE_MENU_STEP: TourStep = {
  id: "menu",
  selector: "button[aria-label='Open menu'], button[aria-label='Close menu']",
  icon: <Menu className="size-[24px]" />,
  title: "Navigation Menu",
  subtitle: "Explore CosmoDex",
  description:
    "Tap the highlighted menu button here to open navigation links, courses, battles, and sign up.",
  gradient: "from-violet-400 via-fuchsia-500 to-purple-600",
  glowColor: "rgba(168, 85, 247, 0.4)",
  accentColor: "#C084FC",
  particleColor: "#E879F9",
};

const TOUR_STEPS: TourStep[] = [
  {
    id: "login",
    selector: "a[href='/onboarding']",
    icon: <Rocket className="size-[24px]" />,
    title: "Welcome to CosmoDex!",
    subtitle: "Start Your Cosmic Journey",
    description:
      "Click here to register or log in. Once you're in, you can start battling other coders!",
    gradient: "from-emerald-400 via-cyan-500 to-blue-600",
    glowColor: "rgba(16, 185, 129, 0.4)",
    accentColor: "#10B981",
    particleColor: "#34D399",
  },
  {
    id: "battle",
    selector: "a[href='/battle']",
    icon: <Swords className="size-[24px]" />,
    title: "Battle Arena",
    subtitle: "Compete against others",
    description: "Click here to enter the Battle Arena and test your coding skills against other developers in real-time!",
    gradient: "from-purple-400 via-pink-500 to-rose-600",
    glowColor: "rgba(236, 72, 153, 0.4)",
    accentColor: "#EC4899",
    particleColor: "#F472B6",
  }
];

/* ────────────── Step Indicator Dots ────────────── */

function StepIndicators({
  steps,
  current,
}: {
  steps: TourStep[];
  current: number;
}) {
  return (
    <div className="flex items-center gap-1.5">
      {steps.map((_, i) => (
        <div
          key={i}
          className="rounded-full transition-colors duration-300"
          style={{
            width: i === current ? 16 : 6,
            height: 6,
            background:
              i === current
                ? steps[current].accentColor
                : i < current
                  ? "rgba(255,255,255,0.4)"
                  : "rgba(255,255,255,0.15)",
            boxShadow:
              i === current
                ? `0 0 8px ${steps[current].glowColor}`
                : "none",
          }}
        />
      ))}
    </div>
  );
}

const TOUR_STORAGE_KEY = "cosmodex-tour-completed";

export default function WebsiteTour() {
  const [isVisible, setIsVisible] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);

  const steps = useMemo(
    () => (isMobile ? [MOBILE_MENU_STEP, ...TOUR_STEPS] : TOUR_STEPS),
    [isMobile]
  );

  useEffect(() => {
    const checkViewport = () => setIsMobile(window.innerWidth < 768);
    checkViewport();
    window.addEventListener("resize", checkViewport);
    return () => window.removeEventListener("resize", checkViewport);
  }, []);

  // Measure the target element for the current step
  const measureTarget = useCallback(() => {
    if (!isVisible) return;
    const activeSteps = window.innerWidth < 768 ? [MOBILE_MENU_STEP, ...TOUR_STEPS] : TOUR_STEPS;
    const step = activeSteps[Math.min(currentStep, activeSteps.length - 1)];

    const isMobileViewport = window.innerWidth < 768;
    let el: Element | null = null;

    if (isMobileViewport) {
      const candidates = document.querySelectorAll(`header ${step.selector}`);
      for (const candidate of candidates) {
        const r = candidate.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && window.getComputedStyle(candidate).display !== "none") {
          el = candidate;
          break;
        }
      }
      if (!el) {
        const menuBtn = document.querySelector(
          "header button[aria-label='Open menu'], header button[aria-label='Close menu']"
        );
        if (menuBtn) {
          const r = menuBtn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            el = menuBtn;
          }
        }
      }
    } else {
      el = document.querySelector(step.selector);
      if (el && window.getComputedStyle(el).display === "none") {
        el = null;
      }
    }

    if (el) {
      const rect = el.getBoundingClientRect();
      // Ancestors (e.g. hidden md:flex nav) can hide `el` even when `el` itself is not `display: none`
      if (rect.width <= 0 || rect.height <= 0) {
        setTargetRect(null);
        return;
      }
      setTargetRect(rect);
      // Scroll into view gently if needed
      const isFullyVisible = (
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
        rect.right <= (window.innerWidth || document.documentElement.clientWidth)
      );
      if (!isFullyVisible) {
        el.scrollIntoView({ behavior: "instant", block: "nearest" });
      }
    } else {
      setTargetRect(null); // center fallback
    }
  }, [currentStep, isVisible]);

  useEffect(() => {
    const completed = localStorage.getItem(TOUR_STORAGE_KEY);
    if (!completed) {
      const timer = setTimeout(() => setIsVisible(true), 1200);
      return () => clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    let frame = 0;
    const scheduleMeasure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureTarget);
    };

    scheduleMeasure();
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, { capture: true, passive: true });
    const header = document.querySelector("header");
    const observer = new MutationObserver(scheduleMeasure);
    if (header) observer.observe(header, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
      observer.disconnect();
    };
  }, [isVisible, measureTarget]);

  const handleComplete = useCallback(() => {
    localStorage.setItem(TOUR_STORAGE_KEY, "true");
    if (window.innerWidth < 768) {
      const closeBtn = document.querySelector("header button[aria-label='Close menu']") as HTMLElement | null;
      closeBtn?.click();
    }
    setIsVisible(false);
  }, []);

  const handleNext = useCallback(() => {
    if (currentStep < steps.length - 1) {
      if (window.innerWidth < 768 && steps[currentStep].id === "menu") {
        const openBtn = document.querySelector("header button[aria-label='Open menu']") as HTMLElement | null;
        openBtn?.click();
      }
      setCurrentStep((s) => s + 1);
    } else {
      handleComplete();
    }
  }, [currentStep, steps, handleComplete]);

  const handleSkip = useCallback(() => {
    handleComplete();
  }, [handleComplete]);

  useEffect(() => {
    if (!isVisible) return;
    const handleKey = (e: KeyboardEvent) => {
      const hasNativeAction = e.target instanceof HTMLElement &&
        e.target.closest("button, a, input, select, textarea, [contenteditable]");
      if (e.key === "ArrowRight" || (e.key === "Enter" && !hasNativeAction)) handleNext();
      if (e.key === "Escape") handleSkip();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isVisible, handleNext, handleSkip]);

  if (!isVisible) return null;

  const safeIndex = Math.min(currentStep, steps.length - 1);
  const step = steps[safeIndex];
  const isLastStep = safeIndex === steps.length - 1;

  const padding = 12;
  const margin = 16;
  let tooltipStyle: React.CSSProperties | undefined;
  if (targetRect && targetRect.width > 0 && targetRect.height > 0) {
    const width = Math.min(350, window.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(
      targetRect.left + (targetRect.width - width) / 2,
      window.innerWidth - width - margin,
    ));
    const below = targetRect.bottom + padding + margin;
    const above = targetRect.top - padding - margin;
    const availableBelow = window.innerHeight - below - margin;
    const availableAbove = above - margin;
    // Center the card in short viewports if neither side can fit its controls comfortably.
    if (availableBelow >= 260 || availableAbove >= 260) {
      tooltipStyle = availableBelow >= 260
        ? { top: below, left, width, maxHeight: availableBelow }
        : { bottom: window.innerHeight - above, left, width, maxHeight: availableAbove };
    }
  }

  return (
    <div className="fixed inset-0 z-[9999] pointer-events-none">
      <AnimatePresence>
        {isVisible && (
          <motion.div
            className="absolute inset-0 pointer-events-none"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4 }}
          >
            {/* Full screen clickable backdrop for skip (invisible, just catches clicks) */}
            <div 
              className="absolute inset-0 pointer-events-none" 
            />

            {/* Spotlight Hole and Overlay */}
            {targetRect ? (
              <motion.div
                className="absolute pointer-events-none border-4"
                style={{
                  borderColor: step.accentColor,
                  borderRadius: 16,
                  // The first box-shadow creates the dark overlay covering the rest of the screen.
                  // The subsequent ones create the neon glow.
                }}
                initial={false}
                animate={{
                  left: targetRect.left - padding,
                  top: targetRect.top - padding,
                  width: targetRect.width + padding * 2,
                  height: targetRect.height + padding * 2,
                  boxShadow: [
                    `0 0 0 9999px rgba(5, 2, 15, 0.85), 0 0 20px ${step.glowColor.replace(/[\d.]+\)$/, "0.6)")}`,
                    `0 0 0 9999px rgba(5, 2, 15, 0.85), 0 0 45px ${step.glowColor.replace(/[\d.]+\)$/, "1)")}`,
                    `0 0 0 9999px rgba(5, 2, 15, 0.85), 0 0 20px ${step.glowColor.replace(/[\d.]+\)$/, "0.6)")}`
                  ]
                }}
                transition={{ 
                  left: { type: "spring", stiffness: 300, damping: 30 },
                  top: { type: "spring", stiffness: 300, damping: 30 },
                  width: { type: "spring", stiffness: 300, damping: 30 },
                  height: { type: "spring", stiffness: 300, damping: 30 },
                  boxShadow: { duration: 1.5, repeat: Infinity, ease: "easeInOut" }
                }}
              />
            ) : (
              // Fallback overlay if no target is found
              <div 
                className="absolute inset-0 pointer-events-none" 
                style={{ background: "rgba(5, 2, 15, 0.85)" }} 
              />
            )}

            {/* Tour Tooltip Card */}
            <div
              className={
                tooltipStyle
                  ? "fixed inset-0 z-10 pointer-events-none"
                  : "fixed inset-0 z-10 flex items-center justify-center p-[16px] pointer-events-none"
              }
            >
            <motion.div
              data-lenis-prevent-wheel
              className={
                tooltipStyle
                  ? "absolute z-10 overflow-y-auto overscroll-contain pointer-events-auto"
                  : "relative z-10 w-full max-w-[350px] max-h-[calc(100dvh-32px)] overflow-y-auto overscroll-contain pointer-events-auto"
              }
              style={tooltipStyle}
              initial={{ opacity: 0, y: 20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ type: "spring", stiffness: 300, damping: 25 }}
            >
              <div
                className="relative overflow-hidden rounded-2xl border border-white/10"
                style={{
                  background: "rgba(15, 8, 35, 0.95)",
                  backdropFilter: "blur(12px)",
                  boxShadow: `0 20px 40px rgba(0,0,0,0.6), 0 0 60px ${step.glowColor}, inset 0 1px 0 rgba(255,255,255,0.05)`,
                }}
              >
                {/* Top accent line */}
                <motion.div
                  className={`h-1 w-full bg-gradient-to-r ${step.gradient}`}
                  layoutId="accent-bar"
                  transition={{ duration: 0.5, ease: "easeInOut" }}
                />

                <div className="p-[clamp(16px,6vw,24px)]">
                  <div className="flex items-start gap-[16px] mb-[16px]">
                    <motion.div
                      className={`shrink-0 inline-flex items-center justify-center size-[48px] rounded-xl bg-gradient-to-br ${step.gradient}`}
                      style={{
                        boxShadow: `0 4px 15px ${step.glowColor}, inset 0 1px 0 rgba(255,255,255,0.2)`,
                      }}
                      animate={{ y: [0, -2, 0] }}
                      transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
                    >
                      <div className="text-white">{step.icon}</div>
                    </motion.div>
                    
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h3 className="text-lg font-bold text-white mb-0.5 leading-tight font-display tracking-wide">
                        {step.title}
                      </h3>
                      <p className="text-[0.6875rem] font-bold uppercase tracking-wider" style={{ color: step.accentColor }}>
                        {step.subtitle}
                      </p>
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-white/70 mb-[24px]">
                    {step.description}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-[8px]">
                    <div className="flex items-center gap-2">
                      <span className="text-[0.625rem] font-bold text-white/40 uppercase tracking-widest">
                        {safeIndex + 1} / {steps.length}
                      </span>
                      <StepIndicators steps={steps} current={safeIndex} />
                    </div>

                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-[8px]">
                      {!isLastStep && (
                        <button
                          onClick={handleSkip}
                          className="min-h-[44px] px-[12px] py-[10px] sm:min-h-0 sm:py-1.5 text-xs text-white/40 hover:text-white/80 font-medium transition-colors cursor-pointer"
                        >
                          Skip
                        </button>
                      )}
                      <button
                        onClick={handleNext}
                        className={`flex min-h-[44px] items-center gap-[6px] px-[16px] py-[10px] sm:min-h-0 sm:py-1.5 rounded-lg text-sm font-semibold text-white bg-gradient-to-r ${step.gradient} hover:opacity-90 transition-all cursor-pointer shadow-lg`}
                        style={{
                          boxShadow: `0 4px 15px ${step.glowColor}`,
                        }}
                      >
                        {isLastStep ? "Finish" : "Next"}
                        <ChevronRight className="size-[16px]" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
