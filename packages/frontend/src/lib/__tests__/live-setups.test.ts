import type { UserData } from '@aiolivetv/core';
import type { ChannelsResponse } from '../api';
import {
  setupDraft,
  setupChanges,
  withScan,
  initialSources,
  sourceError,
} from '../templates/live';
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { TemplateSchema } from '../templates/types';
import { templateRequirements, templateTags } from '../templates/summary';
import { processTemplate } from '../templates/processors';
import type { StatusResponse, Template } from '@aiolivetv/core';

const setups = JSON.parse(
  readFileSync(
    new URL('../../../../../resources/templates/live-tv.json', import.meta.url),
    'utf8'
  )
) as Template[];

it('ships distinct, searchable Live TV setups without service selection', () => {
  const ids = new Set();
  for (const setup of setups) {
    expect(TemplateSchema.safeParse(setup).success).toBe(true);
    expect(templateTags(setup.metadata).length).toBeGreaterThan(1);
    expect(templateRequirements(setup).skipsServiceSelection).toBe(true);
    expect(templateRequirements(setup).addons.length).toBeGreaterThan(0);
    for (const preset of setup.config.presets) {
      expect(ids.has(preset.instanceId)).toBe(false);
      ids.add(preset.instanceId);
    }
  }
  expect(setups).toHaveLength(10);
});

it('asks for URL and account details without taking values from an unrelated preset', () => {
  const template = setups.find((t) => t.metadata.id === 'live-xtream')!;
  const status = {
    settings: {
      presets: [
        {
          ID: 'xtream',
          OPTIONS: [
            { id: 'url', type: 'url', required: true },
            { id: 'username', type: 'string', required: true },
            { id: 'password', type: 'password', required: true },
          ],
        },
      ],
    },
  } as unknown as StatusResponse;
  const result = processTemplate(template, status, {
    presets: [
      { type: 'xtream', instanceId: 'old', options: { password: 'private' } },
    ],
  });
  expect(result.inputs.map((i) => i.path)).toEqual([
    'presets.0.options.url',
    'presets.0.options.username',
    'presets.0.options.password',
  ]);
  expect(result.inputs.every((i) => i.required && !i.value)).toBe(true);
});

const defaults = {
  presets: [],
  formatter: { id: 'gdrive' },
  sortCriteria: { global: [] },
} as UserData;
const current: UserData = {
  ...defaults,
  accessKey: 'private',
  trusted: false,
  presets: [
    {
      type: 'm3u',
      instanceId: 'old',
      enabled: true,
      options: { sourceUrl: 'https://example.org/private' },
    },
  ],
  channelMappings: [{ id: 'one', name: 'Edited', hidden: true }],
  channelOrder: ['one'],
};

it('keeps existing sources, edits and channel order on repeated imports', () => {
  const t = setups[0];
  const before = structuredClone(current);
  const merged = setupDraft(current, defaults, t, false);
  expect(merged.presets).toHaveLength(4);
  expect(merged.channelMappings).toEqual(current.channelMappings);
  expect(merged.channelOrder).toEqual(['one']);
  expect(setupDraft(merged, defaults, t, false)).toEqual(merged);
  expect(current).toEqual(before);
});

it('replaces sources only when requested and excludes account data from the diff', () => {
  const template = {
    ...setups[0],
    config: { ...setups[0].config, accessKey: 'other', trusted: true },
  };
  const next = setupDraft(current, defaults, template, true);
  expect(next.presets).toHaveLength(3);
  expect(next.channelMappings).toBeUndefined();
  expect(next.trusted).toBe(false);
  expect(next.accessKey).toBe('private');
  const changes = setupChanges(current, next);
  expect(changes).toContain('Remove m3u');
  expect(changes.join(' ')).not.toContain('private');
});

it('keeps manual edits and excludes only selected groups when projecting a scan', () => {
  const scan = {
    channels: [
      {
        id: 'one',
        group: 'Kids',
        sourceGroup: 'Kids',
        enabled: true,
        canonicalAddonId: 'a',
        mappings: [],
      },
      {
        id: 'two',
        group: 'Music',
        sourceGroup: 'Music',
        enabled: true,
        canonicalAddonId: 'b',
        mappings: [],
      },
      {
        id: 'three',
        group: 'News',
        sourceGroup: 'News',
        enabled: true,
        canonicalAddonId: 'c',
        mappings: [],
      },
    ],
  } as unknown as ChannelsResponse;
  const result = withScan(current, scan, new Set(['Music']));
  expect(result.channelMappings).toEqual([
    current.channelMappings![0],
    { id: 'two', canonicalAddonId: 'b', enabled: false },
  ]);
  expect(current.channelMappings).toHaveLength(1);
});

it('enforces required source URLs and instance availability', () => {
  const template = setups.find((t) => t.metadata.id === 'live-m3u')!;
  const status = {
    settings: {
      presets: [
        {
          ID: 'm3u',
          OPTIONS: [
            { id: 'sourceUrl', type: 'url', name: 'Playlist', required: true },
          ],
        },
      ],
    },
  } as unknown as StatusResponse;
  expect(initialSources(template, null)[0].enabled).toBe(false);
  const [source] = initialSources(template, status);
  expect(sourceError(source, status)).toContain('required');
  source.options.sourceUrl = 'file:///local';
  expect(sourceError(source, status)).toContain('HTTP');
  source.options.sourceUrl = 'https://example.org/list.m3u';
  expect(sourceError(source, status)).toBeUndefined();
});
