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
  /** Whether a second send does no harm. False when the request creates or charges something. Default: true for GET and HEAD. */
  repeatable?: boolean;
  /** 'manual' returns a redirect as it is. Default: it is followed, by `send` when the key is in a header, else by fetch. */
  redirect?: 'manual';
  /** A proxified scrape: a 5xx that is the page's own, by its reject code, is returned, not thrown. */
  proxified?: boolean;
};

/**
 * The address a scrape sent to `asked` is sent to again, or undefined for a redirect to hand back. It is `asked` itself
 * in https, http then having no port. A 301, 302 or 303 may turn a request into a GET, so it needs a GET or a HEAD,
 * which fetch sends without a body.
 */
export function httpsUpgrade(asked: string, method: string, response: Response): string | undefined {
  const { status } = response;
  const keepsRequest = status === 307 || status === 308 ||
    (status >= 301 && status <= 303 && ['GET', 'HEAD'].includes(method));
  const location = response.headers.get('location') ?? '';
  const url = new URL(asked);
  if (!keepsRequest || url.protocol !== 'http:' || url.port !== '' || !URL.canParse(location)) return undefined;

  url.protocol = 'https:';
  return new URL(location).href === url.href ? url.href : undefined;
}

/**
 * `config` with the API key of its URL's query in an `Authorization: Bearer` header. Undefined, and the key stays in the
 * query, when no header can carry it, when the caller's `fetch` signs in by that header, and for an http host on the
 * standard port, whose redirect to https is to another origin.
 */
function keyInHeader(config: RequestOptions): RequestOptions | undefined {
  const url = new URL(config.url);
  const key = url.searchParams.get('key') ?? '';
  const headers = new Headers(config.headers);
  const plainHttp = url.protocol === 'http:' && url.port === '';
  if (plainHttp || headers.has('authorization') || !/^[\x21-\x7e]+$/.test(key)) return undefined;

  url.searchParams.delete('key');
  headers.set('authorization', `Bearer ${key}`);
  return { ...config, url: url.href, headers };
}

/** Leave the body of `response` unread. Bun 1.1 throws on a body it has already received. */
export async function dropBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is not used.
  }
}

const MAX_REDIRECTS = 20;
const BODY_HEADERS = ['content-encoding', 'content-language', 'content-location', 'content-type'];

/**
 * Send a request once, its key in a header where one can hold it. Its redirects are followed here: Deno 1 sends the
 * header on to another origin. `onRedirect` is called before each one is followed.
 */
async function send(config: RequestOptions, onRedirect: () => void): Promise<Response> {
  const signed = keyInHeader(config);
  let { url, method, headers, body } = signed ?? config;
  const redirect = signed ? 'manual' : config.redirect;
  for (let hop = 0;; hop++) {
    // XXX: note that cloudflare workers don't support init options
    // The `body` field on RequestOptions is typed as string | Uint8Array for
    // historical reasons. The dnt (deno-to-node) build does not expose the
    // DOM `BodyInit` alias in every lib target, so we cast to `any` here to
    // stay portable across Deno, Node, Bun and Cloudflare Workers. The
    // runtime values (string | Uint8Array) are all valid fetch body inputs.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const init: RequestInit = { method, headers, body: body as any };
    const request = new Request(url, init);
    // Bun 1.1 follows a redirect whatever the Request says, but reads fetch's own option.
    const response = await (redirect ? fetch(request, { redirect }) : fetch(request));
    const location = response.headers.get('location');
    if (!signed || config.redirect || !location || ![301, 302, 303, 307, 308].includes(response.status)) {
      return response;
    }

    await dropBody(response);
    if (hop === MAX_REDIRECTS) throw new TypeError('Too many redirects');
    const next = new URL(location, url);
    if (!['http:', 'https:'].includes(next.protocol)) throw new TypeError('Redirect to a URL that is not HTTP(S)');
    if (next.origin !== new URL(url).origin) headers.delete('authorization');
    // As fetch does: a POST becomes a GET, and after a 303 any other method too.
    const { status } = response;
    if ((status < 303 && method === 'POST') || (status === 303 && method !== 'GET' && method !== 'HEAD')) {
      method = 'GET';
      body = undefined;
      BODY_HEADERS.forEach((name) => headers.delete(name));
    }
    url = next.href;
    onRedirect();
  }
}

const KEY_IN_URL = /(?<=[?&]key=)[^&\s)'"]+/g;

/**
 * Redact API keys in every text of a fetch error that can hold the address of the request: its message and stack, its
 * path (Bun), its cause (Deno, Node) and the errors it groups. `seen` holds the errors already read: a cause can lead
 * back to one of them. A property that cannot be written is left as it is.
 */
