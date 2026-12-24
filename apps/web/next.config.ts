import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Pure static export for Cloudflare Pages (unlimited static bandwidth, zero SSR coupling).
  output: 'export',
  images: {
    unoptimized: true,
  },
  transpilePackages: ['@kiln/shared'],
};

export default nextConfig;
