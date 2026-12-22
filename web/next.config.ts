import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    const privateNoStoreHeaders = [
      {
        key: "Referrer-Policy",
        value: "no-referrer",
      },
      {
        key: "Cache-Control",
        value: "no-store, no-cache, must-revalidate, proxy-revalidate",
      },
      {
        key: "Pragma",
        value: "no-cache",
      },
    ];

    return [
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-store" }] },
      {
        source: "/photo-capture",
        headers: privateNoStoreHeaders,
      },
      ...["/app/:path*", "/login", "/join/:path*", "/admin/:path*", "/participants/:path*", "/profile", "/delete-account"].map(source => ({
        source,
        headers: privateNoStoreHeaders,
      })),
      {
        source: "/maplibre-gl-worker.js",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
    ];
  },
};

export default nextConfig;

