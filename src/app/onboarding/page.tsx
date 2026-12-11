import type { Metadata } from "next";
import OnboardingFlow from "@/features/onboarding/OnboardingFlow";
import { Suspense } from "react";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Get Started",
  description: "Set up your CosmoDex profile or sign in to continue to your courses and battles.",
  robots: {
    index: false,
    follow: false,
  },
};

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#0a0518] flex items-center justify-center text-white font-mono">Loading...</div>}>
      <OnboardingFlow />
    </Suspense>
  );
}