import { fetchRetry, type RequestOptions, urlsafe_b64encode } from '../src/utils.ts';
import { ApiHttpServerError } from '../src/errors.ts';
import { assertEquals, assertRejects, assertStrictEquals } from "jsr:@std/assert";
import { stub } from "https://deno.land/std@0.224.0/testing/mock.ts";
import { type AddressInfo, createServer } from 'node:net';

Deno.test("urlsafe_b64encode should encode a string to base64", () => {
  assertEquals(urlsafe_b64encode('hello+foo/bar====='), 'aGVsbG8rZm9vL2Jhcj09PT09');
});

Deno.test("urlsafe_b64encode multiple + characters should be encoded correctly", () => {
  const inp = 'const is_greater_than_1 = 45 >= 5 ? true : false\nconst is_greater_than_2 = 6435 >= 5 ? true : false';
  const expected = 'Y29uc3QgaXNfZ3JlYXRlcl90aGFuXzEgPSA0NSA-PSA1ID8gdHJ1ZSA6IGZhbHNlCmNvbnN0IGlzX2dyZWF0ZXJfdGhhbl8yID0gNjQzNSA-PSA1ID8gdHJ1ZSA6IGZhbHNl';
  assertEquals(urlsafe_b64encode(inp), expected);
});

Deno.test("urlsafe_b64encode multiple / characters should be encoded correctly as _", () => {
  const inp = 'const has_env1 = window.env1 ? true : false;\nconst has_env2 = window.env2 ? true : false;';
  const expected = 'Y29uc3QgaGFzX2VudjEgPSB3aW5kb3cuZW52MSA_IHRydWUgOiBmYWxzZTsKY29uc3QgaGFzX2VudjIgPSB3aW5kb3cuZW52MiA_IHRydWUgOiBmYWxzZTs';
  assertEquals(urlsafe_b64encode(inp), expected);
});

Deno.test("urlsafe_b64encode encodes an input of 300 KiB and the text comes back", () => {
  const inp = 'line of text with + and / and \u00e9 \u65e5\u672c\n'.repeat(7000);
  const out = urlsafe_b64encode(inp);
  const standard = out.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (out.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(standard), (character) => character.charCodeAt(0));

  assertEquals(new TextDecoder().decode(bytes), inp);
});

Deno.test('fetchRetry: succeeds on first attempt', async () => {
  const fetchStub = stub(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    return new Response('Success', { status: 200 });
  });

  const response = await fetchRetry({"url": "https://scrapfly.io/"});

  assertEquals(await response.text(), 'Success');
  assertEquals(response.status, 200);

  fetchStub.restore();
});

Deno.test('fetchRetry: retries on 500 and succeeds', async () => {
  let callCount = 0;
  const fetchStub = stub(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    callCount++;
    if (callCount < 2) {
      return new Response('Internal Server Error', { status: 500 });
    } else {
      return new Response('Success', { status: 200 });
    }
  });

  const response = await fetchRetry({"url": "https://scrapfly.io/"});

  assertEquals(await response.text(), 'Success');
  assertEquals(response.status, 200);
  assertEquals(callCount, 2);

  fetchStub.restore();
});

Deno.test('fetchRetry: does not retry 4xx', async () => {
  let callCount = 0;
  const fetchStub = stub(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    callCount++;
    return new Response('bad request', { status: 422 });
  });

  const response = await fetchRetry({"url": "https://scrapfly.io/"});

  assertEquals(await response.text(), 'bad request');
  assertEquals(response.status, 422);
  assertEquals(callCount, 1);

  fetchStub.restore();
});

Deno.test('fetchRetry: fails after max retries', async () => {
  let callCount = 0;
  const fetchStub = stub(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    callCount++;
    return new Response('Internal Server Error', { status: 500 });
  });

  const error = await assertRejects(
    async () => {
      await fetchRetry({"url": "https://scrapfly.io/"}, 3);
    },
    ApiHttpServerError,
    'Fetch failed with status: 500'
  );
  assertEquals(error.args.http_status_code, 500);
  assertEquals(callCount, 3);

  fetchStub.restore();
});

