// Runs a program from the repository root with Blood and LLVM on PATH.
import { spawn } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));

const tools = [process.env.BLOOD_BIN ?? 'D:\\Tools\\Blood\\bin', process.env.LLVM_BIN ?? 'C:\\Program Files\\LLVM\\bin'];
const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
const env = { ...process.env, [pathKey]: [...tools, process.env[pathKey]].join(delimiter) };

/** Resolves to the exit code. */
export function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
    child.on('error', (error) => {
      console.error(`${command}: ${error.message} (set BLOOD_BIN and LLVM_BIN if they live elsewhere)`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}
