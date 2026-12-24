import { Xtream } from '@iptv/xtream-api';
import { standardizedSerializer } from '@iptv/xtream-api/standardized';
import type { StandardXtreamChannel } from '@iptv/xtream-api/standardized';
import type { XtreamConfig } from './config.js';
import {
  APIError,
  ErrorCode,
  XtreamProviderError,
  type XtreamDiagnostic,
} from '../../utils/constants.js';
import { makeRequest } from '../../utils/http.js';
import { createHmac, randomBytes } from 'node:crypto';
import { Cache } from '../../utils/index.js';
import { createLogger } from '../../logging/logger.js';

const logger = createLogger('xtream');
// The reference crosses the builtin HTTP boundary. Keep it opaque outside this process.
const referenceKey = randomBytes(32);
const blocked = Cache.getInstance<
  string,
  {
    until: number;
    message: string;
    status: number;
    diagnostic: XtreamDiagnostic;
  }
>('xtream-operation-backoff', 10000, 'memory');
const pending = new Map<string, Promise<unknown>>();

export { compileCategoryNameRegex, parseCategoryIds } from './config.js';

export function normalizeXtreamUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function createXtreamClient(
  config: XtreamConfig
): Xtream<typeof standardizedSerializer.serializers> {
  return new Xtream({
    url: normalizeXtreamUrl(config.url),
    username: config.username,
    password: config.password,
    preferredFormat: config.preferredFormat,
    serializer: standardizedSerializer,
  });
}

const CATEGORY_FETCH_CONCURRENCY = 5;

function upstreamError(message: string, status = 502) {
  return new APIError(
    ErrorCode.INTERNAL_SERVER_ERROR,
    status,
    `Xtream: ${message}`
  );
}

// The SDK iterates get_live_streams before its serializer runs, and discards
// HTTP status codes. Validate at the transport boundary instead.
async function requestXtream(
  config: XtreamConfig,
  action: XtreamDiagnostic['operation'],
  categoryId?: string
): Promise<unknown> {
  // The complete configuration isolates private accounts and invalidates state
  // after edits. Pagination is local; category-specific operations stay separate.
  const sourceRef = createHmac('sha256', referenceKey)
    .update(JSON.stringify([config, action, categoryId ?? null]))
    .digest('hex');
  const shared = pending.get(sourceRef);
  if (shared) {
    try {
      return await shared;
    } catch (error) {
      if (error instanceof XtreamProviderError)
        throw new XtreamProviderError(
          error.message,
          {
            ...error.diagnostic,
            attemptOutcome: 'shared_request',
          },
          error.statusCode
        );
      throw error;
    }
  }
  const request = guardedRequest(config, action, sourceRef, categoryId);
  pending.set(sourceRef, request);
  try {
    return await request;
  } finally {
    pending.delete(sourceRef);
  }
}

async function guardedRequest(
  config: XtreamConfig,
  action: XtreamDiagnostic['operation'],
  sourceRef: string,
  categoryId?: string
): Promise<unknown> {
  const previous = await blocked.get(sourceRef);
  if (previous && previous.until > Date.now())
    throw new XtreamProviderError(
      previous.message,
      {
        ...previous.diagnostic,
        attemptOutcome: 'circuit_open',
      },
      previous.status
    );
  const url = new URL(`${normalizeXtreamUrl(config.url)}/player_api.php`);
  url.searchParams.set('username', config.username.trim());
  url.searchParams.set('password', config.password.trim());
  url.searchParams.set('action', action);
  if (categoryId) url.searchParams.set('category_id', categoryId);
  let upstreamStatus: number | undefined;
  let retryMs = 30_000;
  let failureCode: XtreamDiagnostic['failureCode'] = 'unknown';
  try {
    const res = await makeRequest(url.toString(), { timeout: config.timeout });
    upstreamStatus = res.status;
    if (!res.ok) {
      failureCode = [401, 403].includes(res.status)
        ? 'access_denied'
        : res.status === 404
          ? 'not_found'
          : res.status === 429
            ? 'rate_limited'
            : res.status >= 500
              ? 'upstream_5xx'
              : 'http_error';
      if (res.status === 429) {
        const retry = res.headers.get('retry-after')?.trim();
        const delay =
          retry && /^\d+$/.test(retry)
            ? Number(retry) * 1000
            : retry
              ? Date.parse(retry) - Date.now()
              : NaN;
        if (Number.isFinite(delay))
          retryMs = Math.min(86400000, Math.max(1000, delay));
      }
      await res.body?.cancel().catch(() => undefined);
      if ([401, 403].includes(res.status))
        throw upstreamError('access denied; check credentials');
      if (res.status === 404) throw upstreamError('HTTP 404; check server URL');
      if (res.status === 429)
        throw upstreamError('provider rate limited requests', 503);
      throw upstreamError(`provider returned HTTP ${res.status}`);
    }
    const body = await res.json();
    failureCode = 'invalid_response';
    if (action === 'get_profile') {
      if (
        !body ||
        typeof body !== 'object' ||
        !('user_info' in body) ||
        !body.user_info ||
        typeof body.user_info !== 'object' ||
        Array.isArray(body.user_info)
      )
        throw upstreamError('invalid profile response');
      if (String((body.user_info as { auth?: unknown }).auth) === '0') {
        failureCode = 'access_denied';
        throw upstreamError('access denied; check credentials');
      }
    } else if (action === 'get_live_categories') {
      if (!Array.isArray(body)) throw upstreamError('invalid categories');
    } else if (
      !Array.isArray(body) ||
      body.some(
        (item) =>
          !item ||
          !['number', 'string'].includes(typeof item.stream_id) ||
          typeof item.name !== 'string'
      )
    )
      throw upstreamError('invalid channel list');
    await blocked.delete(sourceRef);
    return body;
  } catch (error) {
    let safe =
      error instanceof APIError && failureCode !== 'unknown'
        ? error
        : upstreamError('provider unavailable');
    if (error instanceof SyntaxError) {
      failureCode = 'invalid_response';
      safe = upstreamError('invalid JSON response');
    } else if (
      error instanceof Error &&
      /timeout|timed out/i.test(error.name + error.message)
    ) {
      failureCode = 'timeout';
      safe = upstreamError('provider timed out', 504);
    } else if (!(error instanceof APIError)) {
      failureCode = error instanceof TypeError ? 'network' : 'unknown';
    }
    if (
      ['access_denied', 'not_found', 'invalid_response'].includes(failureCode)
    )
      retryMs = 300_000;
    const diagnostic: XtreamDiagnostic = {
      sourceRef,
      operation: action,
      failureCode,
      upstreamStatus,
      attemptOutcome: 'upstream_called',
    };
    await blocked.set(
      sourceRef,
      {
        until: Date.now() + retryMs,
        message: safe.message,
        status: safe.statusCode,
        diagnostic,
      },
      retryMs / 1000
    );
    logger.warn(diagnostic, 'Xtream operation unavailable');
    throw new XtreamProviderError(safe.message, diagnostic, safe.statusCode);
  }
}