const URL_UNDER_TEST = 'https://httpbin.dev/anything';
const failed = (cause: unknown) => new TypeError('fetch failed', { cause });
const system = (code: string, syscall: string) => Object.assign(new Error(`${syscall} ${code}`), { code, syscall });
const coded = (code: string) => Object.assign(new Error(code), { code });
// As measured on Node 22 and 24, Deno 1.46 and 2.5, Bun 1.1, 1.2 and 1.5, but for the addresses that fail differently.
const CONNECT_ERRORS: Record<string, Error> = {
  'Node refused': failed(system('ECONNREFUSED', 'connect')),
  'Node connect ETIMEDOUT': failed(system('ETIMEDOUT', 'connect')),
  'Node unresolved': failed(system('EAI_AGAIN', 'getaddrinfo')),
  'Node connect timeout': failed(coded('UND_ERR_CONNECT_TIMEOUT')),
  'Node several addresses': failed(
    Object.assign(new AggregateError([system('ETIMEDOUT', 'connect'), system('ENETUNREACH', 'connect')]), { code: 'ETIMEDOUT' }),
  ),
  'Deno refused': new TypeError(`error sending request for url (${URL_UNDER_TEST}): client error (Connect): tcp connect error`),
  'Deno unresolved': new TypeError(`error sending request for url (${URL_UNDER_TEST}): client error (Connect): dns error`),
  'Bun refused': coded('ECONNREFUSED'),
  'Bun unresolved': coded('ENOTFOUND'),
  'Bun 1.2 refused': coded('ConnectionRefused'),
  'Bun 1.1 unresolved': coded('FailedToOpenSocket'),
};
const selfCaused = new TypeError('fetch failed');
selfCaused.cause = selfCaused;
const DROPPED_ERRORS: Record<string, Error> = {
  'Node closed': failed(coded('UND_ERR_SOCKET')),
  'Node reset': failed(system('ECONNRESET', 'read')),
  'Node read ETIMEDOUT': failed(system('ETIMEDOUT', 'read')),
  'one address dropped': failed(new AggregateError([system('ECONNREFUSED', 'connect'), system('ECONNRESET', 'read')])),
  'Deno closed': new TypeError(`error sending request for ${URL_UNDER_TEST}: client error (SendRequest): connection closed`),
  'Bun closed': coded('ECONNRESET'),
  'Bun 1.2 closed': coded('ConnectionClosed'),
  'no reason': new TypeError('fetch failed'),
  'its own cause': selfCaused,
};
const RESEND: { name: string; request: RequestOptions; error: Error; sent: number }[] = [
  ...Object.entries(CONNECT_ERRORS).map(([name, error]) => ({ name, request: { url: URL_UNDER_TEST, method: 'POST' }, error, sent: 3 })),
  ...Object.entries(DROPPED_ERRORS).map(([name, error]) => ({ name, request: { url: URL_UNDER_TEST, method: 'POST' }, error, sent: 1 })),
  { name: 'GET dropped', request: { url: URL_UNDER_TEST }, error: DROPPED_ERRORS['Node closed'], sent: 3 },
  { name: 'GET not repeatable', request: { url: URL_UNDER_TEST, repeatable: false }, error: DROPPED_ERRORS['Node closed'], sent: 1 },
  { name: 'POST repeatable', request: { url: URL_UNDER_TEST, method: 'POST', repeatable: true }, error: DROPPED_ERRORS['Node closed'], sent: 3 },
];
for (const row of RESEND) {
  Deno.test(`fetchRetry: ${row.name}, sent ${row.sent}`, async () => {
    const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(row.error));

    try {
      const error = await assertRejects(() => fetchRetry(row.request, 3, 0));

      assertEquals(error, row.error);
      assertEquals(fetchStub.calls.length, row.sent);
    } finally {
      fetchStub.restore();
    }
  });
}

