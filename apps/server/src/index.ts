import { buildApp } from './app.js';
import { config } from './env.js';
import { startDataMirror } from './lib/dataMirror.js';

// On hosts with a throwaway disk, DATA_DIR lives in Postgres between restarts.
// If the database is set but unreachable, refuse to start rather than start empty.
const mirror = process.env.DATABASE_URL ? await startDataMirror(config.dataDir, process.env.DATABASE_URL) : null;

const { app, deps } = await buildApp();

try {
  await app.listen({ port: config.port, host: config.host });
  console.log('');
  console.log(`  ModelHive API  http://${config.host}:${config.port} (${config.nodeEnv})`);
  if (!config.isProduction) console.log('  Frontend       http://localhost:5173');
  console.log('  Providers      ' + (config.mockProvider ? 'local demo + configured keys' : 'configured keys only'));
  if (config.isProduction && deps.router.configuredCount() === 0) {
    console.warn('  WARNING        no provider API keys configured: chat and Code Mode will return an explicit "no models" error');
  }
  console.log('');
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

const shutdown = async () => {
  console.log('\n[modelhive] shutting down...');
  await app.close();
  await mirror?.close();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