function maskKey(error: unknown, seen = new Set<unknown>()): unknown {
  if (!(error instanceof Error) || seen.has(error)) return error;
  seen.add(error);
  const { path, cause, errors } = error as { path?: unknown; cause?: unknown; errors?: unknown };
  if (typeof path === 'string') Reflect.set(error, 'path', path.replace(KEY_IN_URL, 'REDACTED'));
  if (cause !== undefined) Reflect.set(error, 'cause', maskKey(cause, seen));
  if (Array.isArray(errors)) Reflect.set(error, 'errors', errors.map((grouped) => maskKey(grouped, seen)));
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
  Reflect.set(error, 'message', message);
  if (stack !== undefined) Reflect.set(error, 'stack', stack);
  return error;
}

const CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  // Bun 1.1 and 1.2
  'ConnectionRefused',
  'FailedToOpenSocket',
]);

type NetworkError = { message?: string; code?: string; syscall?: string; cause?: unknown; errors?: unknown[] };

/** Whether fetch failed before the connection opened, so that nothing was sent. False when the runtime does not say. */
function isConnectError(error: unknown, depth = 0): boolean {
  // The depth ends the walk of an error that is its own cause.
  if (error === null || typeof error !== 'object' || depth > 4) return false;
  const { message, code, syscall, cause, errors } = error as NetworkError;
  // Node, for a name of several addresses: one error per address tried.
  if (errors?.length) return errors.every((attempt) => isConnectError(attempt, depth + 1));
  // Deno names the step in the message, Node sets the code and the system call on the cause, Bun the code on the error.
  return (
    message?.includes('client error (Connect)') ||
    CONNECT_CODES.has(code ?? '') ||
    syscall === 'connect' ||
    syscall === 'getaddrinfo' ||
    isConnectError(cause, depth + 1)
  );
}

/** The code and the text of an API error, which some routes put in `error` instead of `code` or `message`. */
export function errorEnvelope(data: Rec<any>): { code?: string; message?: string } {
  const error = typeof data.error === 'string' ? data.error : undefined;
  const errorIsCode = error?.startsWith('ERR::') ?? false;
  return {
    code: data.code ?? (errorIsCode ? error : undefined),
    message: typeof data.message === 'string' ? data.message : (errorIsCode ? undefined : error),
  };
}

/** The error of a 5xx answer, with the API's own message, code and body when it names them. */
function serverError(status: number, text: string): ApiHttpServerError {
  let data: Rec<any> = {};
  try {
    data = JSON.parse(text) ?? {};
  } catch {
    // not JSON: the status alone
  }
  const { code, message } = errorEnvelope(data);
  return new ApiHttpServerError(`Fetch failed with status: ${status}${message ? `: ${message}` : ''}`, {
    http_status_code: status,
    code,
    api_response: data,
  });
}

/** The reject code of a proxified scrape whose page answered an error status. The API's own errors have another one. */
const PAGE_ERROR = 'ERR::SCRAPE::BAD_UPSTREAM_RESPONSE';

/**
 * Send a request, up to `retries` times. A repeatable one is sent again after a 5xx answer or a network error, any
 * other only when the connection never opened.
 */
export async function fetchRetry(
  config: RequestOptions,
  retries: number = 3,
  retryDelay: number = 1000,
): Promise<Response> {
  const repeatable = config.repeatable ?? ['GET', 'HEAD'].includes((config.method ?? 'GET').toUpperCase());
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= retries; attempt++) {
    let answered = false;
    try {
      const response = await send(config, () => answered = true);
      // Retry 5xx status codes. A single-attempt caller reads the 5xx body
      // itself: it carries the typed error.
      const ofPage = config.proxified === true && response.headers.get('x-scrapfly-reject-code') === PAGE_ERROR;
      if (response.status >= 500 && response.status < 600 && retries > 1 && !ofPage) {
        const _text = await response.text(); // consume response to prevent leak
        lastError = serverError(response.status, _text);
        if (!repeatable) break;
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
      if (attempt === retries || isAbort || !(repeatable || (!answered && isConnectError(cause)))) {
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
    // get() joins the values of a repeated header, where forEach gives each Set-Cookie alone.
    headers.forEach((value, key) => {
      normalizedHeaders[key.toLowerCase()] = headers.get(key) ?? value;
    });
  } else {
    Object.keys(headers).forEach((key) => {
      normalizedHeaders[key.toLowerCase()] = headers[key];
    });
  }

  return normalizedHeaders;
}
