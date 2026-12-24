import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Addon, Manifest } from '../db/schemas.js';

const stores = new Map<string, Map<string, unknown>>();
vi.mock('../config/index.js', () => ({ config: {} }));
vi.mock('../presets/index.js', () => ({
  Preset: class {},
  PresetManager: {
    fromId: () => ({
      getCacheKey: () => undefined,
      getParser: () =>
        class {
          parse(stream: unknown) {
            return stream;
          }
        },
    }),
  },
}));
vi.mock('../analytics/index.js', () => ({
  track: vi.fn(),
  classifyAddonError: vi.fn(() => ({})),
  hmac: vi.fn(),
}));
vi.mock('../utils/index.js', () => ({
  Cache: {
    getInstance: (name: string) => ({
      get: async (key: string) => stores.get(name)?.get(key),
      set: async (key: string, value: unknown) => {
        if (!stores.has(name)) stores.set(name, new Map());
        stores.get(name)!.set(key, value);
      },
    }),
  },
  appConfig: {
    resources: {
      timeouts: { manifest: 3000, catalog: 30000, meta: 3000 },
      background: { enabled: true, timeout: 15000 },
      cache: {
        manifest: { ttl: { '*': 21600 } },
        stream: { ttl: { '*': -1 } },
        meta: { ttl: { '*': -1 } },
        catalog: { ttl: { '*': -1 } },
      },
    },
  },
  getTimeTakenSincePoint: () => 0,
  makeRequest: vi.fn(),
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), warn: vi.fn() }),
  makeUrlLogSafe: (url: string) => url,
  isEphemeralRuntime: () => false,
  PossibleRecursiveRequestError: class extends Error {},
}));

const { Wrapper } = await import('./wrapper.js');
const { makeRequest, appConfig } = await import('../utils/index.js');
const manifest: Manifest = {
  id: 'org.aiolivetv.orange-tv',
  name: 'Orange TV',
  version: '1.0.0',
  types: ['tv'],
  resources: ['catalog', 'meta'],
  catalogs: [
    { id: 'channels', name: 'Channels', type: 'tv', extra: [{ name: 'date' }] },
  ],
  behaviorHints: { epgProvider: true },
};
function addon(type = 'orange-tv'): Addon {
  return {
    name: type,
    enabled: true,
    manifestUrl: `http://localhost/${type}/manifest.json`,
    timeout: 7000,
    preset: { id: '', type, options: {} },
  } as Addon;
}
function response(data: Manifest) {
  return new Response(JSON.stringify(data)) as unknown as Awaited<
    ReturnType<typeof makeRequest>
  >;
}

beforeEach(() => {
  stores.clear();
  vi.mocked(makeRequest).mockReset();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('preserves safe builtin source diagnostics in catalog errors', async () => {
  const source = {
    ...addon(),
    manifestUrl: 'http://localhost/builtins/live-tv/xmltv/config/manifest.json',
  };
  vi.mocked(makeRequest).mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        success: false,
        error: { message: 'Source exceeds maximum size. Use a smaller guide.' },
      }),
      { status: 413, headers: { 'Content-Type': 'application/json' } }
    ) as never
  );
  await expect(
    new Wrapper(source).getCatalogResponse('tv', 'channels')
  ).rejects.toThrow('Source exceeds maximum size');
});

it('propagates sanitized Xtream diagnostics from the builtin route', async () => {
  const source = {
    ...addon('xtream'),
    manifestUrl:
      'http://localhost/builtins/live-tv/xtream/config/manifest.json',
  };
  const diagnostic = {
    sourceRef: 'a'.repeat(64),
    operation: 'get_live_streams',
    failureCode: 'upstream_5xx',
    upstreamStatus: 503,
    attemptOutcome: 'circuit_open',
  };
  vi.mocked(makeRequest).mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        success: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Internal Server Error',
        },
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json',
          'X-AIOLiveTV-Upstream': JSON.stringify(diagnostic),
        },
      }
    ) as never
  );
  await expect(
    new Wrapper(source).getCatalogResponse('tv', 'channels')
  ).rejects.toMatchObject({ diagnostic });
});

