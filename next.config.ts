import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Embedded Postgres is a dev/test fallback loaded at runtime; keep it out of the bundle.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Addresses of the previous dashboard and of the mockup that became this one.
  redirects: () => [
    ...Object.entries({ approvals: "persetujuan", audit: "riwayat", automations: "laporan", data: "menu", evaluation: "promo", inbox: "kabar", pos: "kasir", tasks: "tugas" })
      .map(([from, to]) => ({ source: `/dashboard/${from}`, destination: `/dashboard/${to}`, permanent: false })),
    { source: "/mockup-v2/tugas-staf", destination: "/dashboard/tugas", permanent: false },
    { source: "/mockup-v2/:path*", destination: "/dashboard/:path*", permanent: false },
  ],
  // The landing demo keeps its data in browser memory. Its pages may load their own files and nothing else, so no code there can reach /api.
  async headers() {
    return [{ source: "/demo/:path*", headers: [{ key: "Content-Security-Policy", value: `connect-src *:*/demo/ *:*/_next/ data: blob:${process.env.NODE_ENV === "development" ? " ws://*:*/_next/ *:*/__nextjs_original-stack-frames" : ""}` }] }];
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
