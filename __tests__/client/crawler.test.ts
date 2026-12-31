import * as errors from '../../src/errors.ts';
import { ScrapflyClient } from '../../src/client.ts';
import { CrawlerConfig } from '../../src/crawlerconfig.ts';
import {
  CrawlerArtifact,
  CrawlerContents,
  CrawlerSearchResponse,
  CrawlerStatus,
  CrawlerUrls,
  isSearchable,
  parseCrawlerPromptStream,
  parseCrawlerRefreshState,
  parseCrawlerSearchState,
  refreshChanged,
} from '../../src/crawlerresult.ts';
import type { CrawlerPromptDone } from '../../src/crawlerresult.ts';
import { Crawl } from '../../src/crawl.ts';
import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { responseFactory, stubRetryDelay } from '../utils.ts';
import type { RequestOptions } from '../../src/utils.ts';

// ----- crawl() -------------------------------------------------------------

Deno.test('crawl: POST /crawl with JSON body, returns uuid', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });

  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl');
    assertEquals(config.method, 'POST');
    assertEquals(configUrl.searchParams.get('key'), KEY);
    const body = JSON.parse(config.body as string);
    assertEquals(body.url, 'https://web-scraping.dev/products');
    assertEquals(body.page_limit, 5);
    return responseFactory(
      { uuid: 'abc-123', status: 'PENDING' },
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  });

  const result = await client.crawl(
    new CrawlerConfig({ url: 'https://web-scraping.dev/products', page_limit: 5 }),
  );
  assertEquals(result.crawler_uuid, 'abc-123');
  assertEquals(result.status, 'PENDING');
  assertEquals(fetchStub.calls.length, 1);
  fetchStub.restore();
});

// The two bodies of a crawl create: the configuration as JSON, or a url_list as a multipart upload.
const CRAWL_CREATES = [
  {
    name: 'json',
    build: () => new CrawlerConfig({ url: 'https://web-scraping.dev/products' }),
    assertSent: (request: RequestOptions) => {
      assertEquals(request.headers['content-type'], 'application/json');
      assertEquals(JSON.parse(request.body as string).url, 'https://web-scraping.dev/products');
    },
  },
  {
    name: 'url list',
    build: () =>
      new CrawlerConfig({ url_list: ['https://web-scraping.dev/product/1', 'https://web-scraping.dev/product/2'] }),
    assertSent: async (request: RequestOptions) => {
      assert(!('content-type' in request.headers), 'fetch sets the multipart content-type and its boundary');
      const form = request.body as FormData;
      assertEquals('url_list' in JSON.parse(await (form.get('config') as Blob).text()), false);
      assertEquals(
        await (form.get('urls') as Blob).text(),
        'https://web-scraping.dev/product/1\nhttps://web-scraping.dev/product/2',
      );
    },
  },
];

// The failures a crawl create meets, each with the answer of the global fetch and the error the caller receives.
const CRAWL_CREATE_FAILURES = [
  {
    name: 'a bad gateway page',
    answer: () => new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
    error: errors.ApiHttpServerError,
    status: 502,
  },
  {
    name: 'a crawler error relayed with a 500',
    answer: () =>
      responseFactory(
        { error: 'engine failed', code: 'ERR::CRAWLER::INTERNAL' },
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      ),
    error: errors.ScrapflyCrawlerError,
    status: 500,
  },
  {
    name: 'a dropped connection',
    answer: (): Response => {
      throw new TypeError('connection reset');
    },
    error: TypeError,
    status: undefined,
  },
];

