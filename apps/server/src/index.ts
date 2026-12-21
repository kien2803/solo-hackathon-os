import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = buildApp(config.dataDir, config.llm, undefined, {
  exec: config.exec, search: config.search,
});

app.listen({ port: config.port, host: '127.0.0.1' }).then(() => {
  console.log(`Solo Hackathon OS server → http://127.0.0.1:${config.port}`);
  console.log(`Data dir: ${config.dataDir}`);
}).catch(err => {
  console.error(err);
  process.exit(1);
});
