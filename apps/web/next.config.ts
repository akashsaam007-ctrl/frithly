import type { NextConfig } from 'next';

/**
 * Security headers on every response. The CSP allows what pages really load: Google Fonts, Paddle's checkout
 * (script, frame, API) and data:/https images (customer logos). 'unsafe-inline' stays for scripts and styles
 * because Next.js and the static landing page use inline ones.
 * shortcut: switch scripts to per-request nonces to drop 'unsafe-inline' once that's worth the setup.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.paddle.com https://*.paddle.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.paddle.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://*.paddle.com",
  'frame-src https://*.paddle.com',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');
const SECURITY_HEADERS = [
  ...(process.env.NODE_ENV === 'production' ? [{ key: 'Content-Security-Policy', value: CSP }] : []),
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
];

const config: NextConfig = {
  transpilePackages: ['@frithly/core', '@frithly/db', '@frithly/engine'],
  serverExternalPackages: ['imapflow', 'nodemailer', 'mailparser', 'postgres'],
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
  // Onboarding accepts an ICP PDF up to 10 MB.
  experimental: { serverActions: { bodySizeLimit: '11mb' } },
  // With the teaser off, the home page is the static landing in public/landing (built with the design kit).
  async rewrites() {
    return process.env.TEASER_MODE === '0' ? { beforeFiles: [{ source: '/', destination: '/landing/index.html' }] } : [];
  },
};
export default config;
