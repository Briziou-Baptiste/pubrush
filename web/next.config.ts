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
      {
        source: "/photo-capture",
        headers: privateNoStoreHeaders,
      },
      {
        source: "/join",
        headers: privateNoStoreHeaders,
      },
      {
        source: "/join/:path*",
        headers: privateNoStoreHeaders,
      },
    ];
  },
};

export default nextConfig;