for (const create of CRAWL_CREATES) {
  Deno.test(`crawl: a ${create.name} create sends its body`, async () => {
    const client = new ScrapflyClient({ key: '__API_KEY__' });
    const sent: RequestOptions[] = [];
    const fetchStub = stub(client, 'fetch', async (request: RequestOptions): Promise<Response> => {
      sent.push(request);
      return responseFactory({ crawler_uuid: 'abc-123', status: 'PENDING' }, {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      await client.crawl(create.build());
      assertEquals(sent.length, 1);
      await create.assertSent(sent[0]);
    } finally {
      fetchStub.restore();
    }
  });

  for (const failure of CRAWL_CREATE_FAILURES) {
    Deno.test(`crawl: a ${create.name} create is sent once after ${failure.name}`, async () => {
      const client = new ScrapflyClient({ key: '__API_KEY__' });
      let sent = 0;
      // The global fetch, under the client's fetchRetry: the retries it makes are counted.
      const fetchStub = stub(globalThis, 'fetch', async (): Promise<Response> => {
        sent++;
        return failure.answer();
      });

      try {
        const error = await assertRejects(() => client.crawl(create.build()), failure.error);
        assertEquals((error as errors.ScrapflyError).args?.http_status_code, failure.status);
        assertEquals(sent, 1);
      } finally {
        fetchStub.restore();
      }
    });
  }
}

Deno.test('crawl: API returns crawler_uuid (canonical) is preferred over uuid', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return responseFactory(
      { crawler_uuid: 'canonical-uuid', uuid: 'fallback-uuid', status: 'PENDING' },
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  });
  const result = await client.crawl(new CrawlerConfig({ url: 'https://web-scraping.dev' }));
  assertEquals(result.crawler_uuid, 'canonical-uuid');
  fetchStub.restore();
});

// The error answers of the crawl calls: a status and its body, JSON or an HTML page, and the error the caller receives.
const CRAWL_ERROR_ANSWERS = [
  {
    name: 'a bad key',
    status: 401,
    body: { error_id: 'x', http_code: 401, message: 'Invalid API key' },
    error: errors.BadApiKeyError,
    message: 'Invalid API key',
  },
  {
    name: 'a rate limit',
    status: 429,
    body: { error_id: 'x', http_code: 429, message: 'Too many requests' },
    error: errors.TooManyRequests,
    message: 'Too many requests',
  },
  {
    name: 'a crawler error',
    status: 422,
    body: {
      error_id: 'x',
      http_code: 422,
      code: 'ERR::CRAWLER::HIGH_FAILURE_RATE',
      message: 'Crawler stopped: high failure rate',
    },
    error: errors.ScrapflyCrawlerError,
    message: 'Crawler stopped: high failure rate',
  },
  {
    name: 'a crawler code in error',
    status: 422,
    body: { error_id: 'x', error: 'ERR::CRAWLER::HIGH_FAILURE_RATE' },
    error: errors.ScrapflyCrawlerError,
    message: 'ERR::CRAWLER::HIGH_FAILURE_RATE',
  },
  {
    name: 'a 4xx that is not a crawler error',
    status: 404,
    body: { error_id: 'x', http_code: 404, code: 'ERR::API::NOT_FOUND', message: 'Not found' },
    error: errors.ApiHttpClientError,
    message: 'Not found',
  },
  {
    name: 'a 4xx with its text in error',
    status: 404,
    body: { error: 'Crawl not found' },
    error: errors.ApiHttpClientError,
    message: 'Crawl not found',
  },
  {
    name: 'a 4xx whose JSON is null',
    status: 404,
    body: null,
    error: errors.ApiHttpClientError,
    message: '{}',
  },
  {
    name: 'a 4xx whose body is not JSON',
    status: 404,
    body: '<html>Not Found</html>',
    error: errors.ApiHttpClientError,
    message: '{}',
  },
  {
    name: 'a 5xx that is not a crawler error',
    status: 500,
    body: { error_id: 'x', http_code: 500, code: 'ERR::API::INTERNAL_ERROR', message: 'Internal error' },
    error: errors.ApiHttpServerError,
    message: 'Internal error',
  },
  {
    name: 'a 5xx whose body is not JSON',
    status: 502,
    body: '<html>Bad Gateway</html>',
    error: errors.ApiHttpServerError,
    message: '{}',
  },
  {
    name: 'a 5xx whose JSON is no error envelope',
    status: 503,
    body: { message: 'upstream timeout' },
    error: errors.ApiHttpServerError,
    message: 'upstream timeout',
  },
];

// Crawl calls, each with whether it sends a 5xx again ('connection': only a request whose connection never opened):
// each throws the error its non-2xx answer names.
const CRAWL_CALLS = [
  {
    name: 'crawl',
    retried: false,
    call: (client: ScrapflyClient) => client.crawl(new CrawlerConfig({ url: 'https://web-scraping.dev' })),
  },
  {
    name: 'crawlPrompt',
    retried: false,
    call: async (client: ScrapflyClient) => {
      for await (const _ of client.crawlPrompt(['abc-123'], 'question')) { /* drained by the throw */ }
    },
  },
  {
    name: 'crawlPromptAnswer',
    retried: false,
    call: (client: ScrapflyClient) => client.crawlPromptAnswer(['abc-123'], 'question'),
  },
  {
    name: 'crawlExtract',
    retried: false,
    call: (client: ScrapflyClient) => client.crawlExtract(['abc-123'], 'products', { type: 'object' }),
  },
  { name: 'crawlRefreshNow', retried: false, call: (client: ScrapflyClient) => client.crawlRefreshNow('abc-123') },
  { name: 'crawlStatus', retried: true, call: (client: ScrapflyClient) => client.crawlStatus('abc-123') },
  { name: 'crawlCancel', retried: true, call: (client: ScrapflyClient) => client.crawlCancel('abc-123') },
  { name: 'crawlUrls', retried: true, call: (client: ScrapflyClient) => client.crawlUrls('abc-123') },
  {
    name: 'crawlContents',
    retried: true,
    call: (client: ScrapflyClient) => client.crawlContents('abc-123', { format: 'markdown' }),
  },
  {
    name: 'crawlContents plain',
    retried: true,
    call: (client: ScrapflyClient) =>
      client.crawlContents('abc-123', {
        format: 'markdown',
        plain: true,
        url: 'https://web-scraping.dev/products',
      }),
  },
  {
    name: 'crawlContentsBatch',
    retried: true,
    call: (client: ScrapflyClient) =>
      client.crawlContentsBatch('abc-123', ['https://web-scraping.dev/products'], ['markdown']),
  },
  { name: 'crawlArtifact warc', retried: true, call: (client: ScrapflyClient) => client.crawlArtifact('abc-123', 'warc') },
  { name: 'crawlArtifact har', retried: true, call: (client: ScrapflyClient) => client.crawlArtifact('abc-123', 'har') },
  {
    name: 'crawlRefreshSettings',
    retried: 'connection',
    call: (client: ScrapflyClient) => client.crawlRefreshSettings('abc-123', { enabled: false }),
  },
  { name: 'crawlRefreshHistory', retried: true, call: (client: ScrapflyClient) => client.crawlRefreshHistory('abc-123') },
  { name: 'crawlSearch', retried: 'connection', call: (client: ScrapflyClient) => client.crawlSearch(['abc-123'], 'question') },
];

for (const crawlCall of CRAWL_CALLS) {
  for (const answer of CRAWL_ERROR_ANSWERS) {
    Deno.test(`${crawlCall.name}: ${answer.name} throws ${answer.error.name}`, async () => {
      const client = new ScrapflyClient({ key: '__API_KEY__' });
      let sent = 0;
      // The global fetch answers under the client's own fetchRetry, its tries kept and its delay dropped.
      const fetchStub = stub(globalThis, 'fetch', async (): Promise<Response> => {
        sent++;
        return typeof answer.body === 'string'
          ? new Response(answer.body, { status: answer.status, headers: { 'Content-Type': 'text/html' } })
          : responseFactory(answer.body, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
      });
      const retryStub = stubRetryDelay(client);
      try {
        const error = await assertRejects(() => crawlCall.call(client), answer.error);
        assertEquals(error.constructor, answer.error);
        assertEquals((error as errors.ScrapflyError).args.http_status_code, answer.status);
        const thrownByFetch = crawlCall.retried !== false && answer.status >= 500;
        const failed = `Fetch failed with status: ${answer.status}`;
        const fetchMessage = typeof answer.body === 'string' ? failed : `${failed}: ${answer.message}`;
        assertEquals(error.message, thrownByFetch ? fetchMessage : answer.message);
        assertEquals(sent, crawlCall.retried === true && answer.status >= 500 ? 3 : 1);
      } finally {
        retryStub.restore();
        fetchStub.restore();
      }
    });
  }
}

// ----- crawlStatus() -------------------------------------------------------

Deno.test('crawlStatus: GET /crawl/{uuid}/status returns parsed CrawlerStatus', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/abc-123/status');
    assertEquals(config.method, 'GET');
    assertEquals(configUrl.searchParams.get('key'), KEY);
    return responseFactory(
      {
        crawler_uuid: 'abc-123',
        status: 'RUNNING',
        is_finished: false,
        is_success: null,
        state: {
          urls_visited: 5,
          urls_extracted: 20,
          urls_failed: 1,
          urls_skipped: 2,
          urls_to_crawl: 12,
          api_credit_used: 50,
          duration: 30,
          stop_reason: null,
          start_time: 1700000000,
          stop_time: 1700000030,
        },
      },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  const status = await client.crawlStatus('abc-123');
  assert(status instanceof CrawlerStatus);
  assertEquals(status.crawler_uuid, 'abc-123');
  assertEquals(status.status, 'RUNNING');
  assertEquals(status.is_finished, false);
  assertEquals(status.is_success, null);
  assertEquals(status.state.urls_visited, 5);
  assertEquals(status.state.urls_extracted, 20);
  assertEquals(status.isRunning, true);
  assertEquals(status.isComplete, false);
  // 5/20 * 100 = 25
  assertEquals(status.progressPct, 25);
  fetchStub.restore();
});

Deno.test('crawlStatus: terminal DONE+success', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return responseFactory(
      {
        crawler_uuid: 'abc-123',
        status: 'DONE',
        is_finished: true,
        is_success: true,
        state: {
          urls_visited: 10,
          urls_extracted: 10,
          urls_failed: 0,
          urls_skipped: 0,
          urls_to_crawl: 0,
          api_credit_used: 100,
          duration: 60,
          stop_reason: 'no_more_urls',
          start_time: 1700000000,
          stop_time: 1700000060,
        },
      },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  const status = await client.crawlStatus('abc-123');
  assertEquals(status.isComplete, true);
  assertEquals(status.isFailed, false);
  assertEquals(status.isRunning, false);
  fetchStub.restore();
});

// Crawl.wait: a DONE crawl with is_success true resolves whatever its stop_reason says (a stop on a limit, or a crawl that
// crawled everything, is a success), and one with is_success false rejects with the reason.
function crawlAnswering(isSuccess: boolean, stopReason: string): { client: ScrapflyClient; restore: () => void } {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const path = new URL(config.url).pathname;
    if (path === '/crawl') {
      return responseFactory(
        { crawler_uuid: 'abc-123', status: 'PENDING' },
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    assertEquals(path, '/crawl/abc-123/status');
    return responseFactory(
      {
        crawler_uuid: 'abc-123',
        status: 'DONE',
        is_finished: true,
        is_success: isSuccess,
        state: {
          urls_visited: isSuccess ? 3 : 0,
          urls_extracted: 10,
          urls_failed: 0,
          urls_skipped: 7,
          urls_to_crawl: 0,
          api_credit_used: 30,
          duration: 12,
          stop_reason: stopReason,
          start_time: 1700000000,
          stop_time: 1700000012,
        },
      },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  return { client, restore: () => fetchStub.restore() };
}

for (const reason of ['backlog_empty', 'retry_backlog_only', 'page_limit', 'max_duration_reached', 'max_api_credit', 'crawler_error'] as const) {
  Deno.test(`Crawl.wait: a DONE crawl with is_success true stopped on ${reason} resolves and keeps its reason`, async () => {
    const { client, restore } = crawlAnswering(true, reason);
    try {
      const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev/products' }));
      await crawl.start();

      await crawl.wait({ pollInterval: 0 });

      const status = await crawl.status(false);
      assertEquals(status.isComplete, true);
      assertEquals(status.state.stop_reason, reason);
    } finally {
      restore();
    }
  });
}

Deno.test('Crawl.wait: a DONE crawl with is_success false rejects with its stop reason', async () => {
  const { client, restore } = crawlAnswering(false, 'seed_url_failed');
  try {
    const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev/products' }));
    await crawl.start();

    const error = await assertRejects(() => crawl.wait({ pollInterval: 0 }), errors.ScrapflyCrawlerError);

    assertEquals(error.message.includes('seed_url_failed'), true);
  } finally {
    restore();
  }
});

// ----- crawlUrls() ---------------------------------------------------------

Deno.test('crawlUrls: GET /crawl/{uuid}/urls parses streaming text (visited)', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/abc-123/urls');
    assertEquals(configUrl.searchParams.get('key'), KEY);
    assertEquals(configUrl.searchParams.get('status'), 'visited');
    assertEquals(configUrl.searchParams.get('page'), '2');
    assertEquals(configUrl.searchParams.get('per_page'), '50');
    // Canonical wire format: one URL per line, plain text.
    return new Response(
      'https://web-scraping.dev/page1\nhttps://web-scraping.dev/page2\n',
      { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  });
  const result = await client.crawlUrls('abc-123', { status: 'visited', page: 2, per_page: 50 });
  assert(result instanceof CrawlerUrls);
  assertEquals(result.urls.length, 2);
  assertEquals(result.urls[0].url, 'https://web-scraping.dev/page1');
  assertEquals(result.urls[0].status, 'visited');
  assertEquals(result.urls[1].url, 'https://web-scraping.dev/page2');
  assertEquals(result.page, 2);
  assertEquals(result.per_page, 50);
  fetchStub.restore();
});

Deno.test('crawlUrls: parses url,reason for failed status', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return new Response(
      'https://web-scraping.dev/404,page_limit\nhttps://web-scraping.dev/500,crawler_error\n',
      { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  });
  const result = await client.crawlUrls('abc-123', { status: 'failed' });
  assertEquals(result.urls.length, 2);
  assertEquals(result.urls[0].url, 'https://web-scraping.dev/404');
  assertEquals(result.urls[0].reason, 'page_limit');
  assertEquals(result.urls[0].status, 'failed');
  assertEquals(result.urls[1].reason, 'crawler_error');
  fetchStub.restore();
});

Deno.test('crawlUrls: empty body yields empty urls array', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return new Response('', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  });
  const result = await client.crawlUrls('abc-123', { status: 'visited' });
  assertEquals(result.urls.length, 0);
  assertEquals(result.page, 1);
  assertEquals(result.per_page, 100);
  fetchStub.restore();
});

// ----- crawlContents() -----------------------------------------------------

Deno.test('crawlContents: JSON mode returns CrawlerContents', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    // Server query param is `formats` (plural) — see crawlContents impl note.
    assertEquals(configUrl.searchParams.get('formats'), 'markdown');
    assertEquals(configUrl.searchParams.get('plain'), null);
    return responseFactory(
      {
        contents: {
          'https://web-scraping.dev/p1': { markdown: '# Page 1' },
          'https://web-scraping.dev/p2': { markdown: '# Page 2' },
        },
        links: { next: null, prev: null },
      },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  const result = await client.crawlContents('abc-123', { format: 'markdown' });
  assert(result instanceof CrawlerContents);
  assertEquals(Object.keys((result as CrawlerContents).contents).length, 2);
  fetchStub.restore();
});

Deno.test('crawlContents: plain mode returns string', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.searchParams.get('plain'), 'true');
    assertEquals(configUrl.searchParams.get('url'), 'https://web-scraping.dev/p1');
    // Server query param is `formats` (plural) — see crawlContents impl note.
    assertEquals(configUrl.searchParams.get('formats'), 'markdown');
    return new Response('# Page 1 markdown content', {
      status: 200,
      headers: { 'Content-Type': 'text/markdown' },
    });
  });
  const result = await client.crawlContents('abc-123', {
    format: 'markdown',
    url: 'https://web-scraping.dev/p1',
    plain: true,
  });
  assertEquals(typeof result, 'string');
  assertEquals(result, '# Page 1 markdown content');
  fetchStub.restore();
});

