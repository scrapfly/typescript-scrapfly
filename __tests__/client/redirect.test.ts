// The redirect of a scraped page is the answer of the scrape, never followed; any other call follows a redirect.

import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { createServer, type RequestListener } from 'node:http';
import { ScrapflyClient } from '../../src/client.ts';
import { ApiHttpClientError } from '../../src/errors.ts';
import { ScrapeConfig } from '../../src/scrapeconfig.ts';

const URL_UNDER_TEST = 'https://web-scraping.dev/products';
const KEY = '__API_KEY__';

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { port, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Runs `call` with a client of an API that answers `status` and the address of a second server, and counts that server's requests. */
async function requestsToRedirect(
  status: number,
  call: (client: ScrapflyClient, location: string) => Promise<unknown>,
): Promise<number> {
  let requests = 0;
  const page = await listen((_request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end('{}');
  });
  const location = `http://127.0.0.1:${page.port}/next`;
  const api = await listen((_request, response) => {
    response.writeHead(status, { location, connection: 'close' }).end();
  });

  try {
    await call(new ScrapflyClient({ key: KEY, host: `http://127.0.0.1:${api.port}` }), location);
  } finally {
    await api.close();
    await page.close();
  }

  return requests;
}

Deno.test('scrape HEAD: a redirect is the result', async () => {
  const requests = await requestsToRedirect(302, async (client, location) => {
    const answer = await client.scrape(new ScrapeConfig({ url: URL_UNDER_TEST, method: 'HEAD' }));

    assertEquals([answer.result.status_code, answer.result.success], [302, true]);
    assertEquals(answer.result.response_headers.location, location);
    assertEquals(answer.config.url, URL_UNDER_TEST);
    assertEquals(JSON.stringify(answer).includes(KEY), false);
  });

  assertEquals(requests, 0);
});

Deno.test('scrape proxified: a redirect is the response', async () => {
  const requests = await requestsToRedirect(302, async (client, location) => {
    const response = await client.scrape(new ScrapeConfig({ url: URL_UNDER_TEST, proxified_response: true }));
    await response.body?.cancel();

    assertEquals([response.status, response.headers.get('location')], [302, location]);
  });

  assertEquals(requests, 0);
});

Deno.test('scrape GET: a redirect of the API is an error of its status', async () => {
  const requests = await requestsToRedirect(302, async (client) => {
    const error = await assertRejects(
      () => client.scrape(new ScrapeConfig({ url: URL_UNDER_TEST })),
      ApiHttpClientError,
    );

    assertEquals(error.args?.http_status_code, 302);
  });

  assertEquals(requests, 0);
});

Deno.test('account: a redirect is followed', async () => {
  const requests = await requestsToRedirect(302, (client) => client.account().catch(() => null));

  assertEquals(requests, 1);
});