it.each([
  'invalid json',
  JSON.stringify({
    sourceRef: 'private',
    operation: 'get_profile',
    failureCode: 'network',
    attemptOutcome: 'upstream_called',
  }),
])(
  'ignores an invalid diagnostic and preserves the builtin error',
  async (header) => {
    const source = {
      ...addon('xtream'),
      manifestUrl:
        'http://localhost/builtins/live-tv/xtream/config/manifest.json',
    };
    vi.mocked(makeRequest).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: 'Service unavailable' } }),
        { status: 502, headers: { 'X-AIOLiveTV-Upstream': header } }
      ) as never
    );
    await expect(
      new Wrapper(source).getCatalogResponse('tv', 'channels')
    ).rejects.toThrow('502 - Service unavailable');
  }
);
describe('EPG manifest requests', () => {
  it('refreshes a cached catalog and surfaces failures instead of returning stale channels', async () => {
    const ttl = appConfig.resources.cache.catalog.ttl['*'];
    appConfig.resources.cache.catalog.ttl['*'] = 300;
    const source = addon();
    const url = 'http://localhost/orange-tv/catalog/tv/channels.json';
    stores.set(
      'catalog',
      new Map([[url, { metas: [{ id: 'old', type: 'tv', name: 'Old' }] }]])
    );
    try {
      vi.mocked(makeRequest).mockResolvedValueOnce(
        new Response(
          JSON.stringify({ metas: [{ id: 'new', type: 'tv', name: 'New' }] })
        ) as never
      );
      const wrapper = new Wrapper(source);
      expect(
        (await wrapper.getCatalogResponse('tv', 'channels')).metas?.[0].id
      ).toBe('old');
      expect(
        (
          await wrapper.getCatalogResponse('tv', 'channels', undefined, {
            bypassCache: true,
          })
        ).metas?.[0].id
      ).toBe('new');
      vi.mocked(makeRequest).mockRejectedValueOnce(new Error('offline'));
      await expect(
        wrapper.getCatalogResponse('tv', 'channels', undefined, {
          bypassCache: true,
        })
      ).rejects.toThrow('offline');
    } finally {
      appConfig.resources.cache.catalog.ttl['*'] = ttl;
    }
  });
  it('normalizes RTVE TV catalogs without importing radio or on-demand catalogs, including cached responses', async () => {
    const upstream = {
      ...manifest,
      types: ['tv', 'movie', 'series'],
      idPrefixes: ['tve:', 'rne:', 'rtvep:'],
      catalogs: [
        {
          id: 'tv',
          type: 'TV',
          name: 'Live channels',
          extra: [{ name: 'date' }],
        },
        { id: 'radio', type: 'Radio', name: 'Live radio' },
        { id: 'search', type: 'search results', name: 'RTVE Play' },
      ],
    };
    vi.mocked(makeRequest).mockResolvedValue(response(upstream));
    const wrapper = new Wrapper(addon('rtve'));
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await wrapper.getManifest();
      expect(result.types).toEqual(['tv']);
      expect(result.idPrefixes).toEqual(['tve:']);
      expect(result.catalogs).toEqual([
        { ...upstream.catalogs[0], type: 'tv' },
      ]);
      expect(result.behaviorHints?.epgProvider).toBe(true);
    }
    expect(makeRequest).toHaveBeenCalledOnce();
    expect(upstream.catalogs[0].type).toBe('TV');
  });
  it.each([
    'orange-tv',
    'movistar-plus',
    'tdtchannels',
    'xtream',
    'xmltv',
    'iptv-epg',
  ])(
    'waits beyond the global 3s timeout for a verified guide: %s',
    async (type) => {
      vi.mocked(makeRequest).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 3500));
        return response(manifest);
      });
      const result = new Wrapper(addon(type)).getManifest();
      await vi.advanceTimersByTimeAsync(3500);
      expect((await result).behaviorHints?.epgProvider).toBe(true);
    }
  );

  it('revalidates an old cached manifest without EPG and caches the successful result', async () => {
    const source = addon();
    const negative = { ...manifest, behaviorHints: undefined };
    stores.set('manifest', new Map([[source.manifestUrl, negative]]));
    vi.mocked(makeRequest).mockResolvedValue(response(manifest));
    const wrapper = new Wrapper(source);
    expect((await wrapper.getManifest()).behaviorHints?.epgProvider).toBe(true);
    expect((await wrapper.getManifest()).behaviorHints?.epgProvider).toBe(true);
    expect(makeRequest).toHaveBeenCalledOnce();
  });

  it.each(['orange-tv', 'xtream', 'xmltv', 'iptv-epg'])(
    'retries a temporary no-EPG response without claiming EPG prematurely: %s',
    async (type) => {
      vi.mocked(makeRequest)
        .mockResolvedValueOnce(
          response({ ...manifest, behaviorHints: undefined })
        )
        .mockResolvedValueOnce(response(manifest));
      const wrapper = new Wrapper(addon(type));
      expect(
        (await wrapper.getManifest()).behaviorHints?.epgProvider
      ).toBeUndefined();
      expect((await wrapper.getManifest()).behaviorHints?.epgProvider).toBe(
        true
      );
      expect(makeRequest).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps the normal timeout for external addons', async () => {
    vi.mocked(makeRequest).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3500));
      return response(manifest);
    });
    const result = expect(
      new Wrapper(addon('custom')).getManifest()
    ).rejects.toThrow('timed out after 3000ms');
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    await vi.advanceTimersByTimeAsync(500);
  });
});