Deno.test('crawlContents: plain=true without url throws CrawlerConfigError', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  await assertRejects(
    () => client.crawlContents('abc-123', { format: 'markdown', plain: true }),
    errors.CrawlerConfigError,
    'plain=true requires',
  );
});

Deno.test('crawlContents: strict parsing rejects response missing `contents`', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    // `links` present but `contents` missing — server contract violation.
    return responseFactory(
      { links: { next: null, prev: null } },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  await assertRejects(
    () => client.crawlContents('abc-123', { format: 'markdown' }),
    Error,
    "required field 'contents' is missing",
  );
  fetchStub.restore();
});

for (
  const { name, response, content } of [
    { name: 'JSON 404', response: () => responseFactory({ error: 'Content not found for URL' }, { status: 404 }), content: null },
    { name: 'HTML 404', response: () => new Response('<html>Not Found</html>', { status: 404 }), content: null },
    { name: 'page', response: () => new Response('# Products'), content: '# Products' },
  ]
) {
  Deno.test(`Crawl.read: ${name}`, async () => {
    const client = new ScrapflyClient({ key: '__API_KEY__' });
    const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev' }));
    const answers = [responseFactory({ crawler_uuid: 'abc-123', status: 'PENDING' }), response()];
    const fetchStub = stub(client, 'fetch', async (): Promise<Response> => answers.shift()!);

    try {
      await crawl.start();
      assertEquals(await crawl.read('https://web-scraping.dev/products', 'markdown'), content);
    } finally {
      fetchStub.restore();
    }
  });
}

