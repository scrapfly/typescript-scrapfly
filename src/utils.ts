import { ApiHttpServerError } from './errors.ts';
import { log } from './logger.ts';
import type { Rec } from './types.ts';

const BASE64_CHUNK_BYTES = 0x8000;

export function b64encode(data: string): string {
  const encoded = new TextEncoder().encode(data);
  let binary = '';

  // Encoded in chunks of BASE64_CHUNK_BYTES bytes.
  for (let offset = 0; offset < encoded.length; offset += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...encoded.subarray(offset, offset + BASE64_CHUNK_BYTES));
  }

  return btoa(binary);
}

export function urlsafe_b64encode(data: string): string {
  const base64 = b64encode(data)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return base64;
}

export type RequestOptions = {
  url: string;
  method?: string;
  headers?: any;
  // Body accepts strings, raw bytes, or any FormData-like value. The latter
  // is used by the Crawler client to upload an in-memory URL list as a
  // multipart 'urls' part; fetch() fills in the multipart boundary header
  // automatically when given a FormData instance.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body?: string | Uint8Array | any;
};

const KEY_IN_URL = /(?<=[?&]key=)[^&\s)'"]+/g;

/** Redact API keys in the fetch error's message and stack. */
function maskKey(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = error.message.replace(KEY_IN_URL, 'REDACTED');
  const stack = error.stack?.replace(KEY_IN_URL, 'REDACTED');
  if (message === error.message && stack === error.stack) return error;

  if (error instanceof DOMException) {
    const masked = new DOMException(message, error.name);
    if (stack !== undefined) {
      Object.defineProperty(masked, 'stack', { value: stack, writable: true, configurable: true });
    }
    return masked;
  }
  error.message = message;
  if (stack !== undefined) error.stack = stack;
  return error;
}

export async function fetchRetry(
  config: RequestOptions,
  retries: number = 3,
  retryDelay: number = 1000,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // XXX: note that cloudflare workers don't support init options
      const { url, ...reqInit } = config;
      // The `body` field on RequestOptions is typed as string | Uint8Array for
      // historical reasons. The dnt (deno-to-node) build does not expose the
      // DOM `BodyInit` alias in every lib target, so we cast to `any` here to
      // stay portable across Deno, Node, Bun and Cloudflare Workers. The
      // runtime values (string | Uint8Array) are all valid fetch body inputs.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const init: RequestInit = {
        method: reqInit.method,
        headers: reqInit.headers,
        body: reqInit.body as any,
      };
      const response = await fetch(new Request(url, init));
      // Retry 5xx status codes. A single-attempt caller reads the 5xx body
      // itself: it carries the typed error.
      if (response.status >= 500 && response.status < 600 && retries > 1) {
        const _text = await response.text(); // consume response to prevent leak
        lastError = new ApiHttpServerError(`Fetch failed with status: ${response.status}`, {
          http_status_code: response.status,
        });
        if (attempt < retries) {
          log.debug(`request failed ${response.status} (${_text}): retry ${attempt}/${retries} after ${retryDelay}ms`);
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
        }
      } else {
        return response;
      }
    } catch (cause) {
      const error = maskKey(cause);
      lastError = error;

      // AbortError should never be retried: it means the caller explicitly
      // gave up (cancel token, timeout, etc.) and we shouldn't paper over it.
      const isAbort = error instanceof Error && error.name === 'AbortError';
      if (attempt === retries || isAbort) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }
  }

  throw lastError;
}

export function normalizeHeaders(headers: Rec<string> | Headers): Rec<string> {
  const normalizedHeaders: Rec<string> = {};

  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      normalizedHeaders[key.toLowerCase()] = value;
    });
  } else {
    Object.keys(headers).forEach((key) => {
      normalizedHeaders[key.toLowerCase()] = headers[key];
    });
  }

  return normalizedHeaders;
}
