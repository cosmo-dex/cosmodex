import { siteOrigin } from "@/lib/seo";
import type { Metadata } from "next";
import Navbar from "@/components/navbar/Navbar";
import Leaderboard from "@/components/leaderboard/Leaderboard";

import BreadcrumbSchema from "@/components/seo/BreadcrumbSchema";

export const metadata: Metadata = {
  title: "Galactic Leaderboard — Top Coders & Global League Rankings",
  description:
    "Explore CosmoDex learning and battle rankings. See global XP standings and Elo rankings for 1v1 coding and multiple-choice battles.",
  keywords: [
    "coding leaderboard",
    "top coders",
    "competitive programming leaderboard",
    "coder ranking",
    "student coder rankings",
    "elo rating coding",
    "global coding rankings",
    "best competitive programmers",
  ],
  alternates: {
    canonical: `${siteOrigin}/leaderboard`,
  },
  openGraph: {
    title: "Galactic Leaderboard — Top Coders & League Rankings | CosmoDex",
    description:
      "See global XP standings and Elo rankings for 1v1 coding and multiple-choice battles.",
    url: `${siteOrigin}/leaderboard`,
    siteName: "CosmoDex",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Galactic Leaderboard — Top Coders & League Rankings | CosmoDex",
    description:
      "See global XP standings and Elo rankings for 1v1 coding and multiple-choice battles.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export default function LeaderboardPage() {
  return (
    <div className="min-h-screen bg-[#090214] text-white">
      <BreadcrumbSchema
        items={[
          { name: "Home", url: siteOrigin },
          { name: "Leaderboard", url: `${siteOrigin}/leaderboard` },
        ]}
      />
      <Navbar />
      <Leaderboard />
    </div>
  );
}
