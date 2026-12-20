import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    unoptimized: true,
  },
  serverExternalPackages: ["@aws-sdk/client-s3"],
  async rewrites() {
    return {
      // After public/ and app routes. `/media/README.md` stays a static file;
      // creatives are not in the deployment and fall through to R2.
      fallback: [
        {
          source: "/media/:path*",
          destination: "/api/media/:path*",
        },
      ],
    };
  },
};

export default nextConfig;
