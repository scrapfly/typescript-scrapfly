/**
 * # Scrapfly SDK for TypeScript / JavaScript
 *
 * Official client library for the [Scrapfly](https://scrapfly.io) web
 * scraping API. Provides typed wrappers around the Scrape, Screenshot,
 * Extraction, Crawler, Monitoring, and Cloud Browser APIs.
 *
 * ## Quick start
 *
 * ```ts
 * import { ScrapflyClient, ScrapeConfig } from '@scrapfly/scrapfly-sdk';
 *
 * const client = new ScrapflyClient({ key: 'your-api-key' });
 * const result = await client.scrape(new ScrapeConfig({
 *   url: 'https://web-scraping.dev/products',
 *   unblocker: true,
 * }));
 * console.log(result.result.content);
 * ```
 *
 * See the [Scrapfly docs](https://scrapfly.io/docs) for the full API
 * reference.
 *
 * @module
 */
export { ScrapflyClient } from './client.ts';
export {
  Format as ScrapeFormat,
  FormatOption as ScrapeFormatOptions,
  ScrapeConfig,
  ScreenshotFlags,
} from './scrapeconfig.ts';
export type { ScrapeAnswer, ScrapeConfigOptions } from './scrapeconfig.ts';
export {
  Format as ScreenshotFormat,
  Options as ScreenshotOptions,
  ScreenshotConfig,
  VisionDeficiency,
} from './screenshotconfig.ts';
export { ExtractionConfig } from './extractionconfig.ts';
export { BrowserConfig, ProxyPool, OperatingSystem } from './browserconfig.ts';
export type { BrowserConfigOptions, NetworkPolicy } from './browserconfig.ts';
export { BrowserDownloadError, CloudBrowserDownloads, parseDownloads } from './browserdownloads.ts';
export type { BrowserDownload, CdpSend, CdpSession, CloudBrowserDownloadsOptions, WaitForOptions } from './browserdownloads.ts';
// Enum, hence a value export: callers name VaultLinkedService.ONE_PASSWORD.
export { VaultLinkedService } from './types.ts';
export type {
  CloudBrowserRunInfo,
  CloudBrowserSession,
  CloudBrowserStopResult,
  Vault,
  VaultItem,
  VaultItemCreate,
  VaultLinkedServiceValue,
  VaultItemSource,
  VaultItemType,
  VaultOnePasswordData,
  VaultProbeResult,
  VaultProbeVault,
  VaultSecret,
  VaultServiceLink,
  VaultServiceUpdate,
  VaultSyncCounts,
  VaultSyncMode,
  VaultSyncReport,
  VaultSyncStatus,
  VaultType,
} from './types.ts';
/**
 * Namespace of the API error classes, {@link ScrapflyError} and its subclasses: `errors.ScrapflyAspError`.
 * `BrowserDownloadError` and `ScheduleAPIError` are exported at the root.
 */
export * as errors from './errors.ts';

export { ExtractionResult, ScrapeResult, ScreenshotResult } from './result.ts';

export type { AccountData, ClassifyOptions, ClassifyResult, ConfigData, ContextData, ResultData, ScreenshotMetadata } from './result.ts';

// Crawler API
export { CrawlerConfig } from './crawlerconfig.ts';
export type { CrawlerConfigOptions, CrawlerContentFormat, CrawlerWebhookEventName } from './crawlerconfig.ts';
export { Crawl } from './crawl.ts';
export {
  CrawlerArtifact,
  CrawlerContents,
  CrawlerSearchResponse,
  CrawlerStatus,
  CrawlerUrls,
  isSearchable,
  parseCrawlerPromptStream,
  parseCrawlerRefreshState,
  parseCrawlerSearchState,
  parseCrawlerWebhook,
  refreshChanged,
} from './crawlerresult.ts';
export type {
  CrawlerArtifactType,
  CrawlerExtractResponse,
  CrawlerLifecycleWebhook,
  CrawlerPromptAnswer,
  CrawlerPromptDone,
  CrawlerPromptEvent,
  CrawlerPromptSearch,
  CrawlerPromptSource,
  CrawlerRefreshEntry,
  CrawlerRefreshState,
  CrawlerRefreshStatus,
  CrawlerSearchCrawl,
  CrawlerSearchMode,
  CrawlerSearchResult,
  CrawlerSearchScores,
  CrawlerSearchSkipped,
  CrawlerSearchState,
  CrawlerSearchStats,
  CrawlerSearchStatus,
  CrawlerSearchWebhook,
  CrawlerSkipReason,
  CrawlerState,
  CrawlerStatusValue,
  CrawlerStopReason,
  LegacyCrawlerStopReason,
  CrawlerUpdatedWebhook,
  CrawlerUrlDiscoveredWebhook,
  CrawlerUrlEntry,
  CrawlerUrlFailedWebhook,
  CrawlerUrlSkippedWebhook,
  CrawlerUrlVisitedWebhook,
  CrawlerWebhookCommon,
  CrawlerWebhookPayload,
} from './crawlerresult.ts';

// Monitoring API
export type {
  CloudBrowserMonitoringOptions,
  MonitoringAggregation,
  MonitoringDataFormat,
  MonitoringMetricsOptions,
  MonitoringPeriod,
  MonitoringTargetMetricsOptions,
} from './monitoringconfig.ts';

export { ScheduleAPIError } from './schedule.ts';
export type {
  CreateScheduleRequest,
  ListSchedulesOptions,
  Schedule,
  ScheduleEnd,
  ScheduleRecurrence,
  UpdateScheduleRequest,
} from './schedule.ts';

export { log } from './logger.ts';

export { createServer, ResourceType, verifySignature } from './webhookserver.ts';
