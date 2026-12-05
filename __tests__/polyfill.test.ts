import { assertEquals } from 'jsr:@std/assert';
import { mkdir, readFileSync, writeFile } from '../src/polyfill.ts';

const BYTES = new Uint8Array([0, 1, 2, 253, 254, 255]);

async function inTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    await run(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test('polyfill: mkdir makes a directory and its missing parents, and accepts one that exists', async () => {
  await inTempDir(async (dir) => {
    await mkdir(`${dir}/a/b/c`, { recursive: true });
    await mkdir(`${dir}/a/b/c`, { recursive: true });

    assertEquals((await Deno.stat(`${dir}/a/b/c`)).isDirectory, true);
  });
});

Deno.test('polyfill: writeFile writes the bytes, over a file that exists', async () => {
  await inTempDir(async (dir) => {
    await Deno.writeFile(`${dir}/out.bin`, new Uint8Array(32));

    await writeFile(`${dir}/out.bin`, BYTES);

    assertEquals(await Deno.readFile(`${dir}/out.bin`), BYTES);
  });
});

Deno.test('polyfill: readFileSync reads the bytes of a file', async () => {
  await inTempDir(async (dir) => {
    await Deno.writeFile(`${dir}/in.bin`, BYTES);

    assertEquals(readFileSync(`${dir}/in.bin`), BYTES);
  });
});
