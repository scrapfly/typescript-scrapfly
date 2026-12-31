import { urlsafe_b64encode } from './utils.ts';
import { log } from './logger.ts';
import type { HttpMethod, Rec } from './types.ts';
import { ScrapeConfigError } from './errors.ts';
import type { ScrapeResult } from './result.ts';

export enum ScreenshotFlags {
  /**
    Options to customize the screenshot behavior
    Attributes:
        LOAD_IMAGES: Enable image rendering with the request, add extra usage for the bandwidth consumed.
        DARK_MODE: Enable dark mode display.
        BLOCK_BANNERS: Block cookies banners and overlay that cover the screen.
        PRINT_MEDIA_FORMAT: Render the page in the print mode.
    */
  LOAD_IMAGES = 'load_images',
  DARK_MODE = 'dark_mode',
  BLOCK_BANNERS = 'block_banners',
  PRINT_MEDIA_FORMAT = 'print_media_format',
  HIGH_QUALITY = 'high_quality',
}

/** Output format requested for the scraped content. */
export enum Format {
  /** Structured JSON. */
  JSON = 'json',
  /** Plain text with markup stripped. */
  TEXT = 'text',
  /** Markdown rendering of the page. */
  MARKDOWN = 'markdown',
  /** Compact accessibility tree outline of the page. */
  AXTREE = 'axtree',
  /** Readability-cleaned HTML. */
  CLEAN_HTML = 'clean_html',
  /** Raw HTML as returned by the target. */
  RAW = 'raw',
}

/** Additional filters applied to the chosen {@link Format}. */
export enum FormatOption {
  /** Strip hyperlinks from the output. */
  NO_LINKS = 'no_links',
  /** Strip images from the output. */
  NO_IMAGES = 'no_images',
  /** Keep only the "content" section (drop navigation, sidebars, footers). */
  ONLY_CONTENT = 'only_content',
}

export type ScrapeConfigOptions = {
  url: string;
  retry?: boolean;
  method?: HttpMethod;
  country?: string;
  render_js?: boolean;
  cache?: boolean;
  cache_clear?: boolean;
  cost_budget?: number;
  ssl?: boolean;
  dns?: boolean;
  /**
   * The Unblocker (anti-bot bypass), the current name for what used to be
   * called `asp`. Sent to the API as the `asp` query parameter; only the
   * SDK-facing name changed.
   */
  unblocker?: boolean;
  /**
   * @deprecated Use {@link unblocker}. `asp` is a permanently supported alias
   * and keeps working forever. When both are supplied `asp` wins, so existing
   * code cannot have its meaning changed by a later `unblocker`.
   */
  asp?: boolean;
  debug?: boolean;
  raise_on_upstream_error?: boolean;
  cache_ttl?: number;
  /**
   * Proxy pool: `ScrapeConfig.PUBLIC_DATACENTER_POOL` (the default),
   * `ScrapeConfig.PUBLIC_RESIDENTIAL_POOL` or `ScrapeConfig.PUBLIC_TOR_POOL`.
   * The anti-bot bypass is a parameter of its own: {@link unblocker}.
   */
  proxy_pool?: string;
  session?: string;
  tags?: string[];
  format?: 'json' | 'text' | 'markdown' | 'axtree' | 'clean_html' | 'raw' | Format;
  format_options?: ('no_links' | 'no_images' | 'only_content' | FormatOption)[];
  extraction_template?: string; // saved template name
  extraction_ephemeral_template?: object; // ephemeraly declared json template
  extraction_prompt?: string;
  extraction_model?: string;  
  correlation_id?: string;
  cookies?: Rec<string>;
  body?: string;
  data?: Rec<any>;
  headers?: Rec<string>;
  js?: string;
  rendering_wait?: number;
  wait_for_selector?: string;
  screenshots?: Rec<any>;
  screenshot_flags?:
    ('load_images' | 'dark_mode' | 'block_banners' | 'print_media_format' | 'high_quality' | ScreenshotFlags)[];
  session_sticky_proxy?: boolean;
  webhook?: string;
  timeout?: number;
  js_scenario?: Rec<any>;
  os?: string;
  lang?: string[];
  auto_scroll?: boolean;
  /**
   * Chromium-based browser brand used for fingerprint generation.
   * One of "chrome" | "edge" | "brave" | "opera". Defaults to "chrome"
   * when omitted. Invalid values are silently dropped by the server.
   */
  browser_brand?: string;
  /**
   * Return the raw upstream response (target's status, headers, body)
   * instead of the JSON envelope. When true, ScrapflyClient.scrape()
   * returns the raw fetch Response so callers can drive it like any
   * HTTP response. Scrapfly metadata is on the X-Scrapfly-* headers.
   */
  proxified_response?: boolean;
  /**
   * Controls when the browser considers the page loaded.
   * "complete" (default) or "domcontentloaded" for faster scrapes.
   */
  rendering_stage?: 'complete' | 'domcontentloaded';
  /**
   * Spoof browser geolocation. Format: "latitude,longitude"
   * e.g. "48.856614,2.3522219" for Paris.
   */
  geolocation?: string;
};

