import type { Metadata, Viewport } from "next";
import { CurationToaster } from "@/components/CurationToaster";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Ad Archive",
    template: "%s · Ad Archive",
  },
  description: "Private Meta ads swipe-file viewer",
  robots: { index: false, follow: false },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: "#0a0a0b",
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans">
        {children}
        <CurationToaster />
      </body>
    </html>
  );
}
