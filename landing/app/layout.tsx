import type { Metadata } from "next";
import { MotionConfig } from "motion/react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "IstmX Interfaces — Under Construction",
    template: "%s | IstmX Interfaces",
  },
  description:
    "IstmX Interfaces is under construction. We're building source-first tools for the people shaping what comes next.",
  keywords: [
    "IstmX",
    "IstmX Interfaces",
    "AI engineering",
    "model provider fallback",
    "TypeScript",
    "Python",
    "AI Kit",
    "MCP",
  ],
  authors: [{ name: "IstmX" }],
  openGraph: {
    title: "IstmX Interfaces — Under Construction",
    description:
      "IstmX Interfaces is under construction. We're building source-first tools for the people shaping what comes next.",
    type: "website",
  },
};

const FONTSHARE_STYLESHEET =
  "https://api.fontshare.com/v2/css?f[]=clash-display@400,500,600,700&f[]=cabinet-grotesk@400,500,700,800&f[]=jetbrains-mono@400,500,600,700&display=swap";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link
          rel="preconnect"
          href="https://cdn.fontshare.com"
          crossOrigin="anonymous"
        />
        <link rel="stylesheet" href={FONTSHARE_STYLESHEET} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground font-sans selection:bg-primary/20 selection:text-foreground">
        <MotionConfig reducedMotion="user">{children}</MotionConfig>
      </body>
    </html>
  );
}
