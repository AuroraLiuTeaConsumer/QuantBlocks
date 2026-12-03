import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: process.cwd(),
  // A second server in the same checkout (e.g. a phone-testing build next to
  // `npm run dev`) needs its own build folder, or the two corrupt each other.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Prevent Next.js from bundling these Node.js-native packages.
  // They are required at runtime by the server, not bundled into the client.
  serverExternalPackages: ["ccxt", "pg"],
};

export default nextConfig;
