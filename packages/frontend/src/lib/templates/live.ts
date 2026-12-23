import type {
  PresetObject,
  Template,
  UserData,
  StatusResponse,
  Option,
} from '@aiolivetv/core';
import equal from 'fast-deep-equal';
import { parsePlaceholder } from './processors';
import { buildVisibleChannelMappings } from '@/components/menu/channels/utils';
import type { ChannelsResponse } from '@/lib/api';

export function sourceOptions(
  status: StatusResponse | null,
  type: string
): Option[] {
  return (
    status?.settings?.presets?.find(
      (p) => p.ID === type && !p.DISABLED?.disabled
    )?.OPTIONS ?? []
  );
}

export function isGuide(preset: PresetObject) {
  const resources = preset.options?.resources;
  return (
    preset.type === 'xmltv' ||
    preset.type === 'iptv-epg' ||
    (Array.isArray(resources) &&
      resources.includes('catalog') &&
      resources.includes('meta') &&
      !resources.includes('stream'))
  );
}

// Country setups use the guide as their lineup. Restore provider catalogs
// when all guides are off, including when the instance disabled the guides.
export function liveSetupConfig(
  template: Template,
  sources: PresetObject[],
  current: UserData,
  replace: boolean
) {
  const selected = sources.filter((p) => p.enabled);
  const language = template.config.epgMetadataLanguage;
  if (!language) return { presets: selected };
  const hasGuide = selected.some(isGuide);
  const presets = selected.map((p) => {
    if (isGuide(p)) return p;
    if (!p.options.resources?.includes('stream') && p.type !== 'custom')
      return p;
    return {
      ...p,
      options: {
        ...p.options,
        resources: hasGuide ? ['stream'] : ['catalog', 'meta', 'stream'],
      },
    };
  });
  return {
    presets,
    ...(hasGuide && (replace || !current.epgMetadataLanguage)
      ? { epgMetadataLanguage: language }
      : {}),
  };
}

export function initialSources(
  template: Template,
  status: StatusResponse | null
): PresetObject[] {
  return template.config.presets.map((preset: PresetObject) =>
    initialSource(preset, status)
  );
}

export function initialSource(
  preset: PresetObject,
  status: StatusResponse | null
): PresetObject {
  const options = { ...preset.options };
  const fields = sourceOptions(status, preset.type);
  for (const field of fields) {
    if (parsePlaceholder(options[field.id]).isPlaceholder)
      delete options[field.id];
    const value = field.forced ?? options[field.id] ?? field.default;
    if (value !== undefined) options[field.id] = value;
  }
  return { ...preset, enabled: fields.length > 0 && preset.enabled, options };
}

export function sourceError(
  source: PresetObject,
  status: StatusResponse | null
) {
  for (const field of sourceOptions(status, source.type)) {
    const value = source.options[field.id];
    if (
      field.required &&
      (value == null ||
        (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length))
    )
      return field.name + ' is required.';
    if (field.type === 'url' && value) {
      try {
        if (['http:', 'https:'].includes(new URL(value).protocol)) continue;
      } catch {}
      return 'Enter a valid HTTP or HTTPS address for ' + field.name + '.';
    }
  }
}

export function setupDraft(
  current: UserData,
  defaults: UserData,
  template: Template,
  replace: boolean
): UserData {
  const incoming: Partial<UserData> = template.config;
  const base = replace ? defaults : current;
  const next = { ...base, ...incoming };
  // Account and instance identity never come from a downloaded setup.
  for (const key of [
    'uuid',
    'encryptedPassword',
    'accessKey',
    'ip',
    'trusted',
  ] as const) {
    delete next[key];
    if (current[key] !== undefined)
      Object.assign(next, { [key]: current[key] });
  }
  if (!replace) {
    const existing = new Set(current.presets.map((p) => p.instanceId));
    next.presets = [
      ...current.presets,
      ...(incoming.presets ?? []).filter((p) => !existing.has(p.instanceId)),
    ];
    if (incoming.channelMappings) {
      const mapped = new Set(current.channelMappings?.map((m) => m.id));
      next.channelMappings = [
        ...(current.channelMappings ?? []),
        ...incoming.channelMappings.filter((m) => !mapped.has(m.id)),
      ];
    }
    if (incoming.channelOrder)
      next.channelOrder = [
        ...new Set([...(current.channelOrder ?? []), ...incoming.channelOrder]),
      ];
    if (incoming.channelGroupMerges)
      next.channelGroupMerges = {
        ...incoming.channelGroupMerges,
        ...current.channelGroupMerges,
      };
    if (incoming.mergedCatalogs)
      next.mergedCatalogs = [
        ...(current.mergedCatalogs ?? []),
        ...incoming.mergedCatalogs.filter(
          (m) => !current.mergedCatalogs?.some((c) => c.id === m.id)
        ),
      ];
    if (incoming.catalogModifications)
      next.catalogModifications = [
        ...(current.catalogModifications ?? []),
        ...incoming.catalogModifications.filter(
          (m) =>
            !current.catalogModifications?.some(
              (c) => c.id === m.id && c.type === m.type
            )
        ),
      ];
  }
  const { id, version, sourceUrl } = template.metadata;
  next.appliedTemplates = [
    ...(base.appliedTemplates ?? []).filter((t) => t.id !== id),
    { id, version, ...(sourceUrl ? { url: sourceUrl } : {}) },
  ];
  return next;
}

export function withScan(
  draft: UserData,
  scan: ChannelsResponse,
  excluded: ReadonlySet<string>
): UserData {
  const existing = new Map(draft.channelMappings?.map((m) => [m.id, m]));
  const mappings = buildVisibleChannelMappings(
    scan.channels,
    draft.channelMappings,
    new Set(),
    new WeakMap()
  );
  for (const mapping of mappings)
    if (!existing.has(mapping.id)) existing.set(mapping.id, mapping);
  for (const channel of scan.channels)
    if (excluded.has(channel.group || 'Other')) {
      existing.set(channel.id, {
        ...existing.get(channel.id),
        id: channel.id,
        canonicalAddonId: channel.canonicalAddonId,
        enabled: false,
      });
    }
  return { ...draft, channelMappings: [...existing.values()] };
}

// Report labels and counts only. URLs and credentials can contain secrets.
export function setupChanges(before: UserData, after: UserData) {
  const changes: string[] = [];
  const label = (source: PresetObject) => source.options?.name || source.type;
  for (const source of before.presets) {
    const match = after.presets.find((p) => p.instanceId === source.instanceId);
    if (!match) changes.push('Remove ' + label(source));
    else if (!equal(match, source)) changes.push('Update ' + label(match));
  }
  for (const source of after.presets)
    if (!before.presets.some((p) => p.instanceId === source.instanceId))
      changes.push('Add ' + label(source));
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'presets' || key === 'appliedTemplates') continue;
    const prev = before[key as keyof UserData],
      next = after[key as keyof UserData];
    if (!equal(prev, next))
      changes.push(
        (next === undefined ? 'Remove ' : 'Change ') +
          key.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase()) +
          (Array.isArray(prev) || Array.isArray(next)
            ? ' (' +
              (Array.isArray(prev) ? prev.length : 0) +
              ' → ' +
              (Array.isArray(next) ? next.length : 0) +
              ')'
            : '')
      );
  }
  return changes;
}
