// A proxified scrape whose answer is an error status: the page's own, by its reject code, or the API's.

import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { ScrapflyClient } from '../../src/client.ts';
import { ApiHttpClientError, ApiHttpServerError } from '../../src/errors.ts';
import { ScrapeConfig, type ScrapeConfigOptions } from '../../src/scrapeconfig.ts';
import { stubRetryDelay } from '../utils.ts';

const PAGE_ERROR = 'ERR::SCRAPE::BAD_UPSTREAM_RESPONSE';
const GET: ScrapeConfigOptions = { url: 'https://web-scraping.dev/products', proxified_response: true };
const POST: ScrapeConfigOptions = { ...GET, method: 'POST', body: 'a=1' };

/** The error of a scrape answered `status`, and how many times it was sent. */
async function refusedScrape(
  options: ScrapeConfigOptions,
  status: number,
  headers: Record<string, string>,
  body: string,
  // deno-lint-ignore no-explicit-any
  type: new (...args: any[]) => Error,
) {
  const client = new ScrapflyClient({ key: '__API_KEY__' });
  const answers = stub(globalThis, 'fetch', () => Promise.resolve(new Response(body, { status, headers })));
  const sender = stubRetryDelay(client);

  try {
    const error = await assertRejects(() => client.scrape(new ScrapeConfig(options)), type);

    // deno-lint-ignore no-explicit-any
    return { error: error as any, sent: answers.calls.length };
  } finally {
    sender.restore();
    answers.restore();
  }
}

for (const [method, options] of [['GET', GET], ['POST', POST]] as [string, ScrapeConfigOptions][]) {
  for (const [status, retryable, retryAfter] of [[404, false, 0], [500, false, 0], [503, true, 5]] as [number, boolean, number][]) {
    Deno.test(`scrape proxified ${method}: a page's ${status} keeps its reject code and its Response`, async () => {
      const headers = {
        'x-scrapfly-reject-code': PAGE_ERROR,
        'x-scrapfly-reject-description': 'the page refused',
        'x-scrapfly-reject-retryable': String(retryable),
        'retry-after': '5',
      };

      const { error, sent } = await refusedScrape(options, status, headers, 'the page', ApiHttpClientError);

      assertEquals([error.code, error.httpStatusCode, error.response.status], [PAGE_ERROR, status, status]);
      assertEquals([error.retryable, error.retryAfter], [retryable, retryAfter]);
      assertEquals(error.message, `Proxified scrape error: ${PAGE_ERROR} — the page refused`);
      assertEquals(await error.response.text(), 'the page');
      assertEquals(sent, 1);
    });
  }

  for (
    const [status, code] of [
      [502, undefined],
      [503, '503'],
      [500, 'ERR::API::INTERNAL_ERROR'],
      [504, 'ERR::SCRAPE::OPERATION_TIMEOUT'],
    ] as [number, string | undefined][]
  ) {
    Deno.test(`scrape proxified ${method}: a ${status} of the API with the reject code ${code} is the API's error`, async () => {
      const headers: Record<string, string> = code ? { 'x-scrapfly-reject-code': code } : {};

      const { error, sent } = await refusedScrape(options, status, headers, '{"message":"unavailable"}', ApiHttpServerError);

      assertEquals(error.message, `Fetch failed with status: ${status}: unavailable`);
      assertEquals(error.args.http_status_code, status);
      assertEquals(sent, 1);
    });
  }
}

Deno.test("scrape: a page's 503 is an API error when the scrape is not proxified", async () => {
  const headers = { 'x-scrapfly-reject-code': PAGE_ERROR };

  const { error, sent } = await refusedScrape({ url: GET.url }, 503, headers, '{"message":"refused"}', ApiHttpServerError);

  assertEquals(error.message, 'Fetch failed with status: 503: refused');
  assertEquals(sent, 1);
});