// ----- crawlContentsBatch() ------------------------------------------------

Deno.test('crawlContentsBatch: parses multipart/related response', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const boundary = 'mp-test-boundary';
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: text/markdown',
    'Content-Location: https://web-scraping.dev/page1',
    '',
    '# Page 1',
    `--${boundary}`,
    'Content-Type: text/markdown',
    'Content-Location: https://web-scraping.dev/page2',
    '',
    '# Page 2',
    `--${boundary}--`,
    '',
  ].join('\r\n');

  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/abc-123/contents/batch');
    assertEquals(config.method, 'POST');
    assertEquals(configUrl.searchParams.get('formats'), 'markdown');
    assertEquals(config.body, 'https://web-scraping.dev/page1\nhttps://web-scraping.dev/page2');
    return new Response(multipartBody, {
      status: 200,
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    });
  });

  const result = await client.crawlContentsBatch(
    'abc-123',
    ['https://web-scraping.dev/page1', 'https://web-scraping.dev/page2'],
    ['markdown'],
  );
  assertEquals(result['https://web-scraping.dev/page1']['markdown'], '# Page 1');
  assertEquals(result['https://web-scraping.dev/page2']['markdown'], '# Page 2');
  fetchStub.restore();
});

Deno.test('crawlContentsBatch: empty url list throws', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  await assertRejects(
    () => client.crawlContentsBatch('abc-123', [], ['markdown']),
    errors.CrawlerConfigError,
  );
});

Deno.test('crawlContentsBatch: > 100 urls throws', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const urls = Array.from({ length: 101 }, (_, i) => `https://web-scraping.dev/p${i}`);
  await assertRejects(
    () => client.crawlContentsBatch('abc-123', urls, ['markdown']),
    errors.CrawlerConfigError,
    '100',
  );
});

// ----- crawlArtifact() -----------------------------------------------------

Deno.test('crawlArtifact: GET warc returns CrawlerArtifact with bytes', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const warcBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]);
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.searchParams.get('type'), 'warc');
    return new Response(warcBytes, {
      status: 200,
      headers: { 'Content-Type': 'application/gzip' },
    });
  });
  const artifact = await client.crawlArtifact('abc-123', 'warc');
  assert(artifact instanceof CrawlerArtifact);
  assertEquals(artifact.type, 'warc');
  assertEquals(artifact.data.byteLength, 8);
  fetchStub.restore();
});

Deno.test('crawlArtifact: GET har returns CrawlerArtifact', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const harJson = JSON.stringify({ log: { version: '1.2', entries: [] } });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.searchParams.get('type'), 'har');
    return new Response(harJson, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const artifact = await client.crawlArtifact('abc-123', 'har');
  assertEquals(artifact.type, 'har');
  assert(artifact.data.byteLength > 0);
  fetchStub.restore();
});

// ----- crawlCancel() -------------------------------------------------------

Deno.test('crawlCancel: POST /crawl/{uuid}/cancel returns true on success', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/abc-123/cancel');
    assertEquals(config.method, 'POST');
    return new Response('', { status: 200 });
  });
  const ok = await client.crawlCancel('abc-123');
  assertEquals(ok, true);
  fetchStub.restore();
});

// ----- host override ------------------------------------------------------

Deno.test('client: host override is honored, trailing slashes stripped', () => {
  const client = new ScrapflyClient({ key: '__API_KEY__', host: 'https://api.web-scraping.dev/' });
  assertEquals(client.HOST, 'https://api.web-scraping.dev');
});

Deno.test('client: host omitted defaults to api.scrapfly.io', () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  assertEquals(client.HOST, 'https://api.scrapfly.io');
});

// ----- crawlSearch / crawlPrompt ------------------------------------------

const SEARCH_ENVELOPE = {
  query: 'TLS fingerprint',
  mode: 'hybrid',
  limit: 20,
  completeness: 'exact',
  crawls: [{ crawler_uuid: '0198aaaa', documents: 412, vectors: 18432, index: 'IVF_PQ' }],
  skipped: [{ crawler_uuid: '0198bbbb', reason: 'search_not_ready', status: 'BUILDING' }],
  results: [{
    rank: 1,
    score: 0.927,
    scores: { vector: 0.91, fts: 12.4, rrf: 0.0312 },
    crawler_uuid: '0198aaaa',
    url: 'https://web-scraping.dev/foo',
    title: 'Foo Product',
    source_format: 'markdown',
    content_type: 'application/markdown',
    chunk_id: 3,
    text: 'the matched chunk',
    warc_offset: 728271,
    warc_end: 746643,
    contents_url: 'https://api.scrapfly.io/crawl/0198aaaa/contents?url=x',
  }],
  stats: { duration_ms: 412, crawls_searched: 1, candidates: 150, gcs_gets: 27 },
  crawls_requested: 2,
  crawls_searched: 1,
  crawls_pruned_exact: 0,
  // The completeness envelope names the crawls it could not read, it does not
  // count them. Decoding either as a scalar throws on every real response.
  crawls_skipped_deadline: ['0198cccc'],
  crawls_failed: [{ crawler_uuid: '0198dddd', reason: 'search_failed', status: 'FAILED' }],
  theta: 0.42,
  max_ub_unsearched: null,
  cursor: null,
};

