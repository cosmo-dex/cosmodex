import Navbar from "@/components/navbar/Navbar";
import HeroSection from "@/components/landing/HeroSection";
import CoursesSection from "@/components/landing/CoursesSection";
import BattleArenaSection from "@/components/landing/BattleArenaSection";
import LevelUpSection from "@/components/landing/LevelUpSection";
import JoinClubSection from "@/components/landing/JoinClubSection";
import DevsSection from "@/components/landing/DevsSection";
import Footer from "@/components/landing/Footer";
import ScrollAnimation from "@/components/landing/ScrollAnimation";
import ClickParticles from "@/components/landing/ClickParticles";
import FAQSection from "@/components/faq/FAQSection";
import WebsiteTour from "@/components/onboarding/WebsiteTour";
import { publicPageMetadata, siteOrigin } from "@/lib/seo";

const description = "Learn Python and HTML with interactive lessons, practice coding challenges, and compete in real-time 1v1 coding battles on CosmoDex.";

export const metadata = publicPageMetadata("/", "Learn Python, HTML & 1v1 Coding Battles | CosmoDex", description);

const organizationId = `${siteOrigin}/#organization`;
const homeSchema = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": organizationId,
      name: "CosmoDex",
      url: `${siteOrigin}/`,
      logo: `${siteOrigin}/images/logo.webp`,
      email: "connect.cosmodex@gmail.com",
      sameAs: ["https://github.com/cosmo-dex"],
    },
    {
      "@type": "WebSite",
      "@id": `${siteOrigin}/#website`,
      name: "CosmoDex",
      url: `${siteOrigin}/`,
      publisher: { "@id": organizationId },
    },
    {
      "@type": "WebApplication",
      "@id": `${siteOrigin}/#application`,
      name: "CosmoDex",
      url: `${siteOrigin}/`,
      applicationCategory: "EducationalApplication",
      operatingSystem: "Web browser",
      description,
      publisher: { "@id": organizationId },
    },
  ],
};

export default function Home() {
  return (
    <main
      style={{
        background: "#050508",
        minHeight: "100vh",
        overflowX: "hidden",
      }}
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(homeSchema).replace(/</g, "\\u003c") }}
      />
      <ScrollAnimation />

      <Navbar />
      <ClickParticles />

      <HeroSection />
      <CoursesSection />
      <BattleArenaSection />
      <LevelUpSection />

      {/*
       * ── SOLID SECTIONS ───────────────────────────────────────────────
       * JoinClub, Devs, FAQ, and Footer sit after the animation zone.
       */}
      <JoinClubSection />
      <DevsSection />

      {/* ── FAQ SECTION (Last section before Footer) ── */}
      <FAQSection />

      <div style={{ position: "relative", zIndex: 3, background: "#050508" }}>
        <Footer />
      </div>
      <WebsiteTour />
    </main>
  );
}
