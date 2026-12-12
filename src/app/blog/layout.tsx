import { siteOrigin } from "@/lib/seo";
import type { Metadata } from "next";
import BreadcrumbSchema from "@/components/seo/BreadcrumbSchema";

export const metadata: Metadata = {
  title: "Cosmic Dispatches Blog",
  description:
    "Read CosmoDex dispatches on Python fundamentals, coding battle strategy, and the platform’s launch.",
  keywords: [
    "coding tutorials",
    "learn Python online",
    "Python programming for beginners",
    "coding practice platform",
    "coding learning platform",
    "programming guides",
    "coding tips and tricks",
    "coding for beginners"
  ],
  alternates: {
    canonical: `${siteOrigin}/blog`,
  },
  openGraph: {
    title: "Cosmic Dispatches — CosmoDex Engineering & Learning Blog",
    description:
      "Read CosmoDex dispatches on Python fundamentals, coding battle strategy, and the platform’s launch.",
    url: `${siteOrigin}/blog`,
    siteName: "CosmoDex",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Cosmic Dispatches — CosmoDex Engineering & Learning Blog",
    description:
      "Read CosmoDex dispatches on Python fundamentals, coding battle strategy, and the platform’s launch.",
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

export default function BlogLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <BreadcrumbSchema
        items={[
          { name: "Home", url: siteOrigin },
          { name: "Blog", url: `${siteOrigin}/blog` },
        ]}
      />
      {children}
    </>
  );
}
