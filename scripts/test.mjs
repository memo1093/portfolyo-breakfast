// Runs the Blood unit tests and the wasm smoke test side by side; neither needs the other.
import { run } from './blood.mjs';

const codes = await Promise.all([
  run('blood', ['test', '--engine', 'vm']),
  run(process.execPath, ['tests/smoke.mjs']),
]);
process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