/**
 * An option the constructor does not take: a typo fails to compile, as the constructor refuses it when it
 * runs. Options built with an index signature (computed keys) are left to that runtime check.
 */
type NoExtraOptions<O> = string extends keyof O ? unknown
  : { [K in Exclude<keyof O, keyof ScrapeConfigOptions>]: never };

/**
 * `proxified_response` as options `O` set it: `false` when absent, `boolean` when unknown (`any`, a variable, an
 * optional key, options that are a union of literals from a ternary or a conditional spread).
 */
type ProxifiedOf<O> = 0 extends (1 & O) ? boolean
  : O extends unknown ? (
    'proxified_response' extends keyof O
      ? ({} extends Pick<O, 'proxified_response' & keyof O> ? false : never)
        | KnownBoolean<Exclude<O['proxified_response' & keyof O], undefined>>
      : false
  )
  : never;

/** `any` (an `undefined` value without strict null checks widens to it) says nothing: `boolean`. */
type KnownBoolean<V> = 0 extends (1 & V) ? boolean : V;

/**
 * What `ScrapflyClient.scrape` answers for a config built from options `O`: the raw `Response` with
 * `proxified_response: true`, a `ScrapeResult` without it or with `false`, either one when the options
 * do not say which (a `boolean` variable, `any`, or a config typed as plain `ScrapeConfig`).
 */
export type ScrapeAnswer<O> = [ProxifiedOf<O>] extends [never] ? ScrapeResult
  : [ProxifiedOf<O>] extends [true] ? Response
  : [ProxifiedOf<O>] extends [false] ? ScrapeResult
  : ScrapeResult | Response;

/**
 * `O` is the options the config was built from, inferred by `new ScrapeConfig({...})`: it only types what
 * `ScrapflyClient.scrape` answers. A plain `ScrapeConfig` takes any of them and answers either one; type a
 * variable that holds both proxified and plain configs as plain `ScrapeConfig`.
 */
export class ScrapeConfig<O extends ScrapeConfigOptions = ScrapeConfigOptions> {
  // Proxy pools, sent as `proxy_pool`. Datacenter proxies are the default.
  static PUBLIC_DATACENTER_POOL = 'public_datacenter_pool';
  static PUBLIC_RESIDENTIAL_POOL = 'public_residential_pool';
  // The Tor network, the only pool that reaches .onion hidden services.
  static PUBLIC_TOR_POOL = 'public_tor_pool';

  // Pool names the API does not accept yet: a request naming one fails with
  // ERR::PROXY::POOL_NOT_FOUND.
  static BASIC = 'basic';
  static UNBLOCKER = 'unblocker';
  static UNBLOCKER_ULTRA = 'unblocker_ultra';
  static AUTO = 'auto';

  url: string;
  retry = true;
  method: HttpMethod = 'GET';
  country?: string | null = null;
  render_js = false;
  cache = false;
  cache_clear = false;
  cost_budget?: number;
  ssl = false;
  dns = false;
  /**
   * Storage for the anti-bot bypass toggle, under its deprecated name.
   * `unblocker` is an accessor over this same field — see below.
   *
   * @deprecated Use {@link ScrapeConfig.unblocker}. `asp` keeps working forever.
   */
  asp = false;
  debug = false;
  raise_on_upstream_error = true;
  cache_ttl?: number;
  /**
   * Proxy pool: `ScrapeConfig.PUBLIC_DATACENTER_POOL` (the default),
   * `ScrapeConfig.PUBLIC_RESIDENTIAL_POOL` or `ScrapeConfig.PUBLIC_TOR_POOL`.
   */
  proxy_pool?: string;
  session?: string;
  tags: Set<string> = new Set<string>();
  format?: 'json' | 'text' | 'markdown' | 'axtree' | 'clean_html' | 'raw' | Format;
  format_options?: ('no_links' | 'no_images' | 'only_content' | FormatOption)[];
  extraction_template?: string; // saved template name
  extraction_ephemeral_template?: object; // ephemeraly declared json template
  extraction_prompt?: string;
  extraction_model?: string;  
  correlation_id?: string;
  cookies?: Rec<string>;
  body?: string;
  data?: Rec<any>;
  headers?: Rec<string>;
  js?: string;
  rendering_wait?: number;
  wait_for_selector?: string;
  session_sticky_proxy = true;
  screenshots?: Rec<any>;
  screenshot_flags?:
    ('load_images' | 'dark_mode' | 'block_banners' | 'print_media_format' | 'high_quality' | ScreenshotFlags)[];
  webhook?: string;
  timeout?: number; // in milliseconds
  js_scenario?: Rec<any>;
  lang?: string[];
  os?: string;
  auto_scroll?: boolean;
  browser_brand?: string;
  proxified_response?: boolean;
  rendering_stage?: 'complete' | 'domcontentloaded';
  geolocation?: string;

