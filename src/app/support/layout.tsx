import { siteOrigin } from "@/lib/seo";
import type { Metadata } from "next";
import BreadcrumbSchema from "@/components/seo/BreadcrumbSchema";

export const metadata: Metadata = {
  title: "Support & Contact — Mission Control",
  description:
    "Contact CosmoDex for help with accounts, courses, coding battles, bug reports, or partnerships.",
  keywords: [
    "cosmodex support",
    "cosmodex help center",
    "contact cosmodex",
    "coding platform support",
    "report a bug cosmodex",
    "cosmodex contact email",
    "cosmodex platform assistance"
  ],
  alternates: {
    canonical: `${siteOrigin}/support`,
  },
  openGraph: {
    title: "Support & Contact — Mission Control | CosmoDex",
    description:
      "Need assistance, found an anomaly, or want to partner with us? Transmit your signal to CosmoDex Mission Control.",
    url: `${siteOrigin}/support`,
    siteName: "CosmoDex",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Support & Contact — Mission Control | CosmoDex",
    description:
      "Need assistance, found an anomaly, or want to partner with us? Transmit your signal to CosmoDex Mission Control.",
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

export default function SupportLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <BreadcrumbSchema
        items={[
          { name: "Home", url: siteOrigin },
          { name: "Support", url: `${siteOrigin}/support` },
        ]}
      />
      {children}
    </>
  );
}
