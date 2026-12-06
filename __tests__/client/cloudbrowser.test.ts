import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { ScrapflyClient } from '../../src/client.ts';
import type { CloudBrowserRunInfo, CloudBrowserSession, CloudBrowserStopResult } from '../../src/main.ts';
import type { RequestOptions } from '../../src/utils.ts';
import { responseFactory } from '../utils.ts';

// A key with the characters a query must escape.
const KEY = '__API+KEY/1=__';

type CloudBrowserCall = {
  name: string;
  method: string;
  // The escaped path: the ids hold a space, a slash and a question mark.
  path: string;
  // The retries the call asks of fetch: undefined takes fetchRetry's default, 1 sends it once.
  retries: number | undefined;
  // The start of the error a failed call throws.
  failure: string;
  answer: Record<string, unknown>;
  call: (client: ScrapflyClient) => Promise<unknown>;
};

const CALLS: CloudBrowserCall[] = [
  {
    name: 'cloudBrowserSession',
    method: 'GET',
    path: '/session/checkout%20flow%2F1',
    retries: undefined,
    failure: 'Session get failed',
    answer: {
      session_id: 'checkout flow/1',
      run_id: 'run-1',
      proxy_pool: 'datacenter',
      start_time: '2026-12-06T10:00:00Z',
      runtime_ms: 4200,
      timeout: 900,
      attached_by: 'playwright',
      attached_at: '2026-12-06T10:00:01Z',
      env: 'LIVE',
      project: 'default',
      annotations: { team: 'growth' },
      stop_url: '/run/run-1/stop',
      mcp_endpoint: '/mcp/run-1',
      vnc_enabled: true,
      rtc_enabled: true,
      vnc_password: 'vnc-secret',
      rtc_username: 'rtc-user',
      rtc_password: 'rtc-secret',
      bandwidth_up: 10,
      bandwidth_down: 20,
    } satisfies CloudBrowserSession,
    call: (client) => client.cloudBrowserSession('checkout flow/1'),
  },
  {
    name: 'cloudBrowserRunInfo',
    method: 'GET',
    path: '/run/run%2F1%3Fx/info',
    retries: undefined,
    failure: 'Run info failed',
    answer: {
      run_id: 'run/1?x',
      state: 'finished',
      start_time: '2026-12-06T10:00:00Z',
      end_time: '2026-12-06T10:00:31Z',
      runtime_ms: 31000,
      bandwidth_up: 1,
      bandwidth_down: 2,
      proxy_pool: 'residential',
      session_id: 'checkout flow/1',
      success: false,
      error_code: 'ERR::BROWSER::SESSION_TIMEOUT',
      api_credits: 12,
      navigated_urls: ['https://web-scraping.dev/products'],
      first_url: 'https://web-scraping.dev/products',
    } satisfies CloudBrowserRunInfo,
    call: (client) => client.cloudBrowserRunInfo('run/1?x'),
  },
  {
    name: 'cloudBrowserRunStop',
    method: 'POST',
    path: '/run/run%2F1%3Fx/stop',
    retries: 1,
    failure: 'Run stop failed',
    answer: {
      success: true,
      run_id: 'run/1?x',
      session_id: 'checkout flow/1',
      message: 'Session terminated successfully',
    } satisfies CloudBrowserStopResult,
    call: (client) => client.cloudBrowserRunStop('run/1?x'),
  },
];

// Stubs fetch with one answer and records each request as "METHOD ORIGIN+ESCAPED-PATH key=KEY ua=UA retries=N".
function serve(client: ScrapflyClient, status: number, body: unknown, seen: string[]) {
  return stub(client, 'fetch', async (config: RequestOptions, retries?: number): Promise<Response> => {
    const url = new URL(config.url);
    const ua = (config.headers as Record<string, string> | undefined)?.['user-agent'];
    seen.push(`${config.method} ${url.origin}${url.pathname} key=${url.searchParams.get('key')} ua=${ua} retries=${retries}`);
    return responseFactory(body, { status, headers: { 'Content-Type': 'application/json' } });
  });
}

for (const row of CALLS) {
  Deno.test(`${row.name}: sends ${row.method} to the path of its id and returns the answer`, async () => {
    const client = new ScrapflyClient({ key: KEY });
    const seen: string[] = [];
    const fetchStub = serve(client, 200, row.answer, seen);

    try {
      const got = await row.call(client);

      assertEquals(got, row.answer);
      assertEquals(seen, [
        `${row.method} ${client.CLOUD_BROWSER_API_HOST}${row.path} key=${KEY} ua=Typescript Scrapfly SDK retries=${row.retries}`,
      ]);
    } finally {
      fetchStub.restore();
    }
  });

  Deno.test(`${row.name}: an unknown id throws its 404 with the answer`, async () => {
    const client = new ScrapflyClient({ key: KEY });
    const body = { error: 'Session not found or expired' };
    const fetchStub = serve(client, 404, body, []);

    try {
      const error = await assertRejects(() => row.call(client), Error);

      assertEquals(error.message, `${row.failure}: 404 ${JSON.stringify(body)}`);
    } finally {
      fetchStub.restore();
    }
  });
}

// The stops: one that went through answers 404 when it is sent again, so a failed one is never replayed.
const SENT_ONCE: { name: string; failure: string; call: (client: ScrapflyClient) => Promise<unknown> }[] = [
  { name: 'cloudBrowserRunStop', failure: 'Run stop failed', call: (client) => client.cloudBrowserRunStop('run-1') },
  {
    name: 'cloudBrowserSessionStop',
    failure: 'Session stop failed',
    call: (client) => client.cloudBrowserSessionStop('session-1'),
  },
];

for (const row of SENT_ONCE) {
  Deno.test(`${row.name}: a 503 answer is not retried and is thrown with its body`, async () => {
    const client = new ScrapflyClient({ key: KEY });
    const body = { error: 'unavailable' };
    let sent = 0;
    // The global fetch, under the client's fetchRetry: the retries it makes are counted.
    const fetchStub = stub(globalThis, 'fetch', async (): Promise<Response> => {
      sent++;
      return responseFactory(body, { status: 503, headers: { 'Content-Type': 'application/json' } });
    });

    try {
      const error = await assertRejects(() => row.call(client), Error);

      assertEquals(error.message, `${row.failure}: 503 ${JSON.stringify(body)}`);
      assertEquals(sent, 1);
    } finally {
      fetchStub.restore();
    }
  });
}
