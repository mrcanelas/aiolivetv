export const MERGED_CATALOG_PREFIX = 'aiolivetv.merged.';
export const LEGACY_MERGED_CATALOG_PREFIX = 'aiostreams.merged.';

export const LIVE_TV_MERGED_CATALOG_ID = `${MERGED_CATALOG_PREFIX}live-tv`;
export const LEGACY_LIVE_TV_MERGED_CATALOG_ID = `${LEGACY_MERGED_CATALOG_PREFIX}live-tv`;

export const ERROR_META_ID_PREFIX = 'aiolivetverror';
export const LEGACY_ERROR_META_ID_PREFIX = 'aiostreamserror';
export const SPORTS_CATALOG_PREFIX = 'aiolivetv-sports-';
export const SPORTS_CATALOG_CACHE_SECONDS = 60;
export const CHANNEL_ID_PREFIX = 'aiolivetv:';
const EXTERNAL_CHANNEL_PREFIX = CHANNEL_ID_PREFIX + 'ext:';

// Builtins already own their IDs. External IDs are opaque and case sensitive.
// Include the configured instance so identical IDs from different sources do not collide.
export function publicChannelId(instanceId: string, id: string): string {
  if (id.startsWith(CHANNEL_ID_PREFIX)) return id;
  return (
    EXTERNAL_CHANNEL_PREFIX +
    Buffer.from(JSON.stringify([instanceId, id]))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  );
}

export function externalChannelSource(id: string) {
  if (!id.startsWith(EXTERNAL_CHANNEL_PREFIX)) return undefined;
  try {
    const pair: unknown = JSON.parse(
      Buffer.from(id.slice(EXTERNAL_CHANNEL_PREFIX.length), 'base64').toString()
    );
    if (
      Array.isArray(pair) &&
      pair.length === 2 &&
      typeof pair[0] === 'string' &&
      pair[0] &&
      typeof pair[1] === 'string' &&
      pair[1] &&
      publicChannelId(pair[0], pair[1]) === id
    )
      return { instanceId: pair[0] as string, id: pair[1] as string };
  } catch {
    // A malformed public ID is never forwarded as a provider ID.
  }
  throw new Error('Invalid external channel ID');
}

export function providerChannelId(instanceId: string | undefined, id: string) {
  const source = externalChannelSource(id);
  if (!source) return id;
  if (source.instanceId !== instanceId)
    throw new Error('Channel belongs to another addon');
  return source.id;
}

export const SPORTS_EVENT_PREFIX = 'aiolivetv:sports:';

export function isSportsCatalogId(id: string): boolean {
  return (id.includes('.') ? id.slice(id.indexOf('.') + 1) : id).startsWith(
    SPORTS_CATALOG_PREFIX
  );
}

export function isMergedCatalogId(id: string): boolean {
  return (
    id.startsWith(MERGED_CATALOG_PREFIX) ||
    id.startsWith(LEGACY_MERGED_CATALOG_PREFIX)
  );
}

export function isLiveTvMergedCatalogId(id: string): boolean {
  return (
    id === LIVE_TV_MERGED_CATALOG_ID || id === LEGACY_LIVE_TV_MERGED_CATALOG_ID
  );
}

export function toCanonicalMergedCatalogId(id: string): string {
  if (id === LEGACY_LIVE_TV_MERGED_CATALOG_ID) {
    return LIVE_TV_MERGED_CATALOG_ID;
  }
  if (id.startsWith(LEGACY_MERGED_CATALOG_PREFIX)) {
    return `${MERGED_CATALOG_PREFIX}${id.slice(LEGACY_MERGED_CATALOG_PREFIX.length)}`;
  }
  return id;
}

export function isErrorMetaId(id: string): boolean {
  return (
    id.startsWith(`${ERROR_META_ID_PREFIX}.`) ||
    id.startsWith(`${LEGACY_ERROR_META_ID_PREFIX}.`)
  );
}

export function errorMetaPayload(id: string): string {
  return id.split('.').slice(1).join('.');
}

export function createErrorMetaId(payload: string): string {
  return `${ERROR_META_ID_PREFIX}.${payload}`;
}

/** Rewrite persisted catalog IDs from the AIOStreams prefix to AIOLiveTV. */
export function migrateLegacyIdentityIds<T>(config: T): T {
  const data = config as {
    catalogModifications?: Array<{ id?: string }>;
    mergedCatalogs?: Array<{ id?: string }>;
  };
  if (data.catalogModifications) {
    for (const modification of data.catalogModifications) {
      if (modification.id && isMergedCatalogId(modification.id)) {
        modification.id = toCanonicalMergedCatalogId(modification.id);
      }
    }
  }
  if (data.mergedCatalogs) {
    for (const catalog of data.mergedCatalogs) {
      if (catalog.id && isMergedCatalogId(catalog.id)) {
        catalog.id = toCanonicalMergedCatalogId(catalog.id);
      }
    }
  }
  return config;
}
