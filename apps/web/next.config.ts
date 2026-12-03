import type { NextConfig } from 'next';

const api = process.env.EVENTSEAT_API_ORIGIN ?? 'http://127.0.0.1:3001';
const config: NextConfig = {
  async headers() {
    return ['/verify-email', '/reset-password'].map((source) => ({
      source,
      headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'Cache-Control', value: 'no-store' }],
    }));
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: api + '/api/:path*' }];
  },
};

export default config;
