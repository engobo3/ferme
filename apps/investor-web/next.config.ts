import path from "path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'export',
  turbopack: {
    root: path.resolve(__dirname, '../..'),
  },
  transpilePackages: [
    '@diaspora-trust/core-logic',
    '@diaspora-trust/shared-ui',
    'react-map-gl',
    'mapbox-gl',
  ],
};

export default nextConfig;

