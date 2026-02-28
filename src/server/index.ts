import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const start = async (): Promise<void> => {
  const config = await loadConfig();
  const app = await buildApp({ config });
  await app.listen({
    host: config.server.bind_host,
    port: config.server.bind_port
  });
};

start().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
