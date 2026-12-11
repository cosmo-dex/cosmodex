import { siteOrigin } from "@/lib/seo";
import type { Metadata } from "next";
import Script from "next/script";
import { displayFont, bodyFont, monoFont, interFont, firaSansFont } from "@/fonts";
import "./globals.css";
import SmoothScroll from "@/components/landing/SmoothScroll";
import Providers from "@/components/providers/Providers";

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  title: {
    default: "CosmoDex — Learn to Code, Practice Python & Compete in Coding Battles",
    template: "%s | CosmoDex",
  },
  description:
    "Learn Python and HTML with interactive lessons, practice coding challenges, and compete in real-time 1v1 coding battles on CosmoDex.",
  keywords: [
    "learn Python online",
    "Python course for beginners",
    "coding platform for beginners",
    "coding practice platform",
    "learn to code for free",
    "online coding platform",
    "coding battle",
    "coding in gaming",
    "coding challenges online",
    "free coding",
    "coding learning platform",
    "Gamified Coding Platform to Learn Programming",
  ],
  applicationName: "CosmoDex",
  authors: [{ name: "CosmoDex Team", url: siteOrigin }],
  creator: "CosmoDex",
  publisher: "CosmoDex",
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  icons: {
    icon: [
      { url: "/favicon-48x48.png", sizes: "48x48", type: "image/png" },
      { url: "/icon-96.png", sizes: "96x96", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/favicon-48x48.png",
    apple: "/icon-192.png",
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
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#050508" />
        {/* for ads */}
        {/* <Script src="https://abscloud.org/1/592ec7429696819bdbed6840e82ee112" strategy="beforeInteractive" data-cfasync="false" /> */}
      </head>

      <body
        className={`${displayFont.variable} ${bodyFont.variable} ${monoFont.variable} ${interFont.variable} ${firaSansFont.variable} antialiased`}
        style={{ background: "#08040f", color: "#f0e6ff" }}
        suppressHydrationWarning
      >
        {/* Google Tag Manager (noscript) */}
        <noscript>
          <iframe
            src="https://www.googletagmanager.com/ns.html?id=GTM-MTZR6TH8"
            height="0"
            width="0"
            style={{ display: "none", visibility: "hidden" }}
          />
        </noscript>

        <Script
          id="gtm-init"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-MTZR6TH8');`,
          }}
        />

        {/* Google tag (gtag.js) - Added just after head end */}
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-LN4YNMPR0D"
          strategy="afterInteractive"
        />
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', 'G-LN4YNMPR0D');
          `}
        </Script>

        <Providers>
          <SmoothScroll />
          {/* Noise overlay for texture */}
          <div className="noise-overlay" aria-hidden="true" />
          {children}
        </Providers>

        {/* for ads */}
        {/* <Script src="https://bauval.org/21/ba6cbf6be7b27882ce717d652ad0acb8" strategy="afterInteractive" data-cfasync="false" />
        <div id="container-ba6cbf6be7b27882ce717d652ad0acb8"></div>

        <Script id="ad-468x60" strategy="afterInteractive">
          {`atOptions = {'key' : 'd539f5aaa7b22bda531b299161a0c850','format' : 'iframe','height' : 60,'width' : 468,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/d539f5aaa7b22bda531b299161a0c850" strategy="afterInteractive" />

        <Script id="ad-728x90" strategy="afterInteractive">
          {`atOptions = {'key' : '72aa18b347c03cdf69f297374fe51641','format' : 'iframe','height' : 90,'width' : 728,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/72aa18b347c03cdf69f297374fe51641" strategy="afterInteractive" />

        <Script id="ad-320x50" strategy="afterInteractive">
          {`atOptions = {'key' : '727d83ce8b8c81b2bfba7f3004b874db','format' : 'iframe','height' : 50,'width' : 320,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/727d83ce8b8c81b2bfba7f3004b874db" strategy="afterInteractive" />

        <Script id="ad-300x250" strategy="afterInteractive">
          {`atOptions = {'key' : 'f2ee77db0d55d16f49153c92557d2335','format' : 'iframe','height' : 250,'width' : 300,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/f2ee77db0d55d16f49153c92557d2335" strategy="afterInteractive" />

        <Script id="ad-160x600" strategy="afterInteractive">
          {`atOptions = {'key' : '61703135af5a650f8cb66273750cdd56','format' : 'iframe','height' : 600,'width' : 160,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/61703135af5a650f8cb66273750cdd56" strategy="afterInteractive" />

        <Script id="ad-160x300" strategy="afterInteractive">
          {`atOptions = {'key' : '92f110926312f17cb4aa68de007cabbf','format' : 'iframe','height' : 300,'width' : 160,'params' : {}};`}
        </Script>
        <Script src="https://bauval.org/22/92f110926312f17cb4aa68de007cabbf" strategy="afterInteractive" /> */}
      </body>
    </html>
  );
}
