import React from 'react';
import type { UserData } from '@aiolivetv/core';
import {
  applyMigrations,
  normalizeUserData,
} from '../../../core/src/utils/userConfig';
export {
  applyMigrations,
  removeInvalidPresetReferences,
} from '../../../core/src/utils/userConfig';
import {
  clearDrafts,
  isDraftOptOut,
  migrateLegacyDraft,
  pruneExpiredLocalDrafts,
  readDraftFor,
  readSessionDraft,
  setDraftOptOut,
  writeLocalDraft,
  writeSessionDraft,
  type Draft,
} from '@/lib/drafts';
import equal from 'fast-deep-equal';
import { RESOLUTIONS } from '../../../core/src/utils/constants';
import type { StatusResponse } from './status';

export function appendDiscoveredXmltvPresets(
  presets: UserData['presets'],
  urls: string[],
  timeout: number
): UserData['presets'] {
  const next = [...presets];
  const known = new Set(
    presets
      .filter((preset) => preset.type === 'xmltv')
      .map((preset) => {
        try {
          return new URL(preset.options.sourceUrl).href;
        } catch {
          return '';
        }
      })
  );
  for (const value of urls) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || known.has(url.href))
        continue;
      known.add(url.href);
      next.push({
        type: 'xmltv',
        instanceId: crypto.randomUUID(),
        enabled: true,
        options: {
          name: `XMLTV (${url.hostname})`,
          sourceUrl: url.href,
          resources: ['catalog', 'meta'],
          timeout,
          timeShiftMinutes: 0,
        },
      });
    } catch {
      // Ignore invalid suggestions; the M3U itself remains usable.
    }
  }
  return next;
}

export const DefaultUserData: UserData = {
  presets: [],
  formatter: { id: 'gdrive' },
  preferredResolutions: [...RESOLUTIONS],
  sortCriteria: {
    global: [
      { key: 'addon', direction: 'desc' },
      { key: 'resolution', direction: 'desc' },
    ],
  },
};

function applyStatusSettings(prev: UserData, status: StatusResponse): UserData {
  const forced = status.settings.forced;
  const defaults = status.settings.defaults;
  const services = status.settings.services;

  const newData = { ...prev };
  const configuredProxy = prev.proxy;
  newData.proxy = {
    ...configuredProxy,
    enabled:
      forced.proxy.enabled ??
      configuredProxy?.enabled ??
      defaults.proxy?.enabled ??
      undefined,
    id: (forced.proxy.id ??
      configuredProxy?.id ??
      defaults.proxy?.id ??
      'builtin') as 'builtin' | 'mediaflow' | 'stremthru' | undefined,
    url:
      forced.proxy.url ??
      configuredProxy?.url ??
      defaults.proxy?.url ??
      undefined,
    publicUrl:
      forced.proxy.publicUrl ??
      configuredProxy?.publicUrl ??
      defaults.proxy?.publicUrl ??
      undefined,
    publicIp:
      forced.proxy.publicIp ??
      configuredProxy?.publicIp ??
      defaults.proxy?.publicIp ??
      undefined,
    credentials:
      forced.proxy.credentials ??
      configuredProxy?.credentials ??
      defaults.proxy?.credentials ??
      undefined,
    proxiedServices:
      forced.proxy.proxiedServices ??
      configuredProxy?.proxiedServices ??
      defaults.proxy?.proxiedServices ??
      [],
  };

  newData.services = (newData.services ?? []).map((service) => {
    const serviceMeta = services[service.id];
    if (!serviceMeta) return service;
    const credentials = { ...service.credentials };
    serviceMeta.credentials.forEach((credential) => {
      if (credential.forced) {
        credentials[credential.id] = credential.forced;
      } else if (credential.default) {
        credentials[credential.id] =
          credentials[credential.id] ?? credential.default;
      }
    });
    const enabled =
      service.enabled ??
      serviceMeta.credentials.every(
        (credential) =>
          credential.forced ||
          credential.default ||
          credentials[credential.id] !== undefined
      );
    return { ...service, credentials, enabled };
  });

  return normalizeUserData(newData);
}

// Compare the same JSON representation that the API and storage retain.
function sameConfig(left: UserData, right: UserData) {
  return (
    left === right ||
    equal(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)))
  );
}

function resolveDraft(
  draft: Draft | null,
  baseline: UserData,
  status: StatusResponse
) {
  if (!draft) return null;
  try {
    const data = applyStatusSettings(applyMigrations(draft.data), status);
    if (!sameConfig(data, baseline)) return { ...draft, data };
  } catch {
    // An obsolete or invalid draft must never prevent opening the editor.
  }
  clearDrafts(draft.uuid);
  return null;
}

interface UserDataContextType {
  userData: UserData;
  setUserData: (data: ((prev: UserData) => UserData | null) | null) => void;
  uuid: string | null;
  openConfig: (id: string, data: UserData) => void;
  signOut: (deleted?: boolean) => void;
  markSaved: (data: UserData, id?: string) => void;
  unsaved: boolean;
  pendingDraft: Draft | null;
  restoreDraft: () => void;
  discardDraft: () => void;
  keepDrafts: boolean;
  setKeepDrafts: (enabled: boolean) => void;
  storageFailed: boolean;
  password: string | null;
  setPassword: (password: string | null) => void;
  encryptedPassword: string | null;
  setEncryptedPassword: (encryptedPassword: string | null) => void;
}

