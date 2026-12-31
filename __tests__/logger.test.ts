// What the SDK's logger prints at each level.

import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { ScrapflyClient } from '../src/client.ts';
import Logger, { log } from '../src/logger.ts';
import { ScrapeConfig } from '../src/scrapeconfig.ts';

/** The lines `write` prints, and the console's method of each. */
async function printed(write: () => unknown): Promise<string[]> {
  const lines: string[] = [];
  const stubs = (['log', 'info', 'warn', 'error'] as const).map((method) =>
    stub(console, method, (line: unknown) => {
      lines.push(`${method} ${line}`);
    })
  );
  try {
    await write();
  } finally {
    stubs.forEach((one) => one.restore());
  }
  return lines;
}

for (
  const [level, expected] of [
    [undefined, ['info info', 'warn warn', 'error error']],
    ['DEBUG', ['log debug', 'info info', 'warn warn', 'error error']],
    ['INFO', ['info info', 'warn warn', 'error error']],
    ['WARN', ['warn warn', 'error error']],
    ['ERROR', ['error error']],
  ] as [string | undefined, string[]][]
) {
  Deno.test(`logger level ${level ?? 'by default'}: prints ${expected.length} of the 4 lines`, async () => {
    const logger = new Logger('test');
    if (level) logger.setLevel(level);

    const lines = await printed(() => {
      logger.debug('debug');
      logger.info('info');
      logger.warn('warn');
      logger.error('error');
    });

    assertEquals(lines, expected);
  });
}

Deno.test('a request that fails throws, and prints its error at the level DEBUG alone', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const refused = stub(globalThis, 'fetch', () => Promise.reject(new TypeError('refused')));
  const scrape = () => assertRejects(() => client.scrape(new ScrapeConfig({ url: 'https://web-scraping.dev/' })), TypeError);
  try {
    log.setLevel('INFO');
    assertEquals(await printed(scrape), []);

    log.setLevel('DEBUG');
    assertEquals(await printed(scrape), ['log scraping', 'log error']);
  } finally {
    log.setLevel('INFO');
    refused.restore();
  }
});
