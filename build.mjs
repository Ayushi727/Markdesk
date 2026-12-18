import { cp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = resolve(root, 'dist');
const entryFiles = ['index.html', 'styles.css', 'revamp.css', 'app.js', 'ambient.js', 'pdf-export.js', 'site.webmanifest'];

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of entryFiles) await cp(resolve(root, file), resolve(output, file));
await cp(resolve(root, 'assets'), resolve(output, 'assets'), { recursive: true });
await cp(resolve(root, 'vendor'), resolve(output, 'vendor'), { recursive: true });
console.log(`Built static MarkDesk site at ${output}`);
