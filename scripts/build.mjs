// Builds web/breakfast.wasm.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { root, run } from './blood.mjs';

const out = 'web/breakfast.wasm';
const code = await run('blood', ['build', 'app', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', out]);
if (code === 0) console.log(`${out}: ${(statSync(join(root, out)).size / 1024).toFixed(0)} KiB`);
process.exitCode = code;
