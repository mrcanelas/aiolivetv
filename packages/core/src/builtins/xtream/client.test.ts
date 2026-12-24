import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { states } = vi.hoisted(() => ({ states: new Map<string, unknown>() }));
vi.mock('../../utils/index.js', () => ({
  Cache: {
    getInstance: () => ({
      get: async (key: string) => states.get(key),
      set: async (key: string, value: unknown) => states.set(key, value),
      delete: async (key: string) => states.delete(key),
    }),
  },
}));
vi.mock('../../logging/logger.js', () => ({
  createLogger: () => ({ warn: vi.fn() }),
}));
import { loadXtreamChannels, loadXtreamCategories } from './client.js';
vi.mock('../../utils/http.js', () => ({
  makeRequest: (url: string) => fetch(url),
}));
import { XtreamConfigSchema } from './config.js';
import { createServer } from 'node:http';
import { once } from 'node:events';

const config = XtreamConfigSchema.parse({
  url: 'http://example.invalid',
  username: 'fixture',
  password: 'fixture',
  timeout: 5000,
});
const channel = {
  stream_id: 123456,
  name: 'Schema Test',
  category_id: '157',
  stream_icon: '',
  epg_channel_id: '',
  added: '0',
  num: 1,
  tv_archive: 0,
  tv_archive_duration: 0,
};

