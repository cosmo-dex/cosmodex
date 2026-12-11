import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata(
  "/cookies",
  "Cookie Policy",
  "Learn how CosmoDex uses cookies and how to manage your cookie preferences.",
);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
