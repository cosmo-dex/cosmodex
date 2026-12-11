import { siteOrigin } from "@/lib/seo";
import type { Metadata } from "next";
import BreadcrumbSchema from "@/components/seo/BreadcrumbSchema";

export const metadata: Metadata = {
  title: "Python & HTML Courses for Beginners",
  description:
    "Learn Python and HTML online with beginner-friendly courses, interactive coding lessons, and hands-on exercises.",
  keywords: [
    "learn Python online",
    "Python course for beginners",
    "python language courses",
    "learn HTML online",
    "coding practice platform",
    "coding platform for beginners",
    "python programming course"
  ],
  alternates: {
    canonical: `${siteOrigin}/learn`,
  },
  openGraph: {
    title: "Learn to Code — Gamified Programming Courses | CosmoDex",
    description:
      "Learn Python and HTML through hands-on courses, interactive exercises, and quizzes.",
    url: `${siteOrigin}/learn`,
    siteName: "CosmoDex",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Learn to Code — Gamified Programming Courses | CosmoDex",
    description:
      "Learn Python and HTML through hands-on courses, interactive exercises, and quizzes.",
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

export default function LearnLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <BreadcrumbSchema
        items={[
          { name: "Home", url: siteOrigin },
          { name: "Learn", url: `${siteOrigin}/learn` },
        ]}
      />
      {children}
    </>
  );
}