const SERVER_ERRORS = [
  {
    name: 'JSON',
    body: '{"message":"vault unavailable","code":"ERR::VAULT::UNAVAILABLE"}',
    message: 'Fetch failed with status: 503: vault unavailable',
    args: { http_status_code: 503, code: 'ERR::VAULT::UNAVAILABLE', api_response: { message: 'vault unavailable', code: 'ERR::VAULT::UNAVAILABLE' } },
  },
  {
    name: 'code in error',
    body: '{"error":"ERR::SCHEDULER::BACKEND_ERROR","message":"try later"}',
    message: 'Fetch failed with status: 503: try later',
    args: {
      http_status_code: 503,
      code: 'ERR::SCHEDULER::BACKEND_ERROR',
      api_response: { error: 'ERR::SCHEDULER::BACKEND_ERROR', message: 'try later' },
    },
  },
  {
    name: 'code in error alone',
    body: '{"error":"ERR::SCHEDULER::BACKEND_ERROR"}',
    message: 'Fetch failed with status: 503',
    args: { http_status_code: 503, code: 'ERR::SCHEDULER::BACKEND_ERROR', api_response: { error: 'ERR::SCHEDULER::BACKEND_ERROR' } },
  },
  {
    name: 'text in error',
    body: '{"error":"index not ready","code":"ERR::CRAWLER::SEARCH"}',
    message: 'Fetch failed with status: 503: index not ready',
    args: { http_status_code: 503, code: 'ERR::CRAWLER::SEARCH', api_response: { error: 'index not ready', code: 'ERR::CRAWLER::SEARCH' } },
  },
  {
    name: 'message not a text',
    body: '{"message":{"detail":"x"}}',
    message: 'Fetch failed with status: 503',
    args: { http_status_code: 503, code: undefined, api_response: { message: { detail: 'x' } } },
  },
  { name: 'HTML', body: '<html>', message: 'Fetch failed with status: 503', args: { http_status_code: 503, code: undefined, api_response: {} } },
  { name: 'JSON null', body: 'null', message: 'Fetch failed with status: 503', args: { http_status_code: 503, code: undefined, api_response: {} } },
];
for (const row of SERVER_ERRORS) {
  Deno.test(`fetchRetry: POST 503 ${row.name}, sent once`, async () => {
    const fetchStub = stub(globalThis, 'fetch', () => Promise.resolve(new Response(row.body, { status: 503 })));

    try {
      const error = await assertRejects(() => fetchRetry({ url: URL_UNDER_TEST, method: 'POST' }, 3, 0), ApiHttpServerError);

      assertEquals(error.message, row.message);
      assertEquals(error.args, row.args);
      assertEquals(fetchStub.calls.length, 1);
    } finally {
      fetchStub.restore();
    }
  });
}

// XXX: should we support built-in timeout?
/* 
Deno.test('fetchRetry: fails due to timeout', async () => {

  const request = new Request('https://httpbin.dev/delay/3');

  await assertRejects(
    async () => {
      await fetchRetry(request, {}, 3, 100, 1000); // Set a short timeout for the test
    },
    Error,
    'The signal has been aborted'
  );
}); */
for (const name of ['AbortError', 'TimeoutError']) {
  for (const includeUrl of [false, true]) {
    Deno.test(`fetchRetry: ${name} redaction in ${includeUrl ? 'message and stack' : 'stack only'}`, async () => {
      const url = 'https://httpbin.dev/get?key=test-key&url=x';
      const masked = 'https://httpbin.dev/get?key=REDACTED&url=x';
      const failure = new DOMException(includeUrl ? url : 'Aborted', name);
      failure.stack = `${name}: ${failure.message}\n    at fetch (${url})`;
      const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(failure));

      try {
        const error = await assertRejects(() => fetchRetry({ url }, name === 'AbortError' ? 3 : 1, 0), DOMException);

        assertEquals(error.name, name);
        assertEquals(error.message, includeUrl ? masked : 'Aborted');
        assertEquals(error.stack, `${name}: ${error.message}\n    at fetch (${masked})`);
        assertEquals(fetchStub.calls.length, 1);
      } finally {
        fetchStub.restore();
      }
    });
  }
}

