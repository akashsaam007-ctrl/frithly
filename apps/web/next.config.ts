import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@frithly/core', '@frithly/db', '@frithly/engine'],
  serverExternalPackages: ['imapflow', 'nodemailer', 'mailparser', 'postgres'],
  poweredByHeader: false,
  // With the teaser off, the home page is the static landing in public/landing (built with the design kit).
  async rewrites() {
    return process.env.TEASER_MODE === '0' ? { beforeFiles: [{ source: '/', destination: '/landing/index.html' }] } : [];
  },
};
export default config;
