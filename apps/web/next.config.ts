import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@footstats/shared-types'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
