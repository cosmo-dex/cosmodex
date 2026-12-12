import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata(
  "/terms",
  "Terms of Service",
  "Read the terms for using CosmoDex courses, coding battles, and other platform features.",
);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