const UserDataContext = React.createContext<UserDataContextType | undefined>(
  undefined
);

export function UserDataProvider({
  children,
  status,
}: {
  children: React.ReactNode;
  status: StatusResponse;
}) {
  const [boot] = React.useState(() => {
    const defaults = applyStatusSettings(DefaultUserData, status);
    pruneExpiredLocalDrafts();
    migrateLegacyDraft(
      (data) =>
        !sameConfig(
          applyStatusSettings(applyMigrations(data), status),
          defaults
        )
    );
    const session = readSessionDraft();
    const silent = session?.uuid === null;
    const draft = resolveDraft(
      silent ? session : readDraftFor(null),
      defaults,
      status
    );
    return {
      defaults,
      initial: silent && draft ? draft.data : defaults,
      pending: silent ? null : draft,
    };
  });
  const [userData, setUserData] = React.useState<UserData>(boot.initial);
  const [baseline, setBaseline] = React.useState(boot.defaults);
  const [pendingDraft, setPendingDraft] = React.useState(boot.pending);
  const [keepDrafts, setKeep] = React.useState(() => !isDraftOptOut());
  const [storageFailed, setStorageFailed] = React.useState(false);
  const [uuid, setUuid] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState<string | null>(null);
  const [encryptedPassword, setEncryptedPassword] = React.useState<
    string | null
  >(null);

  const unsaved = React.useMemo(
    () => !equal(userData, baseline),
    [userData, baseline]
  );
  // Ignore late save responses after switching configurations.
  const activeIdentity = React.useRef(uuid);
  const edited = React.useRef(false);
  React.useEffect(() => {
    if (!unsaved) {
      // Opening a clean editor must not erase a pending offer or another tab's work.
      if (edited.current && !pendingDraft) clearDrafts(uuid);
      edited.current = false;
      setStorageFailed(false);
      return;
    }
    edited.current = true;
    const sessionOk = writeSessionDraft(userData, uuid, userData.addonName);
    const localOk =
      !!pendingDraft ||
      !keepDrafts ||
      writeLocalDraft(userData, uuid, userData.addonName);
    setStorageFailed(!sessionOk || !localOk);
  }, [userData, baseline, uuid, unsaved, pendingDraft, keepDrafts]);

  function openConfig(id: string, data: UserData) {
    const saved = applyStatusSettings(applyMigrations(data), status);
    edited.current = false;
    activeIdentity.current = id;
    setUuid(id);
    setUserData(saved);
    setBaseline(saved);
    setPendingDraft(resolveDraft(readDraftFor(id), saved, status));
  }

  function signOut(deleted = false) {
    if (deleted) clearDrafts(uuid);
    edited.current = false;
    activeIdentity.current = null;
    setUuid(null);
    setPassword(null);
    setEncryptedPassword(null);
    setBaseline(boot.defaults);
    setUserData(boot.defaults);
    setPendingDraft(resolveDraft(readDraftFor(null), boot.defaults, status));
  }

  function markSaved(data: UserData, id?: string) {
    if (activeIdentity.current !== uuid) return;
    clearDrafts(uuid);
    if (id) {
      activeIdentity.current = id;
      setUuid(id);
    }
    setBaseline(data);
    setPendingDraft(null);
  }

  function discardDraft() {
    if (pendingDraft) clearDrafts(pendingDraft.uuid);
    setPendingDraft(null);
  }

  function setKeepDrafts(enabled: boolean) {
    setDraftOptOut(!enabled);
    setKeep(!isDraftOptOut());
    if (!enabled) discardDraft();
  }

  const safeSetUserData = (
    data: ((prev: UserData) => UserData | null) | null
  ) => {
    if (data === null) {
      discardDraft();
      setUserData(boot.defaults);
    } else {
      setUserData((prev) => {
        const result = data(prev);
        return result === null ? boot.defaults : normalizeUserData(result);
      });
    }
  };

  return (
    <UserDataContext.Provider
      value={{
        userData,
        setUserData: safeSetUserData,
        uuid,
        openConfig,
        signOut,
        markSaved,
        unsaved,
        storageFailed,
        pendingDraft,
        discardDraft,
        keepDrafts,
        setKeepDrafts,
        restoreDraft: () => {
          if (pendingDraft) setUserData(pendingDraft.data);
          setPendingDraft(null);
        },
        password,
        setPassword,
        encryptedPassword,
        setEncryptedPassword,
      }}
    >
      {children}
    </UserDataContext.Provider>
  );
}

export function useUserData() {
  const context = React.useContext(UserDataContext);
  if (context === undefined) {
    throw new Error('useUserData must be used within a UserDataProvider');
  }
  return context;
}

export function useParentInheritance() {
  const { userData } = useUserData();
  const parentConfig = userData?.parentConfig;
  const strategies = parentConfig?.mergeStrategies;

  function isInherited(
    section:
      | 'presets'
      | 'services'
      | 'filters'
      | 'sorting'
      | 'formatter'
      | 'proxy'
      | 'metadata'
      | 'misc'
  ): boolean {
    if (!parentConfig) return false;
    const strategy = strategies?.[section] ?? 'inherit';
    return strategy === 'inherit';
  }

  return {
    hasParent: !!parentConfig,
    parentUuid: parentConfig?.uuid,
    isInherited,
  };
}
