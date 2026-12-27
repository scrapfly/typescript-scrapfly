// The result of a HEAD scrape comes from the headers of the answer.

import { assertEquals } from 'jsr:@std/assert';
import { ScrapflyClient } from '../../src/client.ts';
import { ScrapeConfig } from '../../src/scrapeconfig.ts';
import { listen } from '../utils.ts';

const LOG = { 'x-scrapfly-log': '01HEAD', 'x-scrapfly-log-url': 'https://web-scraping.dev/log' };

for (
  const [name, status, webhook, log, want] of [
    ['done', 200, undefined, LOG, ['DONE', true, 200, '01HEAD', LOG['x-scrapfly-log-url']]],
    ['no log', 200, undefined, {}, ['DONE', true, 200, '', '']],
    ['no content', 204, undefined, LOG, ['DONE', true, 204, '01HEAD', LOG['x-scrapfly-log-url']]],
    ['webhook', 200, 'my-webhook', {}, ['QUEUED', false, 0, '', '']],
    ['webhook redirect', 302, 'my-webhook', {}, ['DONE', true, 302, '', '']],
    ['webhook done', 200, 'my-webhook', LOG, ['DONE', true, 200, '01HEAD', LOG['x-scrapfly-log-url']]],
  ] as const
) {
  Deno.test(`scrape HEAD: ${name}`, async () => {
    const api = await listen((_request, response) => {
      response.writeHead(status, { ...log, 'set-cookie': ['a=1', 'b=2'], connection: 'close' }).end();
    });
    const client = new ScrapflyClient({ key: '__API_KEY__', host: `http://127.0.0.1:${api.port}` });

    const { result, uuid } = await client.scrape(
      new ScrapeConfig({ url: 'https://web-scraping.dev/', method: 'HEAD', webhook }),
    ).finally(api.close);

    assertEquals([result.status, result.success, result.status_code, uuid, result.log_url], [...want]);
    assertEquals(result.response_headers['set-cookie'], 'a=1, b=2');
  });
}
