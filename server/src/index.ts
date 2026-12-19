import { buildApp } from './app.js';
import { defaultConfig } from './config.js';
import { logger } from './logger.js';

async function main() {
  const ctx = await buildApp();
  await ctx.app.listen({ host: defaultConfig.host, port: defaultConfig.port });
  logger.info(
    `Veloce API listening at http://${defaultConfig.host}:${defaultConfig.port} (OpenAPI: /docs)`
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Graceful shutdown initiated');
    await ctx.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