function sseResponse(frames: string): Response {
  return new Response(frames, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

Deno.test('crawlSearch: POSTs the collection body to /crawl/search', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/search');
    assertEquals(config.method, 'POST');
    assertEquals(configUrl.searchParams.get('key'), KEY);
    const body = JSON.parse(config.body as string);
    assertEquals(body.query, 'TLS fingerprint');
    assertEquals(body.crawl_ids, ['0198aaaa', '0198bbbb']);
    assertEquals(body.limit, 20);
    assertEquals(body.mode, 'hybrid');
    assertEquals(body.filters, { url_prefix: 'https://web-scraping.dev/docs/' });
    return responseFactory(SEARCH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const res = await client.crawlSearch(['0198aaaa', '0198bbbb'], 'TLS fingerprint', {
    limit: 20,
    mode: 'hybrid',
    filters: { url_prefix: 'https://web-scraping.dev/docs/' },
  });

  assert(res instanceof CrawlerSearchResponse);
  assertEquals(res.isExact, true);
  assertEquals(res.results.length, 1);
  assertEquals(res.results[0].url, 'https://web-scraping.dev/foo');
  assertEquals(res.results[0].scores.rrf, 0.0312);
  assertEquals(res.results[0].warc_end, 746643);
  assertEquals(res.skipped[0].reason, 'search_not_ready');
  assertEquals(res.crawls[0].vectors, 18432);
  assertEquals(res.crawls_skipped_deadline, ['0198cccc']);
  assertEquals(res.crawls_failed?.[0].crawler_uuid, '0198dddd');
  assertEquals(res.crawls_failed?.[0].reason, 'search_failed');
  // No crawl was left unopened, so no bound exists: null, never 0.
  assertEquals(res.max_ub_unsearched, null);
  assertEquals(res.cursor, null);
  fetchStub.restore();
});

Deno.test('crawlSearch: a single-crawl search is a one-element collection call', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/search');
    assertEquals(JSON.parse(config.body as string).crawl_ids, ['0198aaaa']);
    return responseFactory(SEARCH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  await client.crawlSearch(['0198aaaa'], 'TLS fingerprint');
  fetchStub.restore();
});

Deno.test('crawlSearch: empty crawl_ids rejected before any request', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    throw new Error('no request should be issued');
  });
  await assertRejects(() => client.crawlSearch([], 'q'), errors.ScrapflyCrawlerError);
  await assertRejects(() => client.crawlSearch(['a'], ''), errors.ScrapflyCrawlerError);
  assertEquals(fetchStub.calls.length, 0);
  fetchStub.restore();
});

Deno.test('crawlPrompt: streams source, token and done frames', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  let sentBody: Record<string, any> = {};
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/prompt');
    assertEquals(config.headers.accept, 'text/event-stream');
    sentBody = JSON.parse(config.body as string);
    return sseResponse(
      'event: source\ndata: {"id":1,"crawler_uuid":"0198aaaa","url":"https://web-scraping.dev/foo","score":0.92}\n\n' +
        ':keepalive\n\n' +
        'event: token\ndata: "The"\n\n' +
        'event: token\ndata: " answer"\n\n' +
        // Older servers may include provider details. The SDK should preserve
        // the public fields and actual charge while dropping those details.
        'event: done\ndata: {"sources_used":[1],"sources_dropped":2,"truncated":false,' +
        '"api_credit":3,' +
        '"usage":{"prompt_token_count":1841,"candidates_token_count":260,"thoughts_token_count":118,' +
        '"total_token_count":2219,"cost":{"input":0.000184,"output":0.000378},"model":"gemini-2.5-flash"}}\n\n',
    );
  });

  let answer = '';
  const sources: string[] = [];
  // Typed, not Record<string, any>: an interface that stops declaring one of
  // these fields must fail the type check, not decode into `undefined`.
  let done: CrawlerPromptDone | null = null;
  for await (
    const ev of client.crawlPrompt(['0198aaaa', '0198bbbb'], 'Compare the pricing models.', {
      search: { limit: 30, mode: 'hybrid' },
      model: 'gemini-2.5-flash-lite',
    })
  ) {
    if (ev.event === 'token') answer += ev.data;
    if (ev.event === 'source') sources.push(ev.data.url);
    if (ev.event === 'done') done = ev.data;
  }

  assertEquals(sentBody.generation, { stream: true, model: 'gemini-2.5-flash-lite' });
  assertEquals(sentBody.search, { limit: 30, mode: 'hybrid' });
  assertEquals(answer, 'The answer');
  assertEquals(sources, ['https://web-scraping.dev/foo']);
  assertEquals(done?.sources_used, [1]);
  assertEquals(done?.sources_dropped, 2);
  assertEquals(JSON.parse(JSON.stringify(done)), {
    sources_used: [1], sources_dropped: 2, truncated: false, api_credit: 3,
  });
  fetchStub.restore();
});

for (const credit of [3, 0, null, undefined]) {
  Deno.test(`crawlPrompt: preserves the reported charge ${credit}`, async () => {
    const frame = { sources_used: [], sources_dropped: 0, truncated: false, api_credit: credit };
    let done: CrawlerPromptDone | undefined;
    for await (const event of parseCrawlerPromptStream(sseResponse(`event: done\ndata: ${JSON.stringify(frame)}\n\n`).body!)) {
      if (event.event === 'done') done = event.data;
    }
    assert(done);
    const actual: number | undefined = done.api_credit;
    assertEquals(actual, credit ?? undefined);
  });
}

for (const body of [
  '',
  ':keepalive\n\n',
  'event: token\ndata: "partial"\n\n',
  'event: token\ndata: "partial"\n\nevent: done\ndata: {}\n',
]) {
  Deno.test(`crawlPrompt: rejects incomplete stream ${JSON.stringify(body)}`, async () => {
    let answer = '';
    await assertRejects(async () => {
      for await (const event of parseCrawlerPromptStream(sseResponse(body).body!)) {
        if (event.event === 'token') answer += event.data;
      }
    }, errors.ScrapflyCrawlerError, 'done');
    assertEquals(answer, body.includes('partial') ? 'partial' : '');
  });
}

Deno.test('crawlPrompt: an error frame throws mid-stream', async () => {
  // Generation can fail after tokens were already yielded.
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return sseResponse(
      'event: token\ndata: "partial"\n\n' +
        'event: error\ndata: {"code":"ERR::CRAWLER::PROMPT_GENERATION_FAILED","message":"upstream refused"}\n\n',
    );
  });

  const tokens: string[] = [];
  await assertRejects(
    async () => {
      for await (const ev of client.crawlPrompt(['0198aaaa'], 'hi')) {
        if (ev.event === 'token') tokens.push(ev.data);
      }
    },
    errors.ScrapflyCrawlerError,
  );
  assertEquals(tokens, ['partial']);
  fetchStub.restore();
});

// ----- Crawl wrapper delegation -------------------------------------------

Deno.test('Crawl: search and prompt delegate to the collection endpoints', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const seen: string[] = [];
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const path = new URL(config.url).pathname;
    seen.push(path);
    if (path === '/crawl') {
      return responseFactory(
        { crawler_uuid: 'abc-123', status: 'PENDING' },
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (path === '/crawl/search') {
      assertEquals(JSON.parse(config.body as string).crawl_ids, ['abc-123']);
      return responseFactory(SEARCH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    assertEquals(JSON.parse(config.body as string).crawl_ids, ['abc-123']);
    return sseResponse('event: done\ndata: {"truncated":false}\n\n');
  });

  const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev', search: true }));
  await crawl.start();
  await crawl.search('q');
  for await (const _ of crawl.prompt('q')) { /* drain */ }

  assertEquals(seen, ['/crawl', '/crawl/search', '/crawl/prompt']);
  fetchStub.restore();
});

// ----- /status search block -----------------------------------------------

Deno.test('crawlStatus: the search block is parsed when present', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return responseFactory({
      crawler_uuid: 'abc-123',
      status: 'DONE',
      is_finished: true,
      is_success: true,
      state: {
        urls_visited: 1,
        urls_extracted: 1,
        urls_failed: 0,
        urls_skipped: 0,
        urls_to_crawl: 0,
        api_credit_used: 1,
        duration: 1,
        stop_reason: 'no_more_urls',
        start_time: 1,
        stop_time: 2,
      },
      search: { status: 'READY', documents: 412, vectors: 18432, index: 'IVF_PQ', generation: 1 },
    }, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const status = await client.crawlStatus('abc-123');
  assertEquals(status.search?.status, 'READY');
  assertEquals(status.search?.vectors, 18432);
  assertEquals(isSearchable(status.search), true);
  fetchStub.restore();
});

Deno.test('crawlStatus: the search block is null on a crawl without it', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return responseFactory({
      crawler_uuid: 'abc-123',
      status: 'DONE',
      is_finished: true,
      is_success: true,
      state: {
        urls_visited: 1,
        urls_extracted: 1,
        urls_failed: 0,
        urls_skipped: 0,
        urls_to_crawl: 0,
        api_credit_used: 1,
        duration: 1,
        stop_reason: 'no_more_urls',
        start_time: 1,
        stop_time: 2,
      },
    }, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const status = await client.crawlStatus('abc-123');
  assertEquals(status.search, null);
  assertEquals(isSearchable(status.search), false);
  fetchStub.restore();
});

Deno.test('crawlStatus: search and refresh decode through their field whitelists', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    return responseFactory({
      crawler_uuid: 'abc-123',
      status: 'DONE',
      is_finished: true,
      is_success: true,
      state: {
        urls_visited: 5,
        urls_extracted: 5,
        urls_failed: 0,
        urls_skipped: 0,
        urls_to_crawl: 0,
        api_credit_used: 5,
        duration: 12,
        stop_reason: 'no_more_urls',
        start_time: 1,
        stop_time: 13,
      },
      search: {
        status: 'READY',
        manifest: 'gs://scrapfly-crawler/0198aaaa/index/manifest.json',
        documents: 5,
        vectors: 41,
        dropped: 0,
        queue_depth: 0,
        fragments: 1,
        built_at: '2026-09-03T22:31:41Z',
        index: 'IVF_PQ',
        embedding_model: 'gemini-embedding-001',
        embedding_dimension: 1536,
        generation: 1,
        unmodelled: 'from a newer engine',
      },
      refresh: {
        enabled: true,
        interval_seconds: 3600,
        status: 'RUNNING',
        generation: 4,
        started_at: '2026-09-03T22:31:03Z',
        consecutive_failures: 2,
        history: [],
        unmodelled: 'from a newer engine',
      },
    }, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const status = await client.crawlStatus('abc-123');
  // Counters the index writer always reports. Dropping one from the model
  // leaves undefined here, which is exactly what a caller reading the block
  // to decide whether the index is worth querying would then see.
  assertEquals(status.search?.queue_depth, 0);
  assertEquals(status.search?.fragments, 1);
  assertEquals(status.search?.manifest, 'gs://scrapfly-crawler/0198aaaa/index/manifest.json');
  // Which model we embed with is not the customer's business.
  assertEquals(JSON.stringify(status.search).includes('gemini'), false);
  assertEquals(JSON.stringify(status.search).includes('embedding_'), false);
  // Only GET /status relays these two on the refresh block.
  assertEquals(status.refresh?.started_at, '2026-09-03T22:31:03Z');
  assertEquals(status.refresh?.consecutive_failures, 2);

  // Whitelist, not spread: a key the model does not declare stops at the
  // parser instead of riding through as raw JSON.
  const search = status.search as unknown as Record<string, unknown>;
  const refresh = status.refresh as unknown as Record<string, unknown>;
  assertEquals('unmodelled' in search, false);
  assertEquals('unmodelled' in refresh, false);
  fetchStub.restore();
});

Deno.test('parseCrawlerSearchState: accepts both envelope shapes', () => {
  // The search webhooks and GET /status both nest the block; the block on its
  // own must decode to the same thing.
  const block = { status: 'PARTIAL', documents: 3, vectors: 12, queue_depth: 1, fragments: 2 };
  const flat = parseCrawlerSearchState(block);
  const nested = parseCrawlerSearchState({ crawler_uuid: '0198aaaa', search: block });
  assertEquals(flat.status, nested.status);
  assertEquals(flat.vectors, nested.vectors);
  assertEquals(isSearchable(nested), true);

  // No block at all is not a running build: it reads as disabled.
  const absent = parseCrawlerSearchState({});
  assertEquals(absent.status, 'DISABLED');
  assertEquals(absent.manifest, undefined);
  assertEquals(isSearchable(absent), false);

  // Zero is a count the writer made; it must survive as 0, not fold to absent.
  const empty = parseCrawlerSearchState({ status: 'BUILDING', documents: 0, queue_depth: 0, fragments: 0 });
  assertEquals(empty.documents, 0);
  assertEquals(empty.queue_depth, 0);
  assertEquals(empty.fragments, 0);
});

// ----- crawlRefreshNow / crawlRefreshSettings / crawlRefreshHistory --------

const REFRESH_ENVELOPE = {
  enabled: true,
  interval_seconds: 86400,
  status: 'SCHEDULED',
  generation: 2,
  last_run_at: '2026-09-01T04:00:00Z',
  next_run_at: '2026-09-02T04:00:00Z',
  error: null,
  history: [
    {
      at: '2026-08-31T04:00:00Z',
      generation: 1,
      added: 0,
      updated: 0,
      removed: 0,
      unchanged: 412,
      failed: 0,
      duration_ms: 41200,
      search_status: 'READY',
    },
    {
      at: '2026-09-01T04:00:00Z',
      generation: 2,
      added: 3,
      updated: 7,
      removed: 1,
      unchanged: 404,
      failed: 0,
      duration_ms: 44900,
      search_status: 'READY',
      sample_updated: ['https://web-scraping.dev/pricing'],
      sample_removed: ['https://web-scraping.dev/old'],
    },
  ],
};

Deno.test('crawlRefreshNow: POSTs to /crawl/{uuid}/refresh', async () => {
  const KEY = '__API_KEY__';
  const client = new ScrapflyClient({ key: KEY });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/0198aaaa/refresh');
    assertEquals(config.method, 'POST');
    assertEquals(configUrl.searchParams.get('key'), KEY);
    return responseFactory(REFRESH_ENVELOPE, { status: 202, headers: { 'Content-Type': 'application/json' } });
  });

  const state = await client.crawlRefreshNow('0198aaaa');

  assertEquals(state.enabled, true);
  assertEquals(state.status, 'SCHEDULED');
  assertEquals(state.generation, 2);
  assertEquals(state.next_run_at, '2026-09-02T04:00:00Z');
  assertEquals(state.history?.length, 2);
  assertEquals(refreshChanged(state.history?.[1]), 11);
  assertEquals(state.history?.[1].sample_removed, ['https://web-scraping.dev/old']);
  fetchStub.restore();
});

