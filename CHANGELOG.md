# Changelog

## 4.0.0 (2027-01-01)

### Breaking changes

- **`crawlCancel`, `crawlStatus`, `crawlSearch`, `crawlRefreshSettings` and the calls that read a crawl throw the error
  of every 4xx answer**: `TooManyRequests`, `BadApiKeyError`, `ScrapflyCrawlerError` or `ApiHttpClientError`, each an
  `HttpError`. For a 404 `Crawl not found`, `crawlCancel` returned `true` and `crawlStatus` an empty status.
  To do: catch `HttpError` around the calls where a refusal is expected.
- **A crawl error whose code the API gives in `error` is a `ScrapflyCrawlerError`, with that code in `args.code`.** It
  was an `ApiHttpClientError`, or an `ApiHttpServerError` for a 5xx, with an empty code.
  To do: where you caught one of them around a Crawler API call, catch `ScrapflyCrawlerError`, or `HttpError` for all.
- **A call that creates, changes or charges something is sent again only when the connection never opened.** The calls
  are `scrape`, `scrapeBatch`, `screenshot`, `extract`, `classify`, `crawlSearch`, `crawlRefreshSettings`,
  `executeSchedule`, `cloudBrowserVaultServiceTest` and those that create, change or delete a vault, its items and
  services or a schedule, or upload an extension. They were sent up to 3 times after a 5xx answer or a dropped
  connection too, so one call could create or charge something twice.
  To do: a passing 5xx of the API that the SDK hid now throws `ApiHttpServerError`, and a dropped connection its network
  error. Catch them and send the call again where a second one does no harm.
- **`scrape` returns the redirect of a scraped page instead of following it.** A `HEAD` scrape has the page's 3xx in
  `result.status_code`, with `success` true, and a proxified one is the page's 3xx `Response` with its `Location`.
  To do: read the `Location` and scrape it where you need the page it names.
- **`scrape` follows one redirect of the API's host alone**: that of an `http://` host to the same address in
  `https://`, a 301, 302 or 303 only for a `GET` or `HEAD`. Any other throws `ApiHttpClientError`, or is the answer of a
  `HEAD` or proxified scrape.
  To do: give `host` the final URL.
- **A proxified `scrape` of a page that answers a 5xx throws `ApiHttpClientError`, as for a page's 4xx**, with the
  reject code in `code`, the page's status in `httpStatusCode` and its `Response` in `response`. It threw an
  `ApiHttpServerError` with none of them. A 5xx of the API itself still throws `ApiHttpServerError`.
  To do: where you caught `ApiHttpServerError` around a proxified scrape for a page's 5xx, catch `ApiHttpClientError`,
  or `HttpError` for both.
- **`extract` throws `ExtractionApiError` for a 201 that names no job.** It returned a result with no data.
  To do: catch `ExtractionApiError`, or `HttpError`, around an extraction with a webhook.

### Added

- `ExtractionResult.job_uuid`: the job of an extraction with a webhook, whose data goes to the webhook. It is `null`
  for any other extraction.

### Changed

- The API key is sent in the header `Authorization: Bearer`, no longer in the URL of a request. It stays in the URL of
  the Cloud Browser's WebSocket (`cloudBrowser`), in every request to a host that starts with `http://` with no port, in
  every request with a key no header can carry, and in the requests a `fetch` you gave the client gets. A redirect to
  another host or port does not carry the header: give `host` and `cloudBrowserHost` the final URL.
- `ApiHttpServerError` holds the API's own message, and its code and answer in `args`: it named the status alone.
- The docs of a scrape's result say that `config.proxy_pool` and `context.proxy.pool` may be absent, and to read the
  pool in `config.proxy_pool`.
- The license names Joam Intelligence, LLC as the copyright holder. Its terms are the same.

### Fixed

- The npm package starts in Cloudflare Workers with the `nodejs_compat` flag: loading it threw `__dirname is not
  defined`. It no longer depends on `@deno/shim-deno`.
