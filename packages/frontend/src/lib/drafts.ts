import type { UserData } from '@aiolivetv/core';

/**
 * Unsaved-configuration drafts, in two tiers. `sessionStorage` dies with the
 * tab, so a refresh restores silently. `localStorage` outlives the tab and is
 * only ever offered, never applied on its own.
 */

const SESSION_KEY = 'aiolivetv-draft-session';
const LOCAL_PREFIX = 'aiolivetv-draft:';
const OPT_OUT_KEY = 'aiolivetv-draft-opt-out';

/** Pre-two-tier key, migrated once then removed. */
const LEGACY_KEY = 'aiolivetv-user-data';

// No tab-close event to hook, so age is judged on read.
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const DRAFT_VERSION = 1;

export interface Draft {
  v: number;
  savedAt: number;
  /** The configuration this draft belongs to; null for a signed-out draft. */
  uuid: string | null;
  addonName?: string;
  data: UserData;
}

export type DraftIdentity = string | null;

function localKey(uuid: DraftIdentity): string {
  return LOCAL_PREFIX + (uuid === null ? 'anon' : 'id:' + uuid);
}

// Storage can throw outright (Safari private mode, disabled site data).
function safeGet(
  store: 'localStorage' | 'sessionStorage',
  key: string
): string | null {
  try {
    return window[store].getItem(key);
  } catch {
    return null;
  }
}

function safeSet(
  store: 'localStorage' | 'sessionStorage',
  key: string,
  value: string
): boolean {
  try {
    window[store].setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemove(
  store: 'localStorage' | 'sessionStorage',
  key: string
): void {
  try {
    window[store].removeItem(key);
  } catch {
    /* ignore */
  }
}

function parse(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Draft;
    if (
      !parsed ||
      parsed.v !== DRAFT_VERSION ||
      !Number.isFinite(parsed.savedAt) ||
      Date.now() - parsed.savedAt > DRAFT_MAX_AGE_MS ||
      !(parsed.uuid === null || typeof parsed.uuid === 'string') ||
      !Array.isArray(parsed.data?.presets) ||
      !parsed.data.presets.every(
        (p) => p && typeof p.type === 'string' && p.options
      ) ||
      (parsed.addonName != null && typeof parsed.addonName !== 'string')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function build(
  data: UserData,
  uuid: DraftIdentity,
  addonName?: string
): string {
  const clean = { ...data } as UserData & Record<string, unknown>;
  for (const key of [
    'password',
    'uuid',
    'encryptedPassword',
    'trusted',
    'ip',
    'accessToken',
  ])
    delete clean[key];
  const draft: Draft = {
    v: DRAFT_VERSION,
    savedAt: Date.now(),
    uuid,
    addonName,
    data: clean,
  };
  return JSON.stringify(draft);
}

/* -------------------------------------------------------------------------- */
/* Opt-out                                                                     */
/* -------------------------------------------------------------------------- */

/** Blocks the localStorage tier only; sessionStorage still covers a refresh. */
export function isDraftOptOut(): boolean {
  return safeGet('localStorage', OPT_OUT_KEY) === '1';
}

export function setDraftOptOut(disabled = true): void {
  if (!disabled) return safeRemove('localStorage', OPT_OUT_KEY);
  safeSet('localStorage', OPT_OUT_KEY, '1');
  clearAllLocalDrafts();
}

/* -------------------------------------------------------------------------- */
/* Session tier                                                                */
/* -------------------------------------------------------------------------- */

export function readSessionDraft(): Draft | null {
  const draft = parse(safeGet('sessionStorage', SESSION_KEY));
  if (!draft) clearSessionDraft();
  return draft;
}

export function writeSessionDraft(
  data: UserData,
  uuid: DraftIdentity,
  addonName?: string
): boolean {
  return safeSet('sessionStorage', SESSION_KEY, build(data, uuid, addonName));
}

export function clearSessionDraft(): void {
  safeRemove('sessionStorage', SESSION_KEY);
}

/* -------------------------------------------------------------------------- */
/* Local tier                                                                  */
/* -------------------------------------------------------------------------- */

export function readLocalDraft(uuid: DraftIdentity): Draft | null {
  const key = localKey(uuid);
  const draft = parse(safeGet('localStorage', key));
  if (!draft || draft.uuid !== uuid || isDraftOptOut()) {
    safeRemove('localStorage', key);
    return null;
  }
  return draft;
}

export function writeLocalDraft(
  data: UserData,
  uuid: DraftIdentity,
  addonName?: string
): boolean {
  if (isDraftOptOut()) return true;
  return safeSet('localStorage', localKey(uuid), build(data, uuid, addonName));
}

export function clearLocalDraft(uuid: DraftIdentity): void {
  safeRemove('localStorage', localKey(uuid));
}

// Only the identity in hand is read, so other keys are swept on boot instead.
export function pruneExpiredLocalDrafts(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(LOCAL_PREFIX)) continue;
      const draft = parse(safeGet('localStorage', key));
      if (!draft) {
        safeRemove('localStorage', key);
      }
    }
  } catch {
    /* ignore */
  }
}

function clearAllLocalDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(LOCAL_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => safeRemove('localStorage', key));
  } catch {
    /* ignore */
  }
}

/* -------------------------------------------------------------------------- */
/* Combined                                                                    */
/* -------------------------------------------------------------------------- */

/** Drops both tiers for one configuration. */
export function clearDrafts(uuid: DraftIdentity): void {
  if (readSessionDraft()?.uuid === uuid) clearSessionDraft();
  clearLocalDraft(uuid);
}

/**
 * The draft held for one identity, freshest tier first. Drafts never cross
 * identities: a configuration's work is only ever offered back to its uuid.
 */
export function readDraftFor(uuid: DraftIdentity): Draft | null {
  const session = readSessionDraft();
  if (session && session.uuid === uuid) return session;
  return readLocalDraft(uuid);
}

/**
 * Carries a pre-two-tier blob over as a draft. `hasWork` keeps the prompt off
 * browsers whose blob is only defaults. Keep the original if storage is full.
 */
export function migrateLegacyDraft(hasWork: (data: UserData) => boolean) {
  const raw = safeGet('localStorage', LEGACY_KEY);
  if (raw === null) return;
  try {
    if (!isDraftOptOut() && !readLocalDraft(null)) {
      const data = JSON.parse(raw) as UserData;
      if (
        Array.isArray(data?.presets) &&
        hasWork(data) &&
        !writeLocalDraft(data, null, data.addonName)
      )
        return;
    }
  } catch {
    // Ignore invalid legacy configurations.
  }
  safeRemove('localStorage', LEGACY_KEY);
}
