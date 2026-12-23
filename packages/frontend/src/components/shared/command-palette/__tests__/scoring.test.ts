import { describe, expect, it } from 'vitest';
import { buildHaystack, parseQuery, scoreItem } from '../scoring';

describe('configure palette search', () => {
  const channels = buildHaystack([
    'channelMappings',
    'Channels',
    'XMLTV',
    'live TV',
  ]);
  it('matches all terms across identifiers and aliases in any order', () => {
    expect(scoreItem(channels, parseQuery('xmltv channel'))).toBeGreaterThan(0);
    expect(scoreItem(channels, parseQuery('channel sports'))).toBe(0);
  });
  it('normalizes camel case, case and separators', () => {
    expect(scoreItem(channels, parseQuery('CHANNEL-mappings'))).toBe(100);
    expect(scoreItem(channels, parseQuery('  / '))).toBe(0);
  });
  it('ranks names above matches in descriptions', () => {
    const query = parseQuery('channels');
    expect(scoreItem(channels, query)).toBeGreaterThan(
      scoreItem(buildHaystack(['Addons'], ['Channels']), query)
    );
  });
  it('reserves fuzzy matching for a single term of at least three letters', () => {
    expect(scoreItem(channels, parseQuery('chn'))).toBeGreaterThan(0);
    expect(scoreItem(channels, parseQuery('cn'))).toBe(0);
    expect(scoreItem(channels, parseQuery('chn xmltv'))).toBe(0);
  });
});
