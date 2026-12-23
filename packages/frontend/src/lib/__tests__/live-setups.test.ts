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
