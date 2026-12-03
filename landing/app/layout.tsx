import type { Metadata } from "next";
import { MotionConfig } from "motion/react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "IstmX Interfaces — Source-First AI Engineering",
    template: "%s | IstmX Interfaces",
  },
  description:
    "Reusable, source-first AI engineering and backend implementations for TypeScript and Python. Find, install, own, and integrate.",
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
    title: "IstmX Interfaces — Source-First AI Engineering",
    description:
      "Reusable, source-first AI engineering implementations for TypeScript and Python, built for developers and AI agents.",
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
