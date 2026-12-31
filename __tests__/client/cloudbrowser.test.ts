import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { stub } from 'https://deno.land/std@0.224.0/testing/mock.ts';
import { ScrapflyClient } from '../../src/client.ts';
import * as errors from '../../src/errors.ts';
import type {
  CloudBrowserRunInfo,
  CloudBrowserSession,
  CloudBrowserStopResult,
  VaultItemCreate,
  VaultServiceLink,
} from '../../src/main.ts';
import type { RequestOptions } from '../../src/utils.ts';
import { responseFactory } from '../utils.ts';

// A key with the characters a query must escape.
const KEY = '__API+KEY/1=__';

type CloudBrowserCall = {
  name: string;
  method: string;
  // The escaped path: the ids hold a space, a slash, a question mark or a hash.
  path: string;
  // The retries the call asks of fetch: undefined takes fetchRetry's default, 1 sends it once.
  retries: number | undefined;
  // The start of the error a failed call throws.
  failure: string;
  answer: Record<string, unknown>;
  // What the call gives back for the answer: the answer, nothing (a stop) or its bytes (a video).
  returns: 'answer' | 'nothing' | 'bytes';
  // The id the call is sent with, which the path escapes.
  id: string;
  call: (client: ScrapflyClient, id: string) => Promise<unknown>;
};

const CALLS: CloudBrowserCall[] = [
  {
    name: 'cloudBrowserSession',
    method: 'GET',
    path: '/session/checkout%20flow%2F1',
    retries: undefined,
    failure: 'Session get failed',
    returns: 'answer',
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
    id: 'checkout flow/1',
    call: (client, id) => client.cloudBrowserSession(id),
  },
  {
    name: 'cloudBrowserRunInfo',
    method: 'GET',
    path: '/run/run%2F1%3Fx/info',
    retries: undefined,
    failure: 'Run info failed',
    returns: 'answer',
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
    id: 'run/1?x',
    call: (client, id) => client.cloudBrowserRunInfo(id),
  },
  {
    name: 'cloudBrowserRunStop',
    method: 'POST',
    path: '/run/run%2F1%3Fx/stop',
    retries: 1,
    failure: 'Run stop failed',
    returns: 'answer',
    answer: {
      success: true,
      run_id: 'run/1?x',
      session_id: 'checkout flow/1',
      message: 'Session terminated successfully',
    } satisfies CloudBrowserStopResult,
    id: 'run/1?x',
    call: (client, id) => client.cloudBrowserRunStop(id),
  },
  {
    name: 'cloudBrowserSessionStop',
    method: 'POST',
    path: '/session/checkout%20flow%2F1/stop',
    retries: 1,
    failure: 'Session stop failed',
    returns: 'nothing',
    answer: { success: true },
    id: 'checkout flow/1',
    call: (client, id) => client.cloudBrowserSessionStop(id),
  },
  {
    name: 'cloudBrowserExtensionGet',
    method: 'GET',
    path: '/extension/ext%2F1%3Fx%23y',
    retries: undefined,
    failure: 'Extension get failed',
    returns: 'answer',
    answer: { id: 'ext/1?x#y', name: 'consent clicker' },
    id: 'ext/1?x#y',
    call: (client, id) => client.cloudBrowserExtensionGet(id),
  },
  {
    name: 'cloudBrowserExtensionDelete',
    method: 'DELETE',
    path: '/extension/ext%2F1%3Fx%23y',
    retries: 1,
    failure: 'Extension delete failed',
    returns: 'answer',
    answer: { success: true, message: 'Extension deleted' },
    id: 'ext/1?x#y',
    call: (client, id) => client.cloudBrowserExtensionDelete(id),
  },
  {
    name: 'cloudBrowserVideo',
    method: 'GET',
    path: '/run/run%2F1%3Fx/video',
    retries: undefined,
    failure: 'Video download failed',
    returns: 'bytes',
    answer: { frame: 1 },
    id: 'run/1?x',
    call: (client, id) => client.cloudBrowserVideo(id),
  },
  {
    name: 'cloudBrowserPlayback',
    method: 'GET',
    path: '/run/run%2F1%3Fx/playback',
    retries: undefined,
    failure: 'Playback get failed',
    returns: 'answer',
    answer: { available: true, status: 'ready', video_url: '/run/run-1/video' },
    id: 'run/1?x',
    call: (client, id) => client.cloudBrowserPlayback(id),
  },
];

const GIVES = { answer: 'returns the answer', nothing: 'returns nothing', bytes: 'returns the bytes of the answer' };

