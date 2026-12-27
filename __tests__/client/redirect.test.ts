// A scrape hands back a redirect as its answer, but for the one of an http host to the same address in https, sent there
// once. Any other call follows a redirect.

import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { ScrapflyClient } from '../../src/client.ts';
import { ApiHttpClientError } from '../../src/errors.ts';
import { ScrapeConfig } from '../../src/scrapeconfig.ts';
import { httpsUpgrade, type RequestOptions } from '../../src/utils.ts';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { listen } from '../utils.ts';

const URL_UNDER_TEST = 'https://web-scraping.dev/products';
const KEY = '__API_KEY__';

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

const ASKED = 'http://api.web-scraping.dev/scrape?key=a&url=b%20c';
const HTTPS = 'https://api.web-scraping.dev/scrape?key=a&url=b%20c';

for (
  const [name, method, status, asked, location, want] of [
    ['308 POST', 'POST', 308, ASKED, HTTPS, true],
    ['307 POST', 'POST', 307, ASKED, HTTPS, true],
    ['301 GET', 'GET', 301, ASKED, HTTPS, true],
    ['302 HEAD', 'HEAD', 302, ASKED, HTTPS, true],
    ['303 GET', 'GET', 303, ASKED, HTTPS, true],
    ['standard ports', 'GET', 308, 'http://web-scraping.dev:80/', 'https://web-scraping.dev:443/', true],
    ['301 POST', 'POST', 301, ASKED, HTTPS, false],
    ['304', 'GET', 304, ASKED, HTTPS, false],
    ['300', 'GET', 300, ASKED, HTTPS, false],
    ['no location', 'GET', 308, ASKED, null, false],
    ['location not a URL', 'GET', 308, ASKED, '/scrape', false],
    ['still http', 'GET', 308, ASKED, ASKED, false],
    ['asked in https', 'GET', 308, HTTPS, HTTPS, false],
    ['asked port', 'GET', 308, 'http://web-scraping.dev:8080/', 'https://web-scraping.dev:8080/', false],
    ['location port', 'GET', 308, 'http://web-scraping.dev/', 'https://web-scraping.dev:8443/', false],
    ['other host', 'GET', 308, ASKED, HTTPS.replace('api.', ''), false],
    ['other path', 'GET', 308, ASKED, HTTPS.replace('/scrape', '/next'), false],
    ['other query', 'GET', 308, ASKED, HTTPS.replace('key=a', 'key=b'), false],
    ['user in the location', 'GET', 308, ASKED, HTTPS.replace('//', '//user@'), false],
  ] as [string, string, number, string, string | null, boolean][]
) {
  Deno.test(`httpsUpgrade: ${name}`, () => {
    const response = new Response(null, { status, headers: location === null ? {} : { location } });

    assertEquals(httpsUpgrade(asked, method, response) !== undefined, want);
  });
}

/**
 * Runs a scrape through an API that answers every request with `status` and the same address in https, and returns the
 * requests. Each must come after the body of the answer before it was cancelled.
 */
async function upgradedRequests(config: ScrapeConfig, status: number): Promise<RequestOptions[]> {
  const requests: RequestOptions[] = [];
  let open = 0;
  const client = new ScrapflyClient({ key: KEY, host: 'http://api.web-scraping.dev' });
  const fetchStub = stub(client, 'fetch', (request: RequestOptions) => {
    assertEquals(open, 0, 'answers left open');
    requests.push(request);
    let body: ReadableStream | null = null;
    if (request.method !== 'HEAD') {
      open += 1;
      body = new ReadableStream({
        cancel() {
          open -= 1;
        },
      });
    }
    const location = request.url.replace('http:', 'https:');
    return Promise.resolve(new Response(body, { status, headers: { location } }));
  });

  try {
    const answer = await client.scrape(config);
    assertEquals(answer instanceof Response ? answer.status : answer.result.status_code, status);
  } finally {
    fetchStub.restore();
  }

  return requests;
}

const HEAD = new ScrapeConfig({ url: URL_UNDER_TEST, method: 'HEAD' });
const POST = new ScrapeConfig({ url: URL_UNDER_TEST, method: 'POST', body: 'a=b', proxified_response: true });

for (const [name, config, status] of [['HEAD 301', HEAD, 301], ['proxified POST 308', POST, 308]] as [string, ScrapeConfig, number][]) {
  Deno.test(`scrape ${name}: an http host's redirect to https is followed once`, async () => {
    const [first, second, ...others] = await upgradedRequests(config, status);

    assertEquals(first.url.startsWith('http://api.web-scraping.dev/scrape?'), true);
    assertEquals(second, { ...first, url: first.url.replace('http:', 'https:') });
    assertEquals(others, []);
  });
}

Deno.test('scrape proxified POST 301: the redirect is the response', async () => {
  assertEquals((await upgradedRequests(POST, 301)).length, 1);
});
