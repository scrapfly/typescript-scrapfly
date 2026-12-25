// The client's calls after a 5xx answer: one that creates or charges something is sent once, a read three times.

import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { ScrapflyClient } from '../../src/client.ts';
import { ApiHttpServerError } from '../../src/errors.ts';
import { ExtractionConfig } from '../../src/extractionconfig.ts';
import { ScrapeConfig } from '../../src/scrapeconfig.ts';
import { ScreenshotConfig } from '../../src/screenshotconfig.ts';
import { stubRetryDelay } from '../utils.ts';

const URL_UNDER_TEST = 'https://web-scraping.dev/products';
const CALLS: { name: string; sent: number; call: (client: ScrapflyClient) => Promise<unknown> }[] = [
  { name: 'scrape GET', sent: 1, call: (c) => c.scrape(new ScrapeConfig({ url: URL_UNDER_TEST })) },
  { name: 'scrape HEAD', sent: 1, call: (c) => c.scrape(new ScrapeConfig({ url: URL_UNDER_TEST, method: 'HEAD' })) },
  { name: 'scrape POST', sent: 1, call: (c) => c.scrape(new ScrapeConfig({ url: URL_UNDER_TEST, method: 'POST', body: 'a=1' })) },
  {
    name: 'scrapeBatch',
    sent: 1,
    call: (c) => c.scrapeBatch([new ScrapeConfig({ url: URL_UNDER_TEST, correlation_id: 'a' })]).next(),
  },
  { name: 'screenshot', sent: 1, call: (c) => c.screenshot(new ScreenshotConfig({ url: URL_UNDER_TEST })) },
  {
    name: 'extract',
    sent: 1,
    call: (c) => c.extract(new ExtractionConfig({ body: '<html></html>', content_type: 'text/html', extraction_prompt: 'price' })),
  },
  { name: 'classify', sent: 1, call: (c) => c.classify({ url: URL_UNDER_TEST, statusCode: 200, body: '' }) },
  { name: 'crawlSearch', sent: 1, call: (c) => c.crawlSearch(['uuid'], 'price') },
  { name: 'cloudBrowserVaultCreate', sent: 1, call: (c) => c.cloudBrowserVaultCreate({ name: 'team' }) },
  { name: 'cloudBrowserVaultRotate', sent: 1, call: (c) => c.cloudBrowserVaultRotate('vault', 'fake-vault-key') },
  { name: 'cloudBrowserExtensionUploadFromUrl', sent: 1, call: (c) => c.cloudBrowserExtensionUploadFromUrl('https://web-scraping.dev/a.crx') },
  { name: 'executeSchedule', sent: 1, call: (c) => c.executeSchedule('schedule') },
  { name: 'cloudBrowserVaultUpdate', sent: 1, call: (c) => c.cloudBrowserVaultUpdate('vault', { name: 'team' }) },
  { name: 'cloudBrowserVaultDelete', sent: 1, call: (c) => c.cloudBrowserVaultDelete('vault') },
  { name: 'updateSchedule', sent: 1, call: (c) => c.updateSchedule('schedule', { notes: 'weekly' }) },
  { name: 'cancelSchedule', sent: 1, call: (c) => c.cancelSchedule('schedule') },
  { name: 'account', sent: 3, call: (c) => c.account() },
  { name: 'cloudBrowserVaultList', sent: 3, call: (c) => c.cloudBrowserVaultList() },
  { name: 'crawlContentsBatch', sent: 3, call: (c) => c.crawlContentsBatch('uuid', [URL_UNDER_TEST], ['markdown']) },
];

for (const row of CALLS) {
  Deno.test(`${row.name}: 503, sent ${row.sent}`, async () => {
    const client = new ScrapflyClient({ key: '__API_KEY__' });
    const answers = stub(globalThis, 'fetch', () => Promise.resolve(new Response('{"message":"unavailable"}', { status: 503 })));
    const sender = stubRetryDelay(client);

    try {
      const error = await assertRejects(() => row.call(client), ApiHttpServerError);

      assertEquals(error.message, 'Fetch failed with status: 503: unavailable');
      assertEquals(answers.calls.length, row.sent);
    } finally {
      sender.restore();
      answers.restore();
    }
  });
}
