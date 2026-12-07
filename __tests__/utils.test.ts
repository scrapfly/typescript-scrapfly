import { urlsafe_b64encode, fetchRetry } from '../src/utils.ts';
import { ApiHttpServerError } from '../src/errors.ts';
import { assertEquals, assertRejects } from "jsr:@std/assert";
import { stub } from "https://deno.land/std@0.224.0/testing/mock.ts";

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

// The real target's three answers come within this, retry delays included; past it the test fails, naming the stall.
const REAL_TARGET_DEADLINE_MS = 20_000;

Deno.test('fetchRetry: fails after max retries on real target', async () => {
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new Error(`httpbin.dev did not answer within ${REAL_TARGET_DEADLINE_MS} ms`)),
    REAL_TARGET_DEADLINE_MS,
  );
  // The real fetch, bound to the deadline: fetchRetry passes no signal of its own.
  const realFetch = globalThis.fetch;
  const fetchStub = stub(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    realFetch(input, { ...init, signal: deadline.signal })
  );

  try {
    await assertRejects(
      async () => {
        await fetchRetry({"url": "https://httpbin.dev/status/500"}, 3);
      },
      Error,
      'Fetch failed with status: 500'
    );
  } finally {
    clearTimeout(timer);
    fetchStub.restore();
  }
});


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
Deno.test('fetchRetry: a transport error does not print the key', async () => {
  // The stub fails as Deno's fetch does, with the URL in the message and in a stack already formatted.
  const url = 'https://httpbin.dev/anything?key=scp-live-0123456789abcdef&url=x';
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
