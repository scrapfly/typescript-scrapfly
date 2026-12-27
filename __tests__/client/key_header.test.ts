import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import type { IncomingMessage } from 'node:http';
import { ScrapflyClient } from '../../src/client.ts';
import { ScrapeConfig } from '../../src/scrapeconfig.ts';
import { fetchRetry, type RequestOptions } from '../../src/utils.ts';
import { listen, responseFactory, resultFactory } from '../utils.ts';

const KEY = '__API_KEY__';

/** Runs `call` over a fetch that answers with `answer`, and returns where each request has a key: "SCHEME HEADER QUERY". */
async function keyPlaces(call: () => Promise<unknown>, answer: (request: Request) => Response): Promise<string[]> {
  const seen: string[] = [];
  const fetchStub = stub(globalThis, 'fetch', (input) => {
    const request = input as Request;
    const url = new URL(request.url);
    seen.push(`${url.protocol} ${request.headers.get('authorization')} ${url.searchParams.get('key')}`);
    return Promise.resolve(answer(request));
  });
  try {
    await call();
  } finally {
    fetchStub.restore();
  }
  return seen;
}

for (
  const [name, url, headers, want] of [
    ['https', 'https://httpbin.dev/get?key=a', undefined, 'https: Bearer a null'],
    ['http port', 'http://httpbin.dev:8080/get?key=a', undefined, 'http: Bearer a null'],
    ['http', 'http://httpbin.dev/get?key=a', undefined, 'http: null a'],
    ['space in the key', 'https://httpbin.dev/get?key=a%20b', undefined, 'https: null a b'],
    ['key not ASCII', 'https://httpbin.dev/get?key=%C3%A9', undefined, 'https: null é'],
    ['empty key', 'https://httpbin.dev/get?key=', undefined, 'https: null '],
    ['no key', 'https://httpbin.dev/get', undefined, 'https: null null'],
    ["caller's header", 'https://httpbin.dev/get?key=a', { Authorization: 'Basic b' }, 'https: Basic b a'],
  ] as [string, string, Record<string, string> | undefined, string][]
) {
  Deno.test(`fetchRetry: key in a header, ${name}`, async () => {
    const seen = await keyPlaces(() => fetchRetry({ url, headers }, 1), () => new Response('{}'));

    assertEquals(seen, [want]);
  });
}

Deno.test('scrape: key of an http host redirected to https, in one place', async () => {
  const client = new ScrapflyClient({ key: KEY, host: 'http://api.web-scraping.dev' });
  const config = new ScrapeConfig({ url: 'https://web-scraping.dev/product/1' });

  const seen = await keyPlaces(() => client.scrape(config), ({ url }) => {
    if (url.startsWith('https:')) return responseFactory(resultFactory({}).data);
    return new Response(null, { status: 308, headers: { location: url.replace('http:', 'https:') } });
  });

  assertEquals(seen, [`http: null ${KEY}`, `https: Bearer ${KEY} null`]);
});

/** A server that answers `status` to /first, with the address of `location`, and 200 to the rest. It records each request. */
async function redirecting(status: number, location: (port: number) => string) {
  const seen: string[] = [];
  let port = 0;
  const server = await listen(async (request: IncomingMessage, response) => {
    let body = '';
    // Deno never ends the body of a request sent without one.
    if (request.headers['content-length'] || request.headers['transfer-encoding']) {
      for await (const chunk of request) body += chunk;
    }
    const { authorization = '-', 'content-type': type = '-', 'content-encoding': encoding = '-' } = request.headers;
    seen.push([request.method, request.url, authorization, type, encoding, body].join(' '));
    response.setHeader('connection', 'close');
    if (request.url?.startsWith('/first')) response.writeHead(status, { location: location(port) });
    response.end('{}');
  });
  port = server.port;
  return { ...server, seen };
}

for (
  const [method, status, want] of [
    ['GET', 301, 'GET /next Bearer a - - '],
    ['GET', 303, 'GET /next Bearer a - - '],
    ['HEAD', 303, 'HEAD /next Bearer a - - '],
    ['POST', 301, 'GET /next Bearer a - - '],
    ['POST', 302, 'GET /next Bearer a - - '],
    ['POST', 303, 'GET /next Bearer a - - '],
    ['PATCH', 302, 'PATCH /next Bearer a text/x gzip b=c'],
    ['PATCH', 303, 'GET /next Bearer a - - '],
    ['POST', 307, 'POST /next Bearer a text/x gzip b=c'],
    ['POST', 308, 'POST /next Bearer a text/x gzip b=c'],
  ] as [string, number, string][]
) {
  Deno.test(`fetchRetry: ${status} of a ${method} followed`, async () => {
    const { port, seen, close } = await redirecting(status, () => '/next');
    const request: RequestOptions = { url: `http://127.0.0.1:${port}/first?key=a&url=b%20c`, method };
    if (!['GET', 'HEAD'].includes(method)) {
      Object.assign(request, { body: 'b=c', headers: { 'content-type': 'text/x', 'content-encoding': 'gzip' } });
    }

    let answer;
    try {
      const response = await fetchRetry(request, 1);
      answer = `${response.status} ${await response.text()}`;
    } finally {
      await close();
    }

    assertEquals(answer, method === 'HEAD' ? '200 ' : '200 {}');
    assertEquals(seen.length, 2);
    assertEquals(seen[0].startsWith(`${method} /first?url=b+c Bearer a `), true, seen[0]);
    assertEquals(seen[1], want);
  });
}

Deno.test('fetchRetry: key not sent to another origin', async () => {
  const other = await redirecting(200, () => '');
  const first = await redirecting(308, () => `http://127.0.0.1:${other.port}/next`);

  try {
    const response = await fetchRetry({ url: `http://127.0.0.1:${first.port}/first?key=a` }, 1);
    await response.text();
  } finally {
    await first.close();
    await other.close();
  }

  assertEquals(first.seen, ['GET /first Bearer a - - ']);
  assertEquals(other.seen, ['GET /next - - - ']);
});

Deno.test('fetchRetry: a redirect loop ends', async () => {
  const { port, seen, close } = await redirecting(302, () => '/first');

  try {
    await assertRejects(
      () => fetchRetry({ url: `http://127.0.0.1:${port}/first?key=a` }, 1),
      TypeError,
      'Too many redirects',
    );
  } finally {
    await close();
  }

  assertEquals(seen.length, 21);
});

/** A redirect to `location` whose body cannot be cancelled, as on Bun 1.1. */
function uncancellable(location: string): Response {
  const body = new ReadableStream({
    cancel() {
      throw new TypeError('null is not an object');
    },
  });
  return new Response(body, { status: 308, headers: { location } });
}

Deno.test('fetchRetry: redirect whose body cannot be cancelled', async () => {
  const seen = await keyPlaces(
    () => fetchRetry({ url: 'https://httpbin.dev/first?key=a' }, 1),
    ({ url }) => url.includes('first') ? uncancellable('/next') : new Response('{}'),
  );

  assertEquals(seen, ['https: Bearer a null', 'https: Bearer a null']);
});

Deno.test('scrape: redirect whose body cannot be cancelled', async () => {
  const client = new ScrapflyClient({ key: KEY, host: 'http://api.web-scraping.dev' });
  const config = new ScrapeConfig({ url: 'https://web-scraping.dev/product/1' });

  const seen = await keyPlaces(
    () => assertRejects(() => client.scrape(config), Error, 'redirect: 308'),
    ({ url }) => uncancellable(url.startsWith('https:') ? 'https://httpbin.dev/' : url.replace('http:', 'https:')),
  );

  assertEquals(seen.length, 2);
});

Deno.test('fetchRetry: 308 of a multipart body followed', async () => {
  const { port, seen, close } = await redirecting(308, () => '/next');
  const body = new FormData();
  body.append('urls', new Blob(['https://web-scraping.dev/products']), 'urls.txt');

  try {
    const response = await fetchRetry({ url: `http://127.0.0.1:${port}/first?key=a`, method: 'POST', body }, 1);
    await response.text();
  } finally {
    await close();
  }

  assertEquals(seen.length, 2);
  for (const request of seen) {
    const boundary = /boundary="?([^\s";]+)/.exec(request)?.[1];
    assertEquals(request.includes(` --${boundary}\r\n`), true, request);
    assertEquals(request.includes('https://web-scraping.dev/products'), true, request);
  }
});

Deno.test('fetchRetry: redirect without an address', async () => {
  const fetchStub = stub(globalThis, 'fetch', () => Promise.resolve(new Response(null, { status: 302 })));

  let response;
  try {
    response = await fetchRetry({ url: 'https://httpbin.dev/get?key=a' }, 1);
  } finally {
    fetchStub.restore();
  }

  assertEquals([response.status, fetchStub.calls.length], [302, 1]);
});

Deno.test('fetchRetry: redirect to another scheme not followed', async () => {
  const { port, seen, close } = await redirecting(302, () => 'data:text/plain,a');

  try {
    await assertRejects(() => fetchRetry({ url: `http://127.0.0.1:${port}/first?key=a` }, 1), TypeError, 'not HTTP(S)');
  } finally {
    await close();
  }

  assertEquals(seen.length, 1);
});

for (const [method, sends] of [['POST', 1], ['GET', 2]] as [string, number][]) {
  Deno.test(`fetchRetry: ${method} redirected to a closed port`, async () => {
    const closed = await redirecting(200, () => '');
    await closed.close();
    const { port, seen, close } = await redirecting(307, () => `http://127.0.0.1:${closed.port}/next`);

    try {
      await assertRejects(() => fetchRetry({ url: `http://127.0.0.1:${port}/first?key=a`, method }, 2, 0));
    } finally {
      await close();
    }

    assertEquals(seen.length, sends);
  });
}
