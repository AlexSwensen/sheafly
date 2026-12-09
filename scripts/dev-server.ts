process.env.HTTPS_ENABLED ??= 'false';
await import('../apps/server/src/index.ts');