// The call's result as the answer it carries: a video's bytes are read back as the JSON they hold.
function carried(row: CloudBrowserCall, got: unknown): unknown {
  if (row.returns === 'bytes') return JSON.parse(new TextDecoder().decode((got as { data: ArrayBuffer }).data));
  return got;
}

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
  Deno.test(`${row.name}: sends ${row.method} to the escaped path of its id and ${GIVES[row.returns]}`, async () => {
    const client = new ScrapflyClient({ key: KEY });
    const seen: string[] = [];
    const fetchStub = serve(client, 200, row.answer, seen);

    try {
      const got = await row.call(client, row.id);

      assertEquals(carried(row, got), row.returns === 'nothing' ? undefined : row.answer);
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
      const error = await assertRejects(() => row.call(client, row.id), Error);

      assertEquals(error.message, `${row.failure}: 404 ${JSON.stringify(body)}`);
    } finally {
      fetchStub.restore();
    }
  });
}

// A run id and the file name of its video: one file name, with no separator, whatever the id holds.
const VIDEO_FILE_NAMES: [string, string][] = [
  ['01JF8Q-run_1.2', '01JF8Q-run_1.2.webm'],
  ['run/1?x', 'run_1_x.webm'],
  ['../etc/passwd', '.._etc_passwd.webm'],
  ['a\\b c#d', 'a_b_c_d.webm'],
];

for (const [runId, filename] of VIDEO_FILE_NAMES) {
  Deno.test(`cloudBrowserVideo: the video of run ${JSON.stringify(runId)} is named ${filename}`, async () => {
    const client = new ScrapflyClient({ key: KEY });
    const fetchStub = serve(client, 200, {}, []);

    try {
      const video = await client.cloudBrowserVideo(runId);

      assertEquals(video.filename, filename);
    } finally {
      fetchStub.restore();
    }
  });
}

const ITEM: VaultItemCreate = {
  type: 'password',
  label: 'web-scraping.dev',
  origin: 'https://web-scraping.dev',
  secret: { password: 'hunter2' },
};
const LINK: VaultServiceLink = {
  linked_service: '1password',
  token: 'service-token',
  linked_service_data: { vault_name: 'Shared' },
};

// Every other call that puts an id into its path, its other arguments valid: crawls, vaults, vault items, a vault's
// service and schedules. A call of two ids has a row for each.
const OTHER_CALLS_OF_AN_ID: { name: string; call: (client: ScrapflyClient, id: string) => Promise<unknown> }[] = [
  { name: 'crawlStatus', call: (client, id) => client.crawlStatus(id) },
  { name: 'crawlUrls', call: (client, id) => client.crawlUrls(id) },
  { name: 'crawlContents', call: (client, id) => client.crawlContents(id, { format: 'markdown' }) },
  {
    name: 'crawlContentsBatch',
    call: (client, id) => client.crawlContentsBatch(id, ['https://web-scraping.dev/products'], ['markdown']),
  },
  { name: 'crawlArtifact', call: (client, id) => client.crawlArtifact(id) },
  { name: 'crawlCancel', call: (client, id) => client.crawlCancel(id) },
  { name: 'crawlRefreshNow', call: (client, id) => client.crawlRefreshNow(id) },
  { name: 'crawlRefreshSettings', call: (client, id) => client.crawlRefreshSettings(id, { enabled: true }) },
  { name: 'crawlRefreshHistory', call: (client, id) => client.crawlRefreshHistory(id) },
  { name: 'cloudBrowserVaultGet', call: (client, id) => client.cloudBrowserVaultGet(id) },
  { name: 'cloudBrowserVaultUpdate', call: (client, id) => client.cloudBrowserVaultUpdate(id, { name: 'logins' }) },
  { name: 'cloudBrowserVaultDelete', call: (client, id) => client.cloudBrowserVaultDelete(id) },
  { name: 'cloudBrowserVaultRotate', call: (client, id) => client.cloudBrowserVaultRotate(id, 'vault-key') },
  { name: 'cloudBrowserVaultItemList', call: (client, id) => client.cloudBrowserVaultItemList(id) },
  {
    name: 'cloudBrowserVaultItemCreate',
    call: (client, id) => client.cloudBrowserVaultItemCreate(id, 'vault-key', ITEM),
  },
  {
    name: 'cloudBrowserVaultItemUpdate, its vault id',
    call: (client, id) => client.cloudBrowserVaultItemUpdate(id, 'item-1', { label: 'web-scraping.dev' }),
  },
  {
    name: 'cloudBrowserVaultItemUpdate, its item id',
    call: (client, id) => client.cloudBrowserVaultItemUpdate('vault-1', id, { label: 'web-scraping.dev' }),
  },
  {
    name: 'cloudBrowserVaultItemDelete, its vault id',
    call: (client, id) => client.cloudBrowserVaultItemDelete(id, 'item-1'),
  },
  {
    name: 'cloudBrowserVaultItemDelete, its item id',
    call: (client, id) => client.cloudBrowserVaultItemDelete('vault-1', id),
  },
  {
    name: 'cloudBrowserVaultServiceLink',
    call: (client, id) => client.cloudBrowserVaultServiceLink(id, 'vault-key', LINK),
  },
  { name: 'cloudBrowserVaultServiceUpdate', call: (client, id) => client.cloudBrowserVaultServiceUpdate(id, {}) },
  { name: 'cloudBrowserVaultServiceUnlink', call: (client, id) => client.cloudBrowserVaultServiceUnlink(id) },
  { name: 'cloudBrowserVaultServiceSync', call: (client, id) => client.cloudBrowserVaultServiceSync(id, 'vault-key') },
  { name: 'cloudBrowserVaultServiceTest', call: (client, id) => client.cloudBrowserVaultServiceTest(id, 'vault-key') },
  { name: 'getSchedule', call: (client, id) => client.getSchedule(id) },
  { name: 'updateSchedule', call: (client, id) => client.updateSchedule(id, { notes: 'weekly' }) },
  { name: 'cancelSchedule', call: (client, id) => client.cancelSchedule(id) },
  { name: 'pauseSchedule', call: (client, id) => client.pauseSchedule(id) },
  { name: 'resumeSchedule', call: (client, id) => client.resumeSchedule(id) },
  { name: 'executeSchedule', call: (client, id) => client.executeSchedule(id) },
];