beforeEach(() => states.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function provider(records: unknown) {
  const fetch = vi.fn(
    async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes('action=get_profile')
            ? { user_info: { allowed_output_formats: ['ts'] } }
            : records
        )
      )
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('Xtream provider compatibility', () => {
  it('shares one rejected operation and retries denied profiles only after cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetch = vi.fn(async () => Response.json({ user_info: { auth: 0 } }));
    vi.stubGlobal('fetch', fetch);
    const failures = await Promise.allSettled([
      loadXtreamChannels(config),
      loadXtreamChannels(config),
    ]);
    expect(failures).toMatchObject([
      {
        status: 'rejected',
        reason: {
          diagnostic: {
            failureCode: 'access_denied',
            attemptOutcome: 'upstream_called',
          },
        },
      },
      {
        status: 'rejected',
        reason: {
          diagnostic: {
            failureCode: 'access_denied',
            attemptOutcome: 'shared_request',
          },
        },
      },
    ]);
    vi.setSystemTime(299999);
    await expect(loadXtreamChannels(config)).rejects.toMatchObject({
      diagnostic: { attemptOutcome: 'circuit_open' },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(300000);
    await expect(loadXtreamChannels(config)).rejects.toMatchObject({
      diagnostic: { attemptOutcome: 'upstream_called' },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('backs off malformed profiles instead of requesting the channel list', async () => {
    const fetch = vi.fn(async () => Response.json({ user_info: [] }));
    vi.stubGlobal('fetch', fetch);
    await expect(loadXtreamChannels(config)).rejects.toMatchObject({
      diagnostic: { failureCode: 'invalid_response' },
    });
    await expect(loadXtreamChannels(config)).rejects.toMatchObject({
      diagnostic: { attemptOutcome: 'circuit_open' },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('backs off repeated category requests independently of a healthy inventory', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes('get_live_categories')
        ? new Response(null, { status: 429 })
        : Response.json(
            url.includes('get_profile') ? { user_info: {} } : [channel]
          )
    );
    vi.stubGlobal('fetch', fetch);
    await expect(loadXtreamCategories(config)).rejects.toMatchObject({
      diagnostic: {
        operation: 'get_live_categories',
        attemptOutcome: 'upstream_called',
      },
    });
    await expect(loadXtreamCategories(config)).rejects.toMatchObject({
      diagnostic: { attemptOutcome: 'circuit_open' },
    });
    expect((await loadXtreamChannels(config)).channels).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('blocks repeated page loads at the HTTP boundary and recovers with one probe', async () => {
    let calls = 0;
    let healthy = false;
    const server = createServer((req, res) => {
      calls++;
      res.setHeader('Content-Type', 'application/json');
      res.statusCode = healthy ? 200 : 503;
      res.end(
        JSON.stringify(
          healthy
            ? req.url?.includes('get_profile')
              ? { user_info: {} }
              : [channel]
            : { secret: 'must-not-escape' }
        )
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const local = { ...config, url: `http://127.0.0.1:${port}` };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      // Every page triggers the same source-wide load; skip is local, not sent
      // to player_api.php. Count actual requests received by the HTTP server.
      for (const _skip of [
        ...Array.from({ length: 20 }, (_, i) => i * 26),
        500,
      ]) {
        await expect(loadXtreamChannels(local)).rejects.toMatchObject({
          diagnostic: { failureCode: 'upstream_5xx', upstreamStatus: 503 },
        });
      }
      expect(calls).toBe(1);
      healthy = true;
      clock.mockReturnValue(Date.now() + 31_000);
      const results = await Promise.all(
        Array.from({ length: 12 }, () => loadXtreamChannels(local))
      );
      expect(results.every((result) => result.channels.length === 1)).toBe(
        true
      );
      expect(calls).toBe(3); // One profile probe and one shared channel load.
    } finally {
      clock.mockRestore();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.each(['120', new Date(120_000).toUTCString()])(
    'honors Retry-After %s and isolates credentials',
    async (retry) => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const fetch = vi.fn(async (url: string) =>
        url.includes('password=other')
          ? Response.json(url.includes('get_profile') ? { user_info: {} } : [])
          : new Response(null, {
              status: 429,
              headers: { 'Retry-After': retry },
            })
      );
      vi.stubGlobal('fetch', fetch);
      await expect(loadXtreamChannels(config)).rejects.toMatchObject({
        diagnostic: {
          failureCode: 'rate_limited',
          attemptOutcome: 'upstream_called',
        },
      });
      vi.setSystemTime(60_000);
      await expect(loadXtreamChannels(config)).rejects.toMatchObject({
        diagnostic: { attemptOutcome: 'circuit_open' },
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        (await loadXtreamChannels({ ...config, password: 'other' })).channels
      ).toEqual([]);
      expect(fetch).toHaveBeenCalledTimes(3);
      vi.setSystemTime(121_000);
      await expect(loadXtreamChannels(config)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(4);
    }
  );

  it('isolates category failures and never exposes raw nested errors', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('category_id=bad'))
        throw new TypeError('https://private:password@host?token=secret', {
          cause: new Error('nested-secret'),
        });
      return Response.json(
        url.includes('get_profile') ? { user_info: {} } : [channel]
      );
    });
    vi.stubGlobal('fetch', fetch);
    await expect(loadXtreamChannels(config, ['bad'])).rejects.toMatchObject({
      message: 'Xtream: provider unavailable',
      diagnostic: { failureCode: 'network' },
    });
    expect((await loadXtreamChannels(config, ['good'])).channels).toHaveLength(
      1
    );
    try {
      await loadXtreamChannels(config, ['bad']);
    } catch (error) {
      expect(JSON.stringify(error)).not.toMatch(/password|token|nested-secret/);
    }
    expect(
      fetch.mock.calls.filter(([url]) => url.includes('category_id=bad'))
    ).toHaveLength(1);
  });
  it.each([
    ['singular', channel, ['157']],
    ['plural', { ...channel, category_ids: [157, 158] }, ['157', '158']],
    ['string array', { ...channel, category_ids: ['157'] }, ['157']],
    ['missing', { ...channel, category_id: undefined }, []],
    ['null', { ...channel, category_id: null, category_ids: null }, []],
    ['empty array', { ...channel, category_ids: [] }, []],
  ])(
    'normalizes %s categories before the real serializer',
    async (_label, record, expected) => {
      provider([record]);
      const { channels: result } = await loadXtreamChannels(config);
      expect(result[0].categoryIds).toEqual(expected);
      expect(result[0].id).toBe('123456');
    }
  );

  it('fetches 33k channels in one live-stream request', async () => {
    const fetch = provider(
      Array.from({ length: 32920 }, (_, id) => ({ ...channel, stream_id: id }))
    );
    const { channels: result } = await loadXtreamChannels(config);
    expect(result).toHaveLength(32920);
    expect(
      fetch.mock.calls.filter(([url]) =>
        url.includes('action=get_live_streams')
      )
    ).toHaveLength(1);
  });

  it('fetches selected categories once each and deduplicates overlapping channels', async () => {
    const fetch = provider([channel]);
    expect(
      (await loadXtreamChannels(config, ['157', '158'])).channels
    ).toHaveLength(1);
    expect(
      fetch.mock.calls.filter(([url]) =>
        url.includes('action=get_live_streams')
      )
    ).toHaveLength(2);
  });

  it.each([401, 403, 404, 429, 503])(
    'sanitizes HTTP %i failures',
    async (status) => {
      vi.stubGlobal('fetch', async () => new Response('private', { status }));
      await expect(loadXtreamChannels(config)).rejects.toMatchObject({
        statusCode: status === 429 ? 503 : 502,
        message: expect.stringMatching(/^Xtream: (?!.*(?:private|fixture))/),
      });
    }
  );

  it('rejects incompatible responses before serialization', async () => {
    provider({ error: 'private' });
    await expect(loadXtreamChannels(config)).rejects.toThrow(
      'invalid channel list'
    );
    states.clear();
    provider([null]);
    await expect(loadXtreamChannels(config)).rejects.toThrow(
      'invalid channel list'
    );
    states.clear();
    vi.stubGlobal('fetch', async () => new Response('<html>private</html>'));
    await expect(loadXtreamChannels(config)).rejects.toThrow('invalid JSON');
    states.clear();
    provider([]);
    expect((await loadXtreamChannels(config)).channels).toEqual([]);
  });

  it('classifies timeouts without leaking credentials', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new DOMException('fixture', 'TimeoutError');
    });
    await expect(loadXtreamChannels(config)).rejects.toMatchObject({
      statusCode: 504,
      message: 'Xtream: provider timed out',
    });
  });

  it('retains healthy categories and reports partial data', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('category_id=bad')
        ? new Response(null, { status: 500 })
        : Response.json(
            url.includes('get_profile') ? { user_info: {} } : [channel]
          )
    );
    const result = await loadXtreamChannels(config, ['bad', '157']);
    expect(result.channels).toHaveLength(1);
    expect(result.failedCategories).toBe(1);
    await expect(loadXtreamChannels(config, ['bad'])).rejects.toThrow(
      'HTTP 500'
    );
  });
});
