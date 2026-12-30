import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Embedded Postgres is a dev/test fallback loaded at runtime; keep it out of the bundle.
  serverExternalPackages: ["@electric-sql/pglite"],
  // The demo dashboard keeps its data in browser memory. Its pages may load their own files and nothing else, so no code there can reach /api.
  async headers() {
    return [{ source: "/mockup-v2/:path*", headers: [{ key: "Content-Security-Policy", value: `connect-src *:*/mockup-v2/ *:*/_next/ data: blob:${process.env.NODE_ENV === "development" ? " ws://*:*/_next/ *:*/__nextjs_original-stack-frames" : ""}` }] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