export async function loadXtreamCategories(
  config: XtreamConfig
): Promise<Array<{ id: string; name: string }>> {
  const raw = (await requestXtream(config, 'get_live_categories')) as unknown[];
  return raw.flatMap((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !('category_id' in item) ||
      !('category_name' in item)
    )
      return [];
    const id =
      typeof item.category_id === 'number' ||
      typeof item.category_id === 'string'
        ? String(item.category_id)
        : '';
    const name =
      typeof item.category_name === 'string' ? item.category_name.trim() : '';
    return id && name ? [{ id, name }] : [];
  });
}

// Xtream's get_live_streams accepts a single category_id, so fetch per category and merge.
export async function loadXtreamChannels(
  config: XtreamConfig,
  categoryIds?: string[]
): Promise<{ channels: StandardXtreamChannel[]; failedCategories: number }> {
  if (categoryIds?.length === 0) return { channels: [], failedCategories: 0 };
  const client = createXtreamClient(config);
  const profile = (await requestXtream(config, 'get_profile')) as {
    user_info?: typeof client.userProfile;
  };
  const info = profile?.user_info;
  if (info && Array.isArray(info.allowed_output_formats))
    client.userProfile = info;

  const serialize = standardizedSerializer.serializers.channels;
  const load = async (id?: string) => {
    const raw = await requestXtream(config, 'get_live_streams', id);
    if (!Array.isArray(raw)) throw upstreamError('invalid channel list');
    try {
      return serialize(
        raw.map((channel) => ({
          ...channel,
          tv_archive: Number(channel.tv_archive),
          tv_archive_duration: Number(channel.tv_archive_duration),
          category_ids: Array.isArray(channel.category_ids)
            ? channel.category_ids
            : channel.category_id != null
              ? [channel.category_id]
              : [],
          url: client.generateStreamUrl({
            type: 'channel',
            streamId: channel.stream_id,
            extension: config.preferredFormat,
          }),
        }))
      );
    } catch {
      throw upstreamError('invalid channel data');
    }
  };
  if (!categoryIds) return { channels: await load(), failedCategories: 0 };
  const byId = new Map<string, StandardXtreamChannel>();
  let failedCategories = 0;
  let firstError: unknown;
  for (let i = 0; i < categoryIds.length; i += CATEGORY_FETCH_CONCURRENCY) {
    const batches = await Promise.allSettled(
      categoryIds.slice(i, i + CATEGORY_FETCH_CONCURRENCY).map(load)
    );
    for (const batch of batches) {
      if (batch.status === 'rejected') {
        failedCategories++;
        firstError ??= batch.reason;
        continue;
      }
      for (const channel of batch.value) {
        if (!byId.has(channel.id)) byId.set(channel.id, channel);
      }
    }
  }
  if (failedCategories && !byId.size) throw firstError;
  return { channels: [...byId.values()], failedCategories };
}

export function streamExtension(
  preferredFormat: XtreamConfig['preferredFormat']
): string {
  switch (preferredFormat) {
    case 'm3u8':
      return 'm3u8';
    case 'rtmp':
      return 'rtmp';
    default:
      return 'ts';
  }
}