for (const row of [...CALLS, ...OTHER_CALLS_OF_AN_ID]) {
  // undefined: an untyped JavaScript caller's missing id.
  for (const id of ['', '.', '..', undefined as unknown as string]) {
    Deno.test(`${row.name}: an id of ${JSON.stringify(id)} throws before any request`, async () => {
      const client = new ScrapflyClient({ key: KEY });
      let sent = 0;
      const fetchStub = stub(globalThis, 'fetch', async (): Promise<Response> => {
        sent++;
        return responseFactory({}, { status: 200, headers: { 'Content-Type': 'application/json' } });
      });

      try {
        await assertRejects(() => row.call(client, id), errors.ScrapflyError, 'An id must not be empty, "." or ".."');
        assertEquals(sent, 0);
      } finally {
        fetchStub.restore();
      }
    });
  }
}

// The calls sent once: the stops, the extension delete and the unblock, which a replay can run twice.
const SENT_ONCE: { name: string; failure: string; call: (client: ScrapflyClient) => Promise<unknown> }[] = [
  { name: 'cloudBrowserRunStop', failure: 'Run stop failed', call: (client) => client.cloudBrowserRunStop('run-1') },
  {
    name: 'cloudBrowserSessionStop',
    failure: 'Session stop failed',
    call: (client) => client.cloudBrowserSessionStop('session-1'),
  },
  {
    name: 'cloudBrowserExtensionDelete',
    failure: 'Extension delete failed',
    call: (client) => client.cloudBrowserExtensionDelete('ext-1'),
  },
  {
    name: 'cloudBrowserUnblock',
    failure: 'Unblock failed',
    call: (client) => client.cloudBrowserUnblock({ url: 'https://web-scraping.dev/products' }),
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

for (
  const [file, name] of [
    ['./unpacked/ext.zip', 'ext.zip'],
    ['ext.zip', 'ext.zip'],
    ['C:\\Users\\me\\ext.zip', 'ext.zip'],
    ['my "ext".zip', 'my "ext".zip'],
  ]
) {
  Deno.test(`cloudBrowserExtensionUpload ${file}: sends its bytes as ${name}`, async () => {
    const bytes = new Uint8Array([80, 75, 3, 4, 0, 253, 254, 255]);
    const cwd = Deno.cwd();
    const directory = await Deno.makeTempDir();
    const client = new ScrapflyClient({ key: KEY });
    const requests: RequestOptions[] = [];
    const fetchStub = stub(client, 'fetch', (config: RequestOptions): Promise<Response> => {
      requests.push(config);
      return Promise.resolve(responseFactory({ extension: { id: 'ext-1' }, is_update: false }, { status: 200 }));
    });
    try {
      Deno.chdir(directory);
      await Deno.mkdir('unpacked');
      await Deno.writeFile(file, bytes);

      await client.cloudBrowserExtensionUpload(file);

      const sent = (requests[0].body as FormData).get('file') as File;
      assertEquals(new Uint8Array(await sent.arrayBuffer()), bytes);
      assertEquals(sent.name, name);
      assertEquals(Object.keys(requests[0].headers ?? {}), ['user-agent']);
    } finally {
      fetchStub.restore();
      Deno.chdir(cwd);
      await Deno.remove(directory, { recursive: true });
    }
  });
}
