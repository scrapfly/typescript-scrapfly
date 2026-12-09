import { BrowserConfig } from '../../src/browserconfig.ts';
import { ScrapflyClient } from '../../src/client.ts';
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';

Deno.test('BrowserConfig basic_auth sends the key in an Authorization header', () => {
  const client = new ScrapflyClient({ key: 'scp-test-key' });
  const config = new BrowserConfig({ proxy_pool: 'datacenter', basic_auth: true });

  const url = new URL(client.cloudBrowser(config));
  const headers = client.cloudBrowserHeaders(config);

  assertEquals(url.searchParams.has('api_key'), false);
  assertEquals(url.searchParams.has('key'), false);
  assertEquals(url.searchParams.has('basic_auth'), false);
  assertEquals(url.searchParams.get('proxy_pool'), 'datacenter');
  assertEquals(headers, { Authorization: 'Basic c2NwLXRlc3Qta2V5Og==' });
});

Deno.test('BrowserConfig without basic_auth keeps the key in the URL', () => {
  const client = new ScrapflyClient({ key: 'scp-test-key' });

  for (const config of [undefined, new BrowserConfig(), new BrowserConfig({ basic_auth: false })]) {
    assertEquals(client.cloudBrowser(config), 'wss://browser.scrapfly.io?api_key=scp-test-key');
    assertEquals(client.cloudBrowserHeaders(config), {});
  }
});