- The warning that `session_sticky_proxy` is ignored without a `session` is logged only when you set the option to
  `true`, once per `ScrapeConfig`: every request with no session logged it.
- `cloudBrowserExtensionUpload` sends the name of the file alone for a Windows path: it sent the whole path. A double
  quote in the name no longer breaks the upload.
- The address in a network error has its key masked under Bun and newer versions of Deno too, in the error and in the
  errors under it.
- `log.setLevel` prints the lines of the level you set and of the levels above it. `WARN` and the default, `INFO`, hid
  the errors, and `ERROR` printed the infos and the warnings. You will now see, at every level, the errors of the
  webhook server: a request it refuses, a body it cannot read, an exception of your callback. With `ERROR` you will no
  longer see infos nor warnings. The error a call throws is printed at `DEBUG` alone.
- `extract` returns the `data_quality` of the API's answer: it was always `undefined`.
- `Crawl.read` returns `null` for every 404: it returned the text of the error as the content of the page.
- A request that is aborted or times out throws its own `AbortError` or `TimeoutError`: it threw a `TypeError`.
- The `config` of a `HEAD` scrape's result holds the parameters of the scrape alone.
- A `HEAD` scrape has its log in `uuid` and `result.log_url`, and all the values of a header the page repeats, joined
  with `, `. With a webhook, its status is `QUEUED`, `success` is false and the status code is 0 until it runs.

## 3.0.0 (2026-12-09)

### Breaking changes (TypeScript only)

- **A Crawler API call sent once throws `ApiHttpServerError` for a 5xx answer that names no crawler error.** It threw
  `ApiHttpClientError`, the 4xx error, which is not its parent class: both extend `HttpError`. The calls are `crawl`,
  `crawlPrompt`, `crawlPromptAnswer` and `crawlExtract`.
  To do: where you caught `ApiHttpClientError` around one of them to handle a 5xx, catch `ApiHttpServerError`, or
  `HttpError` for both.

### Added

- `BrowserConfig({ basic_auth: true })` sends the Cloud Browser API key in an `Authorization: Basic` header instead of
  the `api_key` query parameter: `cloudBrowserHeaders(config)` (or `config.websocketHeaders(apiKey)`) returns the header, and
  `cloudBrowser(config)` (or `config.websocketUrl(apiKey)`) a URL without the key.
- `cloudBrowserSession(sessionId)`: one running Cloud Browser session of the key's project and environment, with its
  `run_id`, as a `CloudBrowserSession`.
- `cloudBrowserRunInfo(runId)`: a Cloud Browser run's state, its time and bandwidth, and the API credits it costs, as a
  `CloudBrowserRunInfo`.
- `cloudBrowserRunStop(runId)`: stops a Cloud Browser run by its run id. It is sent once.

### Changed

- `cloudBrowserSessionStop(sessionId)` is sent once: a 5xx or a network error is thrown at once, not retried, since a
  stop that went through answers 404 when it is sent again.
- `crawl(config)` sends the crawl create once: a 5xx or a network error is thrown at once, not retried, since a replay
  starts a second crawl of the same seed. A 5xx whose body names a crawler error is thrown as that
  `ScrapflyCrawlerError`; any other 5xx, a body that is not JSON included, as an `ApiHttpServerError` with its status.
- The npm package and the JSR package accept a range of each dependency, from the version they pinned:
  `cheerio` `^1.0.0-rc.12`, `@msgpack/msgpack` `^3.0.0` and `@std/path` `^1.0.1`. The npm package declares Node.js 22
  or newer (`engines`) and carries this changelog.
- The tests run on every push on Node.js, Deno and Bun, each at its oldest supported and its newest release, with the
  lowest and the newest version of every dependency.

### Fixed

- A call sent again on a 5xx throws `ApiHttpServerError` with the status once its tries are spent: it threw a plain
  `Error`, which `ApiHttpServerError` extends. The crawl reads (`crawlStatus`, `crawlCancel` and the others) are among
  them. Not a breaking change: a `catch` of `Error` still catches it.
