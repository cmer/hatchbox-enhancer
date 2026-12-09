// Uploads a zip to the Chrome Web Store and submits it for review (Chrome Web Store API v2).
//
// Usage: node scripts/cws-publish.mjs dist/hatchbox-enhancer-<v>.zip
//        (release.mjs calls publishToStore() after creating the GitHub release)
//
// Needs these variables, from the environment or the repo's .env file (setup in README.md, "Chrome Web Store API"):
//   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN   OAuth client and refresh token
//   CWS_PUBLISHER_ID                                     Developer Dashboard → Publisher → Settings
//   CWS_EXTENSION_ID                                     optional, defaults to the published item
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// .env is gitignored and copied into worktrees by .worktreeinclude. Variables already set in the environment win.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const EXTENSION_ID = 'bpiiminbibelibmggcbbioiifdooidkc';
export const ENV_VARS = ['CWS_CLIENT_ID', 'CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN', 'CWS_PUBLISHER_ID'];

export const missingCredentials = () => ENV_VARS.filter((k) => !process.env[k]);

const API = 'https://chromewebstore.googleapis.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(url, init, what) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body.error?.message || body.error_description || body.error || body.raw || res.statusText;
    throw new Error(`${what} failed (HTTP ${res.status}): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return body;
}

async function accessToken() {
  const body = new URLSearchParams({
    client_id: process.env.CWS_CLIENT_ID,
    client_secret: process.env.CWS_CLIENT_SECRET,
    refresh_token: process.env.CWS_REFRESH_TOKEN,
    grant_type: 'refresh_token',
  });
  const json = await call('https://oauth2.googleapis.com/token', { method: 'POST', body }, 'Getting an access token');
  return json.access_token;
}

// Uploads the zip, waits for processing, then submits for review. Returns the item state (e.g. PENDING_REVIEW).
export async function publishToStore(zipPath, log = console.log) {
  const missing = missingCredentials();
  if (missing.length) throw new Error(`Missing environment variable(s): ${missing.join(', ')}`);

  const item = `publishers/${process.env.CWS_PUBLISHER_ID}/items/${process.env.CWS_EXTENSION_ID || EXTENSION_ID}`;
  const auth = { Authorization: `Bearer ${await accessToken()}` };

  log(`Uploading ${zipPath} to the Chrome Web Store…`);
  const upload = await call(`${API}/upload/v2/${item}:upload`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/zip' }, body: readFileSync(zipPath),
  }, 'Upload');

  let state = upload.uploadState;
  for (let i = 0; state !== 'SUCCEEDED'; i++) {
    if (state === 'FAILED') throw new Error('Upload failed. Open the Developer Dashboard to see why.');
    if (i >= 60) throw new Error(`Upload still ${state} after 3 minutes. Check the Developer Dashboard, then publish there.`);
    await sleep(3000);
    state = (await call(`${API}/v2/${item}:fetchStatus`, { headers: auth }, 'Checking upload status')).lastAsyncUploadState;
  }
  log(`Uploaded version ${upload.crxVersion || '(processing finished)'}. Submitting for review…`);

  const pub = await call(`${API}/v2/${item}:publish`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}',
  }, 'Submit for review');
  for (const w of pub.warningInfo?.warnings || []) log(`  warning: ${w.reason}: ${w.description}`);
  return pub.state;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const zip = process.argv[2];
  if (!zip) { console.error('Usage: node scripts/cws-publish.mjs <path-to-zip>'); process.exit(1); }
  publishToStore(zip)
    .then((state) => console.log(`✓ Submitted to the Chrome Web Store (state: ${state}).`))
    .catch((e) => { console.error(`✗ ${e.message}`); process.exit(1); });
}