  /** Type-level only, never defined: carries `O` to `ScrapflyClient.scrape`. A method, so configs of any options stay assignable to each other. */
  __options?(options: O): void;

  constructor(options: O & NoExtraOptions<O>) {
    this.validateOptions(options);
    if (options.format && !Object.values(Format).includes(options.format as Format)) {
      throw new ScrapeConfigError(`Invalid Format param value: ${options.format}`);
    }
    this.format = options.format ?? this.format;
    if (options.format_options) {
      options.format_options.forEach((flag) => {
        if (!Object.values(FormatOption).includes(flag as FormatOption)) {
          throw new ScrapeConfigError(`Invalid FormatOption param value: ${flag}`);
        }
      });
    }
    if (options.screenshot_flags) {
      options.screenshot_flags.forEach((flag) => {
        if (!Object.values(ScreenshotFlags).includes(flag as ScreenshotFlags)) {
          throw new ScrapeConfigError(`Invalid ScreenshotFlags param value: ${flag}`);
        }
      });
    }
    this.url = options.url;
    this.retry = options.retry ?? this.retry;
    this.method = options.method ?? this.method;
    this.country = options.country ?? this.country;
    this.session_sticky_proxy = options.session_sticky_proxy ?? this.session_sticky_proxy;
    this.render_js = options.render_js ?? this.render_js;
    this.cache = options.cache ?? this.cache;
    this.cache_clear = options.cache_clear ?? this.cache_clear;
    this.cost_budget = options.cost_budget ?? this.cost_budget;
    // `asp` is the deprecated alias of `unblocker` and an explicitly supplied
    // `asp` always wins; `unblocker` applies only when `asp` was not supplied.
    // `??` and not `||`, so an explicit `false` on either name turns the
    // feature off instead of falling through to the other name.
    this.asp = options.asp ?? options.unblocker ?? this.asp;
    this.headers = options.headers
      ? Object.fromEntries(Object.entries(options.headers).map(([k, v]) => [k.toLowerCase(), v]))
      : {};
    this.raise_on_upstream_error = options.raise_on_upstream_error ?? this.raise_on_upstream_error;
    this.cache_ttl = options.cache_ttl ?? this.cache_ttl;
    this.proxy_pool = options.proxy_pool ?? this.proxy_pool;
    this.session = options.session ?? this.session;
    // Warn when the caller asks for a sticky proxy without a session.
    if (options.session_sticky_proxy && !this.session) {
      log.warn('Params "session_sticky_proxy" is ignored. Works only if session is enabled');
    }
    this.tags = options.tags ? new Set(options.tags) : this.tags;
    this.format = options.format ?? this.format;
    this.format_options = options.format_options ?? this.format_options;
    this.extraction_template = options.extraction_template ?? this.extraction_template;
    this.extraction_ephemeral_template = options.extraction_ephemeral_template ?? this.extraction_ephemeral_template;
    this.extraction_prompt = options.extraction_prompt ?? this.extraction_prompt;
    this.extraction_model = options.extraction_model ?? this.extraction_model;    
    this.correlation_id = options.correlation_id ?? this.correlation_id;
    this.cookies = options.cookies
      ? Object.fromEntries(Object.entries(options.cookies).map(([k, v]) => [k.toLowerCase(), v]))
      : {};
    this.body = options.body ?? this.body;
    this.data = options.data ?? this.data;
    this.js = options.js ?? this.js;
    this.rendering_wait = options.rendering_wait ?? this.rendering_wait;
    this.wait_for_selector = options.wait_for_selector ?? this.wait_for_selector;
    this.screenshots = options.screenshots ?? this.screenshots;
    this.screenshot_flags = options.screenshot_flags ?? this.screenshot_flags;
    this.webhook = options.webhook ?? this.webhook;
    this.timeout = options.timeout ?? this.timeout;
    this.js_scenario = options.js_scenario ?? this.js_scenario;
    this.os = options.os ?? this.os;
    this.lang = options.lang ?? this.lang;
    this.auto_scroll = options.auto_scroll ?? this.auto_scroll;
    this.browser_brand = options.browser_brand ?? this.browser_brand;
    this.proxified_response = options.proxified_response ?? this.proxified_response;
    this.rendering_stage = options.rendering_stage ?? this.rendering_stage;
    this.geolocation = options.geolocation ?? this.geolocation;
    this.dns = options.dns ?? this.dns;
    this.ssl = options.ssl ?? this.ssl;
    this.debug = options.debug ?? this.debug;
    if (this.body && this.data) {
      throw new ScrapeConfigError('Cannot set both body and data');
    }
    if (['POST', 'PUT', 'PATCH'].includes(this.method)) {
      if (this.data && !this.body) {
        if (!this.headers['content-type']) {
          this.headers['content-type'] = 'application/x-www-form-urlencoded';
          this.body = new URLSearchParams(this.data).toString();
        } else {
          if (this.headers['content-type']?.includes('application/json')) {
            this.body = JSON.stringify(this.data);
          } else if (this.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
            this.body = new URLSearchParams(this.data).toString();
          } else {
            throw new ScrapeConfigError(
              `Content-Type "${
                this.headers['content-type']
              }" not supported, use body parameter to pass pre encoded body according to your content type`,
            );
          }
        }
      } else if (this.body && !this.data && !this.headers['content-type']) {
        this.headers['content-type'] = 'text/plain';
      }
    }
  }

