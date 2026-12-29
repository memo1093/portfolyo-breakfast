// Runs the Blood unit tests, the wasm smoke test and the page tests side by side; none needs another.
import { run } from './blood.mjs';

const codes = await Promise.all([
  run('blood', ['test', '--engine', 'vm']),
  run(process.execPath, ['tests/smoke.mjs']),
  run(process.execPath, ['tests/page.mjs']),
]);
process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