- `crawlRefreshNow` throws the typed error of a 4xx or 5xx answer, as `crawl` does: a body that is not JSON threw a
  `SyntaxError`, and a JSON 5xx with no error envelope was returned as the refresh state. Not a breaking change.
- From the JSR package on Node.js and Bun, `saveScreenshot` makes its directory and writes the image,
  `CrawlerArtifact.save` writes its file, and `cloudBrowserExtensionUpload` reads its file.
- `cloudBrowserSessionStop`, `cloudBrowserExtensionGet`, `cloudBrowserExtensionDelete`, `cloudBrowserVideo` and
  `cloudBrowserPlayback` put their id into the path as one escaped segment, as the vault calls do: an id holding `/`,
  `?`, `#` or a space no longer reaches another route.
- Every call that puts an id into its path (a Cloud Browser session, run, extension, vault or vault item, a crawl, a
  schedule) throws a `ScrapflyError` before any request for an id of `""`, `"."` or `".."`, which `new URL()` dropped or
  resolved to another route: `cloudBrowserExtensionDelete('..')` sent its `DELETE` to `/`. From JavaScript, an id that
  is not a string (`undefined`, `null`) is refused the same way. The crawl refresh calls refuse an empty uuid with this
  `ScrapflyError` too, no longer a `ScrapflyCrawlerError`.
- `cloudBrowserUnblock()` and `cloudBrowserExtensionDelete(extensionId)` are sent once: a 5xx or a network error is
  thrown at once, not retried, since a replayed unblock could open a second browser session.
- `cloudBrowserVideo(runId)` names its file with the run id's characters outside `A-Z`, `a-z`, `0-9`, `.`, `_` and `-`
  replaced by `_`: a run id holding `/` or `..` gave a `filename` that pointed into another directory.

## 2.1.0 (2026-12-04)

### Added

- The `axtree` format, a compact outline of the page's accessibility tree: `Format.AXTREE` (or `'axtree'`) as a
  scrape's `format`, with its options (`axtree:no_links,only_content`), and `'axtree'` in `CrawlerContentFormat`, for a
  crawler's `content_formats` and the reads of its contents.

### Fixed

- A crawl's multipart contents are keyed by the format the API names for each part (`X-Scrapfly-Content-Format`), so
  two formats of one MIME type (`text` and `axtree`) no longer overwrite each other. A lone `text/plain` part is
  `axtree` when `axtree` is the only format asked.

## 2.0.0 (2026-11-30)

### Breaking changes (TypeScript only)

- **`CrawlerStopReason` lists the values `state.stop_reason` returns.** It gains `backlog_empty`, `retry_backlog_only`,
  `max_duration_reached`, `target_not_allowed`, `webhook_not_found`, `remote_list_fetch_failed`,
  `remote_list_too_large`, `worker_interrupted` and `internal_error`. `max_duration`, `no_api_credit_left` and
  `worker_interupted` stay in it as the deprecated `LegacyCrawlerStopReason`: the API no longer sets them, and
  `worker_interupted` is the misspelled value of crawls stored before its correction. Nothing changes at runtime.
  To do: compare with `max_duration_reached` where you compared with `max_duration`. A `switch` over the type that is
  exhaustive, and a `Record<CrawlerStopReason, ...>`, need the new members.

### Added

- `BrowserConfig`'s `share_cdp` joins an existing named browser on a new tab.
- `BrowserConfig`'s `network_policy` allows or blocks domains (with their subdomains) and IP addresses for the
  session. An allow list blocks every host it does not match. Its type, `NetworkPolicy`, is exported.

### Changed

- The errors `extract()` throws (`ExtractionApiError`, `BadApiKeyError`, `ApiHttpClientError`) carry `args` with
  `http_status_code`, `code` and `api_response`.

### Fixed

- A large `js`, `js_scenario` or ephemeral extraction template no longer throws `RangeError: Maximum call stack size
  exceeded` while it is encoded.