Deno.test("fetchRetry: the key is redacted in the address Bun puts in an error's path", async () => {
  const path = 'http://httpbin.dev/anything?key=scp-live-0123456789abcdef&url=x';
  const refused = Object.assign(new Error('Unable to connect'), { path, code: 'ConnectionRefused' });
  const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(refused));

  try {
    const error = await assertRejects(() => fetchRetry({ url: path }, 1), Error, 'Unable to connect');

    assertEquals((error as Error & { path: string }).path, 'http://httpbin.dev/anything?key=REDACTED&url=x');
  } finally {
    fetchStub.restore();
  }
});

Deno.test('fetchRetry: the key is redacted in the errors under an error', async () => {
  const url = 'http://httpbin.dev/anything?key=scp-live-0123456789abcdef&url=x';
  const grouped = new Error(`connect failed (${url})`);
  const cause = Object.assign(new Error(`error sending request for url (${url})`), { errors: [grouped] });
  const failure = Object.assign(new TypeError('fetch failed'), { cause });
  // A cause can lead back to the error it is under.
  Object.assign(grouped, { cause: failure });
  const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(failure));

  try {
    const error = await assertRejects(() => fetchRetry({ url }, 1), TypeError, 'fetch failed');

    assertEquals(cause.message, 'error sending request for url (http://httpbin.dev/anything?key=REDACTED&url=x)');
    assertEquals(texts(error).filter((text) => text.includes('0123456789abcdef')), []);
  } finally {
    fetchStub.restore();
  }
});

Deno.test('fetchRetry: an error that cannot be written is thrown as it is', async () => {
  const url = 'http://httpbin.dev/anything?key=scp-live-0123456789abcdef&url=x';
  const failure = Object.freeze(Object.assign(new TypeError(`fetch failed (${url})`), { path: url, cause: new Error(url) }));
  const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(failure));

  try {
    const error = await assertRejects(() => fetchRetry({ url }, 1));

    assertStrictEquals(error, failure);
  } finally {
    fetchStub.restore();
  }
});

/** Every text `value` holds in its own properties, enumerable or not, and in those of the objects under it. */
function texts(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  return Reflect.ownKeys(value).flatMap((name) => texts(Reflect.get(value, name), seen));
}

for (const [what, accepts] of [['refused', false], ['closed with no answer', true]] as [string, boolean][]) {
  Deno.test(`fetchRetry: no property of the error of a connection ${what} holds the key`, async () => {
    // No header can carry this key: it stays in the address.
    const key = 'scp-live-0123456789abcdef\u00e9';
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    if (!accepts) await new Promise((resolve) => server.close(resolve));

    try {
      const url = `http://127.0.0.1:${port}/get?key=${encodeURIComponent(key)}&url=x`;
      const error = await assertRejects(() => fetchRetry({ url }, 1), Error);

      assertEquals(texts(error).filter((text) => text.includes('0123456789abcdef')), []);
    } finally {
      if (accepts) server.close();
    }
  });
}

Deno.test('fetchRetry: a transport error does not print the key', async () => {
  // The stub fails as Deno's fetch does, with the URL in the message and in a stack already formatted.
  const url = 'http://httpbin.dev/anything?key=scp-live-0123456789abcdef&url=x';
  const transportError = new TypeError(`error sending request for url (${url})`);
  transportError.stack = `TypeError: ${transportError.message}\n    at fetch`;
  const fetchStub = stub(globalThis, 'fetch', () => Promise.reject(transportError));

  let error: Error;
  try {
    error = await assertRejects(() => fetchRetry({ url }, 1), TypeError);
  } finally {
    fetchStub.restore();
  }

  assertEquals(error.message.includes('0123456789abcdef'), false, error.message);
  assertEquals(error.message.includes('key=REDACTED&url=x'), true, error.message);
  assertEquals((error.stack ?? '').includes('0123456789abcdef'), false);
});
