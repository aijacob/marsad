// Downloads the image models Marsad uses for recognising objects and number
// plates on your own cameras, checks each against its pinned SHA-256 fingerprint, and puts
// them where the server serves them. Run once: npm run models
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const models = JSON.parse(readFileSync(path.join(root, 'client/lib/vision/models.json'), 'utf8'));
const outDir = path.join(root, 'client/public/models');
mkdirSync(outDir, { recursive: true });

const sha = (b) => createHash('sha256').update(b).digest('hex');

for (const m of Object.values(models)) {
  const file = path.join(outDir, path.basename(m.path));
  if (existsSync(file) && sha(readFileSync(file)) === m.sha256) {
    console.log(`ok       ${m.name}`);
    continue;
  }
  // GitHub release downloads redirect to its file storage; the fingerprint
  // check below is what makes the file trustworthy, wherever it came from.
  const res = await fetch(m.source, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${m.name}: download failed (${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha(bytes) !== m.sha256) throw new Error(`${m.name}: downloaded file does not match its pinned SHA-256, refusing to use it`);
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  console.log(`fetched  ${m.name} (${(bytes.length / 1e6).toFixed(1)} MB)`);
}
