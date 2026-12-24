import { loadControlPlaneConfig } from './config.js';
import { createControlPlaneServer } from './server.js';

async function main(): Promise<void> {
  const config = loadControlPlaneConfig();
  const { app } = await createControlPlaneServer(config);
  await app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
