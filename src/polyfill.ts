import { readFileSync as readNodeFileSync } from 'node:fs';
import { mkdir as makeNodeDirectory, writeFile as writeNodeFile } from 'node:fs/promises';

export const isDeno = typeof Deno !== 'undefined';

export function readFileSync(path: string): Uint8Array {
  if (isDeno) {
    return Deno.readFileSync(path);
  }
  return new Uint8Array(readNodeFileSync(path));
}

export async function mkdir(path: string, options: Deno.MkdirOptions): Promise<void> {
  if (isDeno) {
    await Deno.mkdir(path, options);
  } else {
    await makeNodeDirectory(path, options);
  }
}

export async function writeFile(path: string, data: Uint8Array): Promise<void> {
  if (isDeno) {
    await Deno.writeFile(path, data);
  } else {
    await writeNodeFile(path, data);
  }
}