  /**
   * The Unblocker toggle, the current name for what used to be `asp`.
   *
   * An accessor over the single `asp` field rather than a second stored
   * property: one storage slot means the two names can never disagree, so
   * `config.unblocker = true` after construction is exactly `config.asp = true`
   * and `toApiParams` has one value to read. It also keeps `unblocker` out of
   * the instance's own keys, so serializers that iterate them do not sprout a
   * duplicate of `asp`.
   */
  get unblocker(): boolean {
    return this.asp;
  }

  set unblocker(value: boolean) {
    this.asp = value;
  }

  /**
   * Option names the constructor accepts that are not own properties of the
   * instance. `unblocker` is an accessor, so it lives on the prototype and the
   * `Object.keys(this)` allow-list below never sees it.
   */
  private static readonly ALIAS_OPTION_KEYS: ReadonlySet<string> = new Set(['unblocker']);

  private validateOptions(options: Partial<ScrapeConfigOptions>) {
    const validKeys = new Set(Object.keys(this) as Array<keyof ScrapeConfig>);
    for (const key in options) {
      if (!validKeys.has(key as keyof ScrapeConfig) && !ScrapeConfig.ALIAS_OPTION_KEYS.has(key)) {
        throw new ScrapeConfigError(`Invalid option provided: ${key}`);
      }
    }
  }