## 1.0.0 (2026-11-15)

Nothing changes at runtime: every request and answer is the one 0.12 sends and returns. The major version is for
TypeScript: some code that compiled against 0.12 needs a change to compile against 1.0.

### Breaking changes (TypeScript only)

- **`client.scrape()` is typed by its config.** `ScrapeConfig` is now generic over the options it was built from, and
  `scrape()` answers `Promise<ScrapeResult>` for a config without `proxified_response` (or with `false`),
  `Promise<Response>` with `proxified_response: true`, and `Promise<ScrapeResult | Response>` when the options do not
  say which (a `boolean` variable, `any`, or a value typed as plain `ScrapeConfig`). `result.result.content` now
  compiles without a cast.
  - **A cast or a narrowing between the two answers no longer compiles** where the type is now known:
    `(await client.scrape(new ScrapeConfig({ url }))) as Response` is refused (the answer is a `ScrapeResult`), and
    after `if (r instanceof ScrapeResult) { ... } else { ... }` (or `'result' in r`) the `else` branch is `never`, so
    reading `r.status` or `r.headers` there fails. Remove the cast or the dead branch, or type the config as plain
    `ScrapeConfig` to keep the union.
  - **A subclass or a typed mock that overrides `scrape`** with `scrape(config: ScrapeConfig): Promise<ScrapeResult |
    Response>` no longer matches. Declare it as `scrape<O extends ScrapeConfigOptions>(config: ScrapeConfig<O>):
    Promise<ScrapeAnswer<O>>` (both types are exported), and return `super.scrape(config)` (a subclass) or a value
    cast to `ScrapeAnswer<O>` (a mock).
  - **A variable that holds both a proxified and a plain config** takes the type of the first one assigned: type it as
    plain `ScrapeConfig` (`let config: ScrapeConfig = ...`) so `scrape()` answers the union.
- **An options object holding a key `ScrapeConfig` does not take fails to compile** when passed as a variable or a
  spread (`const options = { url, wait_for: 5000 }; new ScrapeConfig(options)`), as it already failed at runtime
  with `ScrapeConfigError: Invalid option provided` (a literal was already refused in 0.12). Options built with
  computed keys are still checked at runtime only.

### Added

- `ScrapeAnswer<O>` and `ScrapeConfigOptions` are exported.
- `deno task test` also type-checks the typed answers with strict mode off.

## 0.12.2 (2026-11-15)

### Changed

- The docs name only the proxy pools the API accepts: `ScrapeConfig.PUBLIC_DATACENTER_POOL` (the default),
  `PUBLIC_RESIDENTIAL_POOL` and `PUBLIC_TOR_POOL`. `BASIC`, `UNBLOCKER`, `UNBLOCKER_ULTRA` and `AUTO` stay exported
  and are not accepted by the API yet: a request naming one fails with `ERR::PROXY::POOL_NOT_FOUND`. The anti-bot
  bypass is the `unblocker` option, no longer marked deprecated; `asp` stays its deprecated alias.
- `ScreenshotConfig`'s `proxy_pool` is documented as ignored by the Screenshot API, which picks its pool itself.
- `ResultData` types `extracted_data`.

### Fixed

- README, JSDoc and examples: `apiResponse.selector`, `result.result.content`, the webhook servers' `createServer(secret,
  callback)`, `result.args.code`, the Deno and Bun specifiers, the examples' usage text.

## 0.12.1 (2026-11-15)

### Fixed

- The README imported `ScrapflyUnblockerError` from the package root; the error classes are under `errors`
  (`errors.ScrapflyUnblockerError`). A test now checks every name a README, example or JSDoc snippet imports from
  the package.
- `deno task test` runs the tests that write temporary files.

### Added (since 0.12.0)

- `crawlPromptAnswer` and `crawlExtract`; Cloud Browser download helpers (`CloudBrowserDownloads`, `parseDownloads`).
- A batch entry sends its config's `method` and `body` (a POST config ran as a GET).
- The API key is masked in fetch errors.