Deno.test('crawlRefreshNow: does not retry after a connection reset', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  let calls = 0;
  // Keep the real SDK fetch helper: stubbing client.fetch would hide retries.
  const fetchStub = stub(globalThis, 'fetch', async (input): Promise<Response> => {
    assert(input instanceof Request);
    assertEquals(input.method, 'POST');
    assertEquals(new URL(input.url).pathname, '/crawl/0198aaaa/refresh');
    calls++;
    if (calls === 1) throw new TypeError('connection reset');
    return responseFactory(REFRESH_ENVELOPE, { status: 202 });
  });
  try {
    await assertRejects(() => client.crawlRefreshNow('0198aaaa'), TypeError, 'connection reset');
    assertEquals(calls, 1, 'a refresh must issue exactly one billable POST');
  } finally {
    fetchStub.restore();
  }
});

Deno.test('crawlRefreshSettings: PATCHes only the fields passed', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  let body: Record<string, unknown> = {};
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/0198aaaa/refresh');
    assertEquals(config.method, 'PATCH');
    body = JSON.parse(config.body as string);
    return responseFactory(REFRESH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  await client.crawlRefreshSettings('0198aaaa', { enabled: true, interval_seconds: 86400 });
  assertEquals(body, { refresh: true, refresh_interval: 86400 });

  // Turning refresh off must not send an interval, or it would overwrite the
  // period the crawl keeps for when it is turned back on.
  await client.crawlRefreshSettings('0198aaaa', { enabled: false });
  assertEquals(body, { refresh: false });
  fetchStub.restore();
});

Deno.test('crawlRefresh: bad input rejected before any request', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (_config: RequestOptions): Promise<Response> => {
    throw new Error('no request should be issued');
  });
  await assertRejects(() => client.crawlRefreshSettings('0198aaaa', {}), errors.ScrapflyCrawlerError);
  await assertRejects(
    () => client.crawlRefreshSettings('0198aaaa', { interval_seconds: 60 }),
    errors.ScrapflyCrawlerError,
  );
  assertEquals(fetchStub.calls.length, 0);
  fetchStub.restore();
});

Deno.test('crawlRefreshHistory: GETs the timeline newest last', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/0198aaaa/refresh/history');
    assertEquals(config.method, 'GET');
    assertEquals(configUrl.searchParams.get('limit'), '5');
    return responseFactory(REFRESH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const history = await client.crawlRefreshHistory('0198aaaa', { limit: 5 });

  assertEquals(history.map((e) => e.generation), [1, 2]);
  assertEquals(refreshChanged(history[0]), 0);
  assertEquals(history[0].unchanged, 412);
  fetchStub.restore();
});

