import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata(
  "/privacy",
  "Privacy Policy",
  "Learn what information CosmoDex collects and how it uses and shares that information.",
);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