describe('public Live TV channel IDs', () => {
  const source = { ...addon('ntc-tv'), instanceId: 'ntc1' };
  const raw = 'ntctv-cartoon-network-hd';
  const channel = { id: raw, name: 'Cartoon Network HD', type: 'tv' };
  function respond(data: unknown) {
    vi.mocked(makeRequest).mockResolvedValueOnce(
      new Response(JSON.stringify(data)) as never
    );
  }

  it('round trips the original ID for metadata and playback without EPG', async () => {
    const wrapper = new Wrapper(source);
    respond({ metas: [channel] });
    const [item] = await wrapper.getCatalog('tv', 'live');
    expect(item.id).toMatch(/^aiolivetv:ext:/);
    expect(item.behaviorHints?.defaultVideoId).toBe(item.id);
    respond({ meta: channel });
    await wrapper.getMeta('tv', item.id);
    respond({ streams: [{ url: 'https://example.org/live.m3u8' }] });
    expect(await wrapper.getStreams('tv', item.id)).toHaveLength(1);
    for (const [index, resource] of ['meta', 'stream'].entries()) {
      expect(String(vi.mocked(makeRequest).mock.calls[index + 1][0])).toContain(
        '/' + resource + '/tv/' + raw + '.json'
      );
    }
  });

  it('uses the same channel for a guide page, preserves case and isolates instances', async () => {
    const wrapper = new Wrapper(source);
    const item = { ...channel, type: 'channel', id: 'TV:São/ABC' };
    const startTime = '2026-12-23T12:00:00Z';
    respond({ metas: [item] });
    const [preview] = await wrapper.getCatalog('channel', 'live');
    respond({
      metasDetailed: [{ ...item, videos: [{ id: 'p1', startTime }] }],
    });
    const page = await wrapper.getCatalogResponse(
      'channel',
      'live',
      'date=2026-12-23'
    );
    expect(page.metasDetailed?.[0]).toMatchObject({
      id: preview.id,
      type: 'tv',
      videos: [{ id: preview.id + ':epg:' + startTime }],
    });
    const other = new Wrapper({ ...source, instanceId: 'ntc2' });
    respond({ metas: [item] });
    expect((await other.getCatalog('channel', 'live'))[0].id).not.toBe(
      preview.id
    );
    await expect(other.getMeta('channel', preview.id)).rejects.toThrow(
      'another addon'
    );
    respond({ meta: item });
    await wrapper.getMeta('channel', preview.id);
    expect(String(vi.mocked(makeRequest).mock.calls.at(-1)?.[0])).toContain(
      encodeURIComponent(item.id)
    );
  });

  it('leaves native channel IDs unchanged', async () => {
    const item = { ...channel, id: 'aiolivetv:YWJj' };
    respond({ metas: [item] });
    expect(await new Wrapper(source).getCatalog('tv', 'live')).toEqual([item]);
  });
});
