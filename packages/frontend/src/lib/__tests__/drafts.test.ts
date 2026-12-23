import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UserData } from '@aiolivetv/core';
import {
  clearDrafts,
  DRAFT_MAX_AGE_MS,
  migrateLegacyDraft,
  pruneExpiredLocalDrafts,
  readDraftFor,
  readLocalDraft,
  readSessionDraft,
  setDraftOptOut,
  writeLocalDraft,
  writeSessionDraft,
} from '../drafts';

function storage() {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (n: number) => Array.from(items.keys())[n] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => items.set(k, v),
    removeItem: (k: string) => items.delete(k),
  };
}
const data: UserData = {
  presets: [],
  sortCriteria: { global: [] },
  addonName: 'Brazil',
  formatter: { id: 'gdrive' },
};
beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps a session separate from anonymous and other account drafts', () => {
  writeLocalDraft(data, null);
  writeLocalDraft(data, 'b');
  writeSessionDraft({ ...data, addonName: 'In tab' }, 'a');
  expect(readDraftFor('a')?.data.addonName).toBe('In tab');
  expect(readDraftFor(null)?.data).toEqual(data);
  clearDrafts('b');
  expect(readDraftFor('b')).toBeNull();
  expect(readSessionDraft()?.uuid).toBe('a');
  clearDrafts('a');
  expect(readSessionDraft()).toBeNull();
  expect(readDraftFor(null)).not.toBeNull();
});
it('removes corrupt, expired and mismatched drafts without touching other preferences', () => {
  vi.useFakeTimers();
  writeLocalDraft(data, 'a');
  writeSessionDraft(data, null);
  vi.advanceTimersByTime(DRAFT_MAX_AGE_MS + 1);
  localStorage.setItem('aiolivetv-draft:id:b', '{');
  localStorage.setItem('other', 'ok');
  pruneExpiredLocalDrafts();
  expect(localStorage.length).toBe(1);
  expect(readSessionDraft()).toBeNull();
  writeLocalDraft(data, 'a');
  localStorage.setItem(
    'aiolivetv-draft:id:b',
    localStorage.getItem('aiolivetv-draft:id:a')!
  );
  expect(readDraftFor('b')).toBeNull();
});
it('disables persistent drafts for all identities and allows re-enabling', () => {
  writeLocalDraft(data, 'a');
  writeSessionDraft(data, 'a');
  setDraftOptOut();
  expect(readLocalDraft('a')).toBeNull();
  expect(readSessionDraft()?.data).toEqual(data);
  writeLocalDraft(data, null);
  expect(readDraftFor(null)).toBeNull();
  setDraftOptOut(false);
  writeLocalDraft(data, null);
  expect(readDraftFor(null)?.data).toEqual(data);
});
it('migrates meaningful legacy work once and omits account secrets', () => {
  const key = 'aiolivetv-user-data';
  localStorage.setItem(key, JSON.stringify(data));
  migrateLegacyDraft(() => false);
  expect(readDraftFor(null)).toBeNull();
  localStorage.setItem(
    key,
    JSON.stringify({
      ...data,
      password: 'secret',
      encryptedPassword: 'cipher',
      uuid: 'a',
    })
  );
  migrateLegacyDraft(() => true);
  expect(localStorage.getItem(key)).toBeNull();
  expect(readLocalDraft(null)?.data).toEqual(data);
  expect(readSessionDraft()).toBeNull();
});
it('preserves legacy work when storage is full and tolerates blocked storage', () => {
  const key = 'aiolivetv-user-data';
  localStorage.setItem(key, JSON.stringify(data));
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw Error('quota');
  });
  migrateLegacyDraft(() => true);
  expect(localStorage.getItem(key)).toBeTruthy();
  vi.stubGlobal('window', {
    get sessionStorage() {
      throw Error('denied');
    },
  });
  expect(writeSessionDraft(data, null)).toBe(false);
  expect(readSessionDraft()).toBeNull();
});
