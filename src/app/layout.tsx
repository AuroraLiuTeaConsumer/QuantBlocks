import type { Metadata, Viewport } from "next";
import "./globals.css";
import { GlobalNav } from "@/components/nav/GlobalNav";
import { StatusBar } from "@/components/nav/StatusBar";
import { MobileHeader, MobileTabBar } from "@/components/nav/MobileNav";
import { Providers } from "./Providers";

export const metadata: Metadata = {
  title: "QuantBlocks",
  description: "Strategy building + backtesting workspace for perpetual trading",
  appleWebApp: { capable: true, title: "QuantBlocks", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Inter (UI + tabular figures) and JetBrains Mono (code) — see globals.css tokens */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <Providers>
          <div className="qb-shell">
            <GlobalNav />
            <MobileHeader />
            <div className="qb-main">{children}</div>
            <StatusBar />
            <MobileTabBar />
          </div>
        </Providers>
      </body>
    </html>
  );
}