  toApiParams(options: { key: string }): Record<string, any> {
    const params: Record<string, any> = {
      key: options.key,
    };
    params.url = this.url;
    if (this.country) {
      params.country = this.country;
    }
    if (this.headers !== undefined && Object.keys(this.headers).length > 0) {
      Object.entries(this.headers).forEach(([key, value]) => {
        params[`headers[${key}]`] = value;
      });
    }

    if (this.cookies !== undefined && Object.keys(this.cookies).length > 0) {
      const cookiesAsHeader = [...Object.entries(this.cookies)]
        .map(([key, value]) => `${key}=${value}`)
        .join('; ');

      if (params['headers[cookie]']) {
        // if current cookie value doesn't have a ';' at the end, add it.
        if (params['headers[cookie]'][params['headers[cookie]'].length - 1] !== ';') {
          params['headers[cookie]'] += ';';
        }
        params['headers[cookie]'] += ` ${cookiesAsHeader}`;
      } else {
        params['headers[cookie]'] = cookiesAsHeader;
      }
    }
    if (this.webhook) {
      params.webhook_name = this.webhook;
    }
    if (this.timeout) {
      params.timeout = this.timeout;
    }
    if (this.cost_budget !== undefined) {
      params.cost_budget = this.cost_budget;
    }
    if (this.proxified_response !== undefined) {
      params.proxified_response = this.proxified_response;
    }
    if (this.render_js === true) {
      params.render_js = true;
      if (this.wait_for_selector !== undefined) {
        params.wait_for_selector = this.wait_for_selector;
      }
      if (this.js !== undefined) {
        params.js = urlsafe_b64encode(this.js);
      }
      if (this.js_scenario !== undefined) {
        params.js_scenario = urlsafe_b64encode(JSON.stringify(this.js_scenario));
      }
      if (this.rendering_wait !== undefined) {
        params.rendering_wait = this.rendering_wait;
      }
      if (this.rendering_stage && this.rendering_stage !== 'complete') {
        params.rendering_stage = this.rendering_stage;
      }
      if (this.geolocation) {
        params.geolocation = this.geolocation;
      }
      if (this.screenshots !== undefined) {
        Object.keys(this.screenshots).forEach((key) => {
          params[`screenshots[${key}]`] = (this.screenshots || {})[key];
        });
        if (this.screenshot_flags) {
          params.screenshot_flags = this.screenshot_flags.join(',');
        }
      } else {
        if (this.screenshot_flags) {
          log.warn('Params "screenshot_flags" is ignored. Works only if screenshots is enabled');
        }
      }
      if (this.auto_scroll !== undefined) {
        params.auto_scroll = this.auto_scroll;
      }
    } else {
      if (this.wait_for_selector !== undefined) {
        log.warn('Params "wait_for_selector" is ignored. Works only if render_js is enabled');
      }
      if (this.screenshots !== undefined) {
        log.warn('Params "screenshots" is ignored. Works only if render_js is enabled');
      }
      if (this.js_scenario !== undefined) {
        log.warn('Params "js_scenario" is ignored. Works only if render_js is enabled');
      }
      if (this.js !== undefined) {
        log.warn('Params "js" is ignored. Works only if render_js is enabled');
      }
      if (this.rendering_wait !== undefined) {
        log.warn('Params "rendering_wait" is ignored. Works only if render_js is enabled');
      }
    }

    // The wire key stays `asp` for both names. A published package version is
    // immutable and upgraded per installation, so emitting `unblocker` against
    // an API deployment that has not learned that name yet would silently drop
    // a paid feature: the scrape succeeds, is billed, and returns a blocked
    // page. Renaming the emitted key is a separate, later release.
    if (this.asp === true) {
      params.asp = true;
    }
    if (this.retry === false) {
      params.retry = false;
    }
    if (this.cache === true) {
      params.cache = true;
      if (this.cache_clear) {
        params.cache_clear = true;
      }
      if (this.cache_ttl) {
        params.cache_ttl = this.cache_ttl;
      }
    } else {
      if (this.cache_clear) {
        log.warn('Params "cache_clear" is ignored. Works only if cache is enabled');
      }
      if (this.cache_ttl) {
        log.warn('Params "cache_ttl" is ignored. Works only if cache is enabled');
      }
    }
    if (this.dns === true) {
      params.dns = true;
    }
    if (this.ssl === true) {
      params.ssl = true;
    }
    if (this.tags.size > 0) {
      params.tags = Array.from(this.tags).join(',');
    }
    if (this.format) {
      params.format = this.format.valueOf();
      if (this.format_options) {
        params.format += ':' + this.format_options.join(',');
      }
    }
    if (this.extraction_template && this.extraction_ephemeral_template) {
      throw new ScrapeConfigError(
        'You cannot pass both parameters extraction_template and extraction_ephemeral_template. You must choose',
      );
    }

    if (this.extraction_template) {
      params.extraction_template = 'persistent:' + this.extraction_template;
    }

    if (this.extraction_ephemeral_template) {
      params.extraction_template = 'ephemeral:' + urlsafe_b64encode(JSON.stringify(this.extraction_ephemeral_template));
    }

    if (this.extraction_prompt) {
      params.extraction_prompt = this.extraction_prompt;
    }

    if (this.extraction_model) {
      params.extraction_model = this.extraction_model;
    }
    if (this.correlation_id) {
      params.correlation_id = this.correlation_id;
    }
    if (this.session) {
      params.session = this.session;
      params.session_sticky_proxy = this.session_sticky_proxy;
    }
    if (this.debug === true) {
      params.debug = true;
    }
    if (this.proxy_pool) {
      params.proxy_pool = this.proxy_pool;
    }
    if (this.lang !== undefined) {
      params.lang = this.lang.join(',');
    }
    if (this.os !== undefined) {
      params.os = this.os;
    }
    if (this.browser_brand !== undefined) {
      params.browser_brand = this.browser_brand;
    }

    return params;
  }
}
