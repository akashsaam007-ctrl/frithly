import { defineConfig } from 'vitest/config';

// Tests talk to local stand-in servers, which the outbound address check would otherwise refuse.
export default defineConfig({ test: { env: { FETCH_ALLOW_PRIVATE: '1' } } });
