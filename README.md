# Scrapfly SDK

`npm install scrapfly-sdk`  
`deno add jsr:@scrapfly/scrapfly-sdk`  
`bunx jsr add @scrapfly/scrapfly-sdk`  

Typescript/Javascript SDK for [Scrapfly.io](https://scrapfly.io/) web scraping API which allows to:

-   Scrape the web without being blocked.
-   Use headless browsers to access Javascript-powered page data.
-   Scale up web scraping.
-   ... and [much more](https://scrapfly.io/docs/scrape-api/getting-started)!

For web scraping guides see [our blog](https://scrapfly.io/blog/) and [#scrapeguide](https://scrapfly.io/blog/tag/scrapeguide/) tag for how to scrape specific targets.

The SDK is distributed through:
- [npmjs.com/package/scrapfly-sdk](https://www.npmjs.com/package/scrapfly-sdk)
- [jsr.io/@scrapfly/scrapfly-sdk](https://jsr.io/@scrapfly/scrapfly-sdk)

It runs on Node.js 22 or newer, Deno 1.46 or newer and Bun 1.1 or newer. Each push runs its tests on the oldest and the
newest release of each runtime, with the lowest and the newest version of every dependency the package allows.

## Quick Intro

1. Register a [Scrapfly account for free](https://scrapfly.io/register)
2. Get your API Key on [scrapfly.io/dashboard](https://scrapfly.io/dashboard)
3. Start scraping: 🚀

```javascript
// node 
import { ScrapflyClient, ScrapeConfig } from 'scrapfly-sdk';
// bun
import { ScrapflyClient, ScrapeConfig} from '@scrapfly/scrapfly-sdk';
// deno: 
import { ScrapflyClient, ScrapeConfig } from 'jsr:@scrapfly/scrapfly-sdk';

const key = 'YOUR SCRAPFLY KEY';
const client = new ScrapflyClient({ key });
const apiResponse = await client.scrape(
    new ScrapeConfig({
        url: 'https://web-scraping.dev/product/1',
        // optional parameters:
        // enable javascript rendering
        render_js: true,
        // set proxy country
        country: 'us',
        // turn on the Unblocker (anti-bot bypass)
        unblocker: true,
        // etc.
    }),
);
console.log(apiResponse.result.content); // html content
// Parse HTML directly with SDK (through cheerio)
console.log(apiResponse.selector('h3').text());
```

`client.scrape()` answers a `ScrapeResult`. With `proxified_response: true` it answers the target's raw
`Response` instead, and its TypeScript type says so: a config built from options that name neither (a
`boolean` variable, `any`, or a value typed as plain `ScrapeConfig`) answers `ScrapeResult | Response`,
which an `instanceof` check narrows. Type a variable that holds both proxified and plain configs as plain
`ScrapeConfig`. A target that answers a 4xx or 5xx throws `errors.ApiHttpClientError`, with the reject code in `code`,
the target's status in `httpStatusCode` and its `Response` in `response`.

For more see [/examples](/examples/) directory.  
For more on Scrapfly API see our [getting started documentation](https://scrapfly.io/docs/scrape-api/getting-started)
For Python see [Scrapfly Python SDK](https://github.com/scrapfly/python-scrapfly)

### Proxy pools

`proxy_pool` picks the proxy network: `ScrapeConfig.PUBLIC_DATACENTER_POOL`
(the default), `ScrapeConfig.PUBLIC_RESIDENTIAL_POOL` or
`ScrapeConfig.PUBLIC_TOR_POOL` (the Tor network, the only pool that reaches
`.onion` sites). The anti-bot bypass is a parameter of its own, `unblocker`.
Without `proxy_pool` the SDK sends none.

```javascript
import { CrawlerConfig, ScrapeConfig } from 'scrapfly-sdk';

const result = await client.scrape(
    new ScrapeConfig({
        url: 'https://web-scraping.dev/product/1',
        proxy_pool: ScrapeConfig.PUBLIC_RESIDENTIAL_POOL,
        unblocker: true,
    }),
);
new CrawlerConfig({ url: 'https://web-scraping.dev/', proxy_pool: ScrapeConfig.PUBLIC_RESIDENTIAL_POOL });
```

`ScrapeConfig.BASIC`, `ScrapeConfig.UNBLOCKER`, `ScrapeConfig.UNBLOCKER_ULTRA`
and `ScrapeConfig.AUTO` name pools the API does not accept yet: a request
naming one fails with `ERR::PROXY::POOL_NOT_FOUND`. The Screenshot API picks
its pool itself and ignores `ScreenshotConfig`'s `proxy_pool`. The Cloud
Browser (`BrowserConfig`) keeps its own pools: `datacenter`, `residential`,
`tor` and `byop`.

### `unblocker` (formerly `asp`)

The anti-bot bypass is called `unblocker`. `asp` is its deprecated alias and
keeps working forever, in both `ScrapeConfig` and `CrawlerConfig` - only the
documented name changed, so no existing code needs updating:

```javascript
new ScrapeConfig({ url: 'https://web-scraping.dev/product/1', unblocker: true });
new ScrapeConfig({ url: 'https://web-scraping.dev/product/1', asp: true }); // same thing
```

Both names address one value, so `config.unblocker` and `config.asp` always
read the same and either can be assigned after construction. When both are
supplied to the constructor, `asp` wins - but only when it was actually
supplied: `asp: undefined` is not a supplied value, so `{ ...opts, asp: opts.asp }`
spread-forwarding cannot silently veto an explicit `unblocker: true`.

The request still carries the parameter as `asp` on the wire, in the `/scrape`
query and in the `POST /crawl` body, and only when the feature is ON - both
"off" and "not supplied" drop the key, so the request is byte-identical to the
one the Python, Go and Rust SDKs build for the same intent.

The matching error class is `errors.ScrapflyUnblockerError`, the same class
object as `errors.ScrapflyAspError`, so either name works in a `catch`. The API
error classes (`ScrapflyError` and its subclasses) are exported under the
`errors` namespace, not at the package root; `BrowserDownloadError` and
`ScheduleAPIError` are root exports:

```javascript
import { errors } from 'scrapfly-sdk';

if (err instanceof errors.ScrapflyUnblockerError) {
    // the unblocker could not get through the target's protection
}
```

### Cloud Browser key in an Authorization header

The API key goes in the `api_key` query parameter of the WebSocket URL by default. With `basic_auth: true`, it goes in
an `Authorization: Basic` header instead, and the URL carries no key:

```javascript
import { chromium } from 'playwright';
import { BrowserConfig, ScrapflyClient } from 'scrapfly-sdk';

const client = new ScrapflyClient({ key: '__API_KEY__' });
const config = new BrowserConfig({ basic_auth: true });

const browser = await chromium.connectOverCDP(client.cloudBrowser(config), {
    headers: client.cloudBrowserHeaders(config),
});
const page = await browser.newPage();
await page.goto('https://web-scraping.dev/products');
```

With Puppeteer: `puppeteer.connect({ browserWSEndpoint: client.cloudBrowser(config), headers: client.cloudBrowserHeaders(config) })`.

## Retries

A request that fails before its connection opens (the name does not resolve, the connection is refused) is sent again,
up to 3 times in all, but for the calls sent once, below.

- Reads (`account()`, the status and the content of a crawl, the lists, the monitoring) and `crawlCancel()` are sent
  again after a 5xx answer or a dropped connection too.
- `scrape()`, `scrapeBatch()`, `screenshot()`, `extract()`, `classify()`, `crawlSearch()`,
  `cloudBrowserVaultServiceTest()` and every other call that creates, changes or deletes something are not: the API may
  have done the work, and a second send could do it and charge it again. A 5xx answer throws `ApiHttpServerError`, with
  the API's answer in `args.api_response`. Send the call again yourself where a second one does no harm. A proxified
  scrape whose target answers the 5xx throws `ApiHttpClientError` instead, as for a target's 4xx.
- `crawl()`, `crawlRefreshNow()`, `crawlPrompt()`, `crawlPromptAnswer()`, `crawlExtract()`, `cloudBrowserUnblock()`,
  `cloudBrowserSessionStop()`, `cloudBrowserRunStop()` and `cloudBrowserExtensionDelete()` are sent once, even when the
  connection never opened. A 5xx answer of the last four throws an `Error` with the status and the body.

## Debugging

To enable debug logs set Scrapfly's log level to `"DEBUG"`:

```javascript
import { log } from 'scrapfly-sdk';

log.setLevel('DEBUG');
```

Additionally, set `debug=true` in `ScrapeConfig` to access debug information in [Scrapfly web dashboard](https://scrapfly.io/dashboard):

```typescript
import { ScrapeConfig } from 'scrapfly-sdk';

new ScrapeConfig({
    url: 'https://web-scraping.dev/product/1',
    debug: true,
    // ^ enable debug information - this will show extra details on web dashboard
});
```

## Development

This is a Deno Typescript project that builds to NPM through [DNT](https://github.com/denoland/dnt).

- `/src` directory contains all of the source code with `main.ts` being the entry point.
- `__tests__` directory contains tests for the source code.
- `deno.json` contains meta information
- `build.ts` is the build script that builds the project to nodejs ESM package.
- `/npm` directory will be produced when `built.ts` is executed for building node package.

```bash
# make modifications and run tests
$ deno task test
# run them on Node or Bun: the npm package built with its tests in ./npm-test, installed and tested by that runtime
$ deno task test-node
$ deno task test-bun
# the same with the lowest version of every dependency (pin-lowest rewrites deno.json's imports in place)
$ deno task pin-lowest && deno task test-node lowest
# format
$ deno fmt
# lint
$ deno lint
# build NPM package:
$ deno task build-npm
# list what JSR and npm would publish; fails on anything but the library, README, LICENSE and CHANGELOG, and on an npm
# dependency that deno.json does not import
$ deno task check-package
# publish JSR (the files deno.json's publish.include names):
$ deno publish
# publish NPM:
$ cd npm && npm publish
```