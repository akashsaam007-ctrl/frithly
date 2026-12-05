import { defineConfig } from 'vitest/config';
// Integration tests share one database, so run files one at a time. They also talk to local stand-in servers,
// which the outbound address check would otherwise refuse.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30000, env: { FETCH_ALLOW_PRIVATE: '1' } } });