Deno.test('Crawl.refresh*: delegate to the client', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const paths: string[] = [];
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    const configUrl = new URL(config.url);
    paths.push(configUrl.pathname);
    if (configUrl.pathname === '/crawl') {
      return responseFactory(
        { uuid: '0198aaaa', status: 'PENDING' },
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return responseFactory(REFRESH_ENVELOPE, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev', refresh: true }));
  await crawl.start();
  await crawl.refreshNow();
  await crawl.refreshSettings({ enabled: true });
  await crawl.refreshHistory();

  assertEquals(paths, [
    '/crawl',
    '/crawl/0198aaaa/refresh',
    '/crawl/0198aaaa/refresh',
    '/crawl/0198aaaa/refresh/history',
  ]);
  fetchStub.restore();
});

Deno.test('parseCrawlerRefreshState: accepts both envelope shapes', () => {
  // The refresh endpoints answer with the state at the top level; /status
  // nests it under `refresh`. Both must decode to the same thing.
  const flat = parseCrawlerRefreshState(REFRESH_ENVELOPE);
  const nested = parseCrawlerRefreshState({ crawler_uuid: '0198aaaa', refresh: REFRESH_ENVELOPE });
  assertEquals(flat.generation, nested.generation);
  assertEquals(flat.history?.length, nested.history?.length);

  // A crawl with no refresh block reads as disabled, never as enabled.
  const absent = parseCrawlerRefreshState({});
  assertEquals(absent.enabled, false);
  assertEquals(absent.status, 'DISABLED');
  assertEquals(absent.next_run_at, undefined);
});

Deno.test('parseCrawlerRefreshState: keeps the two fields only /status sends', () => {
  // GET /crawl/{uuid}/status relays the engine's refresh block verbatim, so it
  // carries started_at and consecutive_failures; the three refresh routes
  // render a typed state that declares neither. One type serves both paths,
  // and the whitelist below is the only place the keys can be lost.
  const running = {
    enabled: true,
    interval_seconds: 3600,
    status: 'RUNNING',
    generation: 4,
    started_at: '2026-09-03T22:31:03.851147Z',
    consecutive_failures: 2,
    history: [],
  };
  const nested = parseCrawlerRefreshState({ crawler_uuid: '0198aaaa', refresh: running });
  assertEquals(nested.started_at, '2026-09-03T22:31:03.851147Z');
  assertEquals(nested.consecutive_failures, 2);

  // A settled schedule names no run in flight, and a clean counter is 0 rather
  // than absent: 0 is a claim the server made, undefined is the route not
  // making it.
  const settled = parseCrawlerRefreshState({
    refresh: { ...running, status: 'SCHEDULED', started_at: null, consecutive_failures: 0 },
  });
  assertEquals(settled.started_at, undefined);
  assertEquals(settled.consecutive_failures, 0);

  // PATCH /crawl/{uuid}/refresh answers without either key.
  const routeReply = parseCrawlerRefreshState(REFRESH_ENVELOPE);
  assertEquals(routeReply.started_at, undefined);
  assertEquals(routeReply.consecutive_failures, undefined);
});

// ----- crawlPromptAnswer / crawlExtract -------------------------------------

const PROMPT_SEARCH = {
  completeness: 'exact',
  crawls_requested: 2,
  crawls_searched: 1,
  crawls_pruned_exact: 0,
  skipped: [{ crawler_uuid: '0198bbbb', reason: 'search_not_enabled' }],
};
const PROMPT_SOURCE = { id: 1, crawler_uuid: '0198aaaa', url: 'https://web-scraping.dev/product/1', title: 'Box', score: 0.9 };

Deno.test('crawlPromptAnswer: sends stream false and returns the whole answer', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  let calls = 0;
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions, retries?: number): Promise<Response> => {
    calls++;
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/prompt');
    assertEquals(config.headers.accept, 'application/json');
    assertEquals(retries, 1);
    assertEquals(JSON.parse(config.body as string), {
      prompt: 'What does it sell?',
      crawl_ids: ['0198aaaa', '0198bbbb'],
      generation: { stream: false, model: 'gemini-3.5-flash-lite' },
      search: { limit: 5 },
    });
    return responseFactory({
      prompt: 'What does it sell?',
      answer: 'Chocolate boxes.',
      sources: [PROMPT_SOURCE],
      sources_used: [1],
      sources_dropped: 0,
      truncated: false,
      search: PROMPT_SEARCH,
      api_credit: 5,
    }, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const answer = await client.crawlPromptAnswer(['0198aaaa', '0198bbbb'], 'What does it sell?', {
    search: { limit: 5 },
    model: 'gemini-3.5-flash-lite',
  });

  assertEquals(calls, 1);
  assertEquals(answer.answer, 'Chocolate boxes.');
  assertEquals(answer.sources[0].url, 'https://web-scraping.dev/product/1');
  assertEquals(answer.search.skipped[0].reason, 'search_not_enabled');
  assertEquals(answer.api_credit, 5);
  fetchStub.restore();
});

Deno.test('crawlExtract: sends the schema and returns typed data', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const schema = { type: 'object', properties: { products: { type: 'array' } }, required: ['products'] };
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions, retries?: number): Promise<Response> => {
    const configUrl = new URL(config.url);
    assertEquals(configUrl.origin + configUrl.pathname, client.HOST + '/crawl/extract');
    assertEquals(retries, 1);
    assertEquals(JSON.parse(config.body as string), {
      prompt: 'Every product with its price',
      crawl_ids: ['0198aaaa'],
      schema,
      search: { filters: { url_prefix: 'https://web-scraping.dev/product/' } },
    });
    return responseFactory({
      prompt: 'Every product with its price',
      data: { products: [{ name: 'Box of Chocolate Candy', price: 9.99 }] },
      sources: [PROMPT_SOURCE],
      sources_used: [],
      sources_dropped: 0,
      truncated: false,
      search: PROMPT_SEARCH,
    }, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const result = await client.crawlExtract<{ products: { name: string; price: number }[] }>(
    ['0198aaaa'],
    'Every product with its price',
    schema,
    { search: { filters: { url_prefix: 'https://web-scraping.dev/product/' } } },
  );

  assertEquals(result.data.products[0].price, 9.99);
  assertEquals(result.search.completeness, 'exact');
  fetchStub.restore();
});

Deno.test('crawlExtract: an engine failure relayed as a 5xx keeps its code and message', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchSpy = stub(globalThis, 'fetch', async (): Promise<Response> => {
    return new Response(
      JSON.stringify({ error: 'the model returned no text', code: 'ERR::CRAWLER::PROMPT_GENERATION_FAILED' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  });

  try {
    const error = await assertRejects(
      () => client.crawlExtract(['0198aaaa'], 'products', { type: 'object' }),
      errors.ScrapflyCrawlerError,
      'the model returned no text',
    );
    assertEquals((error as errors.ScrapflyCrawlerError).args.code, 'ERR::CRAWLER::PROMPT_GENERATION_FAILED');
    assertEquals(fetchSpy.calls.length, 1);
  } finally {
    fetchSpy.restore();
  }
});

Deno.test('crawlPromptAnswer: an unreadable 200 body throws instead of returning an empty answer', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (): Promise<Response> => {
    return new Response('{"prompt": "q", "answ', { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  await assertRejects(() => client.crawlPromptAnswer(['0198aaaa'], 'question'), SyntaxError);
  fetchStub.restore();
});

Deno.test('crawlExtract and crawlPromptAnswer: invalid arguments rejected before any request', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const fetchStub = stub(client, 'fetch', async (): Promise<Response> => {
    throw new Error('nothing must be sent');
  });

  await assertRejects(() => client.crawlExtract([], 'products', { type: 'object' }), errors.ScrapflyCrawlerError);
  await assertRejects(() => client.crawlExtract(['0198aaaa'], '', { type: 'object' }), errors.ScrapflyCrawlerError);
  await assertRejects(() => client.crawlExtract(['0198aaaa'], 'products', {}), errors.ScrapflyCrawlerError);
  await assertRejects(
    () => client.crawlExtract(['0198aaaa'], 'products', ['type'] as unknown as Record<string, any>),
    errors.ScrapflyCrawlerError,
  );
  await assertRejects(() => client.crawlPromptAnswer([], 'question'), errors.ScrapflyCrawlerError);
  await assertRejects(() => client.crawlPromptAnswer(['0198aaaa'], ''), errors.ScrapflyCrawlerError);
  fetchStub.restore();
});

Deno.test('Crawl.extract and Crawl.promptAnswer call the collection endpoints with the crawl alone', async () => {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const sent: Record<string, any>[] = [];
  const fetchStub = stub(client, 'fetch', async (config: RequestOptions): Promise<Response> => {
    sent.push({ path: new URL(config.url).pathname, body: JSON.parse(config.body as string) });
    return responseFactory(
      { prompt: 'q', answer: 'a', data: {}, sources: [], sources_used: [], sources_dropped: 0, truncated: false, search: PROMPT_SEARCH },
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  const crawl = new Crawl(client, new CrawlerConfig({ url: 'https://web-scraping.dev/products' }));
  (crawl as any)._uuid = '0198aaaa';

  await crawl.promptAnswer('q');
  await crawl.extract('q', { type: 'object' });

  assertEquals(sent.map((s) => [s.path, s.body.crawl_ids]), [['/crawl/prompt', ['0198aaaa']], ['/crawl/extract', ['0198aaaa']]]);
  fetchStub.restore();
});

Deno.test('Crawl.extract and Crawl.promptAnswer reject, never throw, before the crawl started', async () => {
  const crawl = new Crawl(new ScrapflyClient({ key: '__API_KEY__' }), new CrawlerConfig({ url: 'https://web-scraping.dev/products' }));

  const extract = crawl.extract('q', { type: 'object' });
  const answer = crawl.promptAnswer('q');

  await assertRejects(() => extract, errors.ScrapflyCrawlerError, 'not been started');
  await assertRejects(() => answer, errors.ScrapflyCrawlerError, 'not been started');
});

Deno.test('CrawlerArtifact.save writes the bytes, over a file that exists', async () => {
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
  const file = await Deno.makeTempFile();
  try {
    await Deno.writeFile(file, new Uint8Array(32));

    await new CrawlerArtifact('warc', bytes).save(file);

    assertEquals(await Deno.readFile(file), bytes);
  } finally {
    await Deno.remove(file);
  }
});
