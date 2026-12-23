import React, { useDeferredValue, useMemo, useState } from 'react';
import {
  buildHaystack,
  parseQuery,
  scoreItem,
} from './command-palette/scoring';
import {
  CommandPaletteShell,
  type CommandPaletteResult,
} from './command-palette/shell';
import {
  CommandGroup,
  CommandItem,
  CommandShortcut,
} from '@/components/ui/command/command';
import { useCommandPalette } from '@/context/command-palette';
import { useQuickActions } from '@/context/quick-actions';
import { useMode } from '@/context/mode';
import { FIELD_META, type MenuId } from '../../../../core/src/utils/fieldMeta';
import { isLiveTvUserDataField } from '../../../../core/src/utils/userConfig';
import { isConfigureMenuVisible } from '@/constants/configure-menus';
import {
  BiInfoCircle,
  BiExtension,
  BiPen,
  BiCog,
  BiSave,
  BiTv,
  BiSortAlt2,
  BiServer,
} from 'react-icons/bi';

const MENU_ITEMS: Array<{
  id: MenuId;
  label: string;
  icon: React.ReactNode;
  proOnly?: boolean;
}> = [
  { id: 'about', label: 'About', icon: <BiInfoCircle /> },
  { id: 'services', label: 'Services', icon: <BiServer /> },
  { id: 'addons', label: 'Addons', icon: <BiExtension /> },
  { id: 'channels', label: 'Channels', icon: <BiTv /> },
  { id: 'sorting', label: 'Sorting', icon: <BiSortAlt2 /> },
  { id: 'formatter', label: 'Formatter', icon: <BiPen /> },
  { id: 'miscellaneous', label: 'Miscellaneous', icon: <BiCog /> },
  { id: 'save-install', label: 'Save & Install', icon: <BiSave /> },
];

const MENU_LABELS: Record<MenuId, string> = {
  about: 'About',
  services: 'Services',
  addons: 'Addons',
  channels: 'Channels',
  filters: 'Filters',
  sorting: 'Sorting',
  stats: 'Stats',
  formatter: 'Formatter',
  proxy: 'Proxy',
  miscellaneous: 'Miscellaneous',
  'save-install': 'Save & Install',
};

function humanize(value: string): string {
  return value.replace(/-/g, ' ');
}

const FIELD_ITEMS = Object.entries(FIELD_META)
  .filter(
    ([key, meta]) =>
      key !== 'presets' &&
      isLiveTvUserDataField(key) &&
      isConfigureMenuVisible(meta.menu)
  )
  .map(([key, meta]) => ({
    key,
    label: meta.label,
    menu: meta.menu,
    subTab: meta.subTab,
    sectionId: meta.sectionId ?? key,
    trail: meta.subTab
      ? MENU_LABELS[meta.menu] +
        ' → ' +
        (meta.subTab === 'addons' ? 'Installed' : humanize(meta.subTab))
      : MENU_LABELS[meta.menu],
    haystack: buildHaystack([
      meta.label,
      key,
      meta.menu,
      meta.subTab,
      ...(meta.keywords ?? []),
    ]),
  }));

const ADDON_TABS = [
  {
    id: 'addons',
    label: 'Installed',
    haystack: buildHaystack(['Installed', 'My addons', 'sources', 'presets']),
  },
  {
    id: 'marketplace',
    label: 'Marketplace',
    haystack: buildHaystack([
      'Marketplace',
      'Browse addons',
      'install sources',
    ]),
  },
];

export function CommandPalette() {
  const { isOpen, close, navigate } = useCommandPalette();
  const { actions: quickActions } = useQuickActions();
  const { mode } = useMode();
  const [query, setQuery] = useState('');
  const visibleMenus = useMemo(
    () =>
      MENU_ITEMS.filter(
        (m) => isConfigureMenuVisible(m.id) && (mode === 'pro' || !m.proOnly)
      ),
    [mode]
  );

  // Keeps typing responsive while the (much larger) result list renders at a
  // lower priority.
  const deferredQuery = useDeferredValue(query);
  const isIdle = deferredQuery.trim().length === 0;

  const quickActionItems = useMemo(
    () =>
      quickActions.map((action) => ({
        action,
        haystack: buildHaystack(
          [action.label, ...(action.keywords ?? [])],
          [action.description]
        ),
      })),
    [quickActions]
  );

  const searchResults = useMemo((): CommandPaletteResult[] => {
    if (isIdle) return [];
    const q = parseQuery(deferredQuery);
    const results: CommandPaletteResult[] = [];

    for (const { action, haystack } of quickActionItems) {
      const score = scoreItem(haystack, q);
      if (score > 0) {
        results.push({
          id: `action-${action.id}`,
          label: action.label,
          trail: 'Action',
          icon: action.icon,
          score,
          shortcut: action.shortcut,
          onSelect: () => {
            close();
            setQuery('');
            action.onSelect();
          },
        });
      }
    }

    for (const menu of visibleMenus) {
      const score = scoreItem(buildHaystack([menu.label, menu.id]), q);
      if (score > 0) {
        results.push({
          id: `menu-${menu.id}`,
          label: menu.label,
          trail: 'Page',
          icon: menu.icon,
          score,
          onSelect: () => {
            setQuery('');
            navigate({ menu: menu.id });
          },
        });
      }
    }

    for (const tab of ADDON_TABS) {
      const score = scoreItem(tab.haystack, q);
      if (score > 0)
        results.push({
          id: 'addons-tab-' + tab.id,
          label: tab.label,
          trail: 'Addons',
          icon: <BiExtension />,
          score,
          onSelect: () => {
            setQuery('');
            navigate({ menu: 'addons', subTab: tab.id });
          },
        });
    }
    for (const field of FIELD_ITEMS) {
      const score = scoreItem(field.haystack, q);
      if (score > 0) {
        results.push({
          id: field.key,
          label: field.label,
          trail: field.trail,
          score,
          onSelect: () => {
            setQuery('');
            navigate({
              menu: field.menu,
              subTab: field.subTab,
              sectionId: field.sectionId,
            });
          },
        });
      }
    }

    return results.sort((a, b) => b.score - a.score);
  }, [deferredQuery, isIdle, quickActionItems, navigate, close, visibleMenus]);

  return (
    <CommandPaletteShell
      open={isOpen}
      onClose={() => {
        close();
        setQuery('');
      }}
      label="Settings search"
      placeholder="Search settings, pages, actions…"
      emptyHint="Enter a setting to search for…"
      query={query}
      onQueryChange={setQuery}
      isIdle={isIdle}
      results={searchResults}
      idleGroup={
        quickActions.length > 0 && (
          <CommandGroup heading="Quick actions">
            {quickActions.map((action) => (
              <CommandItem
                key={action.id}
                value={`action-${action.id}`}
                leftIcon={action.icon}
                onSelect={() => {
                  close();
                  setQuery('');
                  action.onSelect();
                }}
              >
                <span>{action.label}</span>
                {action.shortcut && (
                  <CommandShortcut>{action.shortcut}</CommandShortcut>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        )
      }
    />
  );
}
