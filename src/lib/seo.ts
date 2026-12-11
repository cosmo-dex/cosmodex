import type { Metadata } from "next";

export const siteOrigin = "https://www.cosmodex.in";

export function publicPageMetadata(path: string, title: string, description: string): Metadata {
  const url = new URL(path, siteOrigin).href;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: "CosmoDex", type: "website" },
    twitter: { card: "summary_large_image", title, description },
  };
}
