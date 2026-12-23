// One-off: inspect a Devin session's status_detail + messages for debugging.
// Run: npx tsx scripts/devin-inspect.mts <sessionId> [--messages]
import { loadSettings } from '../apps/server/src/config/app-settings.js';
import { loadConfig } from '../apps/server/src/config.js';

const sid = process.argv[2];
if (!sid) { console.error('usage: devin-inspect.mts <devinSessionId> [--messages]'); process.exit(1); }

const dataDir = 'C:/Users/ASUSZenbook/orca/solo-hackathon-os/data';
const stored = loadSettings(dataDir);
const cfg = loadConfig({} as NodeJS.ProcessEnv);
const base = (stored.devin?.baseUrl ?? cfg.exec.devinBaseUrl) || 'https://api.devin.ai';
const org = stored.devin?.orgId ?? cfg.exec.devinOrgId;
const key = stored.devin?.apiKey ?? cfg.exec.devinApiKey;
const h = { authorization: `Bearer ${key}` };

const r = await fetch(`${base}/v3/organizations/${org}/sessions/${sid}`, { headers: h });
console.log('GET session', r.status);
const d = await r.json();
console.log(JSON.stringify(d, null, 2).slice(0, 3000));

if (process.argv.includes('--messages')) {
  const mr = await fetch(`${base}/v3/organizations/${org}/sessions/${sid}/messages`, { headers: h });
  console.log('\nGET messages', mr.status);
  const md = await mr.json();
  console.log(JSON.stringify(md, null, 2).slice(0, 6000));
}
