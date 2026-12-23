import React, { useState, useMemo, useRef, useEffect } from 'react';
import type {
  Template,
  UserData,
  PresetObject,
  StatusResponse,
} from '@aiolivetv/core';
import { GitCompareIcon, PuzzleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DefaultUserData } from '@/context/userData';
import { fetchChannels, type ChannelsResponse } from '@/lib/api';
import {
  sourceOptions,
  isGuide,
  liveSetupConfig,
  initialSource,
  initialSources,
  sourceError,
  setupDraft,
  setupChanges,
  withScan,
} from '@/lib/templates/live';
import TemplateOption from '../../template-option';
import { SetupShell, SetupFooter } from '../setup-shell';
import type { WizardStep } from '@/lib/templates/types';

function Section({
  icon,
  title,
  count,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-gray-700/70 bg-gray-800/40 p-4">
      <div className="flex items-center gap-2 mb-3">
        <span className="text-gray-500">{icon}</span>
        <span className="text-sm font-medium text-white">{title}</span>
        <span className="text-xs text-gray-500">{count}</span>
      </div>
      {children}
    </div>
  );
}

const fields = new Set([
  'url',
  'sourceUrl',
  'manifestUrl',
  'username',
  'password',
  'countries',
  'country',
  'location',
  'region',
  'locale',
  'market',
  'timeZone',
  'theSportsDbApiKey',
  'preferredFormat',
  'playbackMode',
  'timeShiftMinutes',
]);
const titles = {
  sources: 'Choose sources',
  guide: 'Choose a TV guide',
  channels: 'Check your channels',
  review: 'Ready to apply',
};

export function ReviewStep({
  template,
  current,
  status,
  onBack,
  onApply,
}: {
  template: Template;
  current: UserData;
  status: StatusResponse | null;
  onBack: () => void;
  onApply: (data: UserData) => void;
}) {
  const native =
    template.metadata.source === 'builtin' &&
    template.metadata.id.startsWith('live-');
  const [sources, setSources] = useState<PresetObject[]>(() => {
    if (!native) return [];
    const list = initialSources(template, status);
    if (
      !list.some((s) => s.type === 'xmltv') &&
      sourceOptions(status, 'xmltv').length
    )
      list.push(
        initialSource(
          {
            type: 'xmltv',
            instanceId: template.metadata.id + '-xmltv',
            enabled: false,
            options: {},
          },
          status
        )
      );
    return list;
  });
  const [step, setStep] = useState<keyof typeof titles>(
    native ? 'sources' : 'review'
  );
  const [replace, setReplace] = useState(false);
  const [scan, setScan] = useState<ChannelsResponse>();
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const steps: WizardStep[] = native
    ? ['browse', 'sources', 'guide', 'channels', 'review']
    : ['review'];
  const draft = useMemo(
    () =>
      setupDraft(
        current,
        DefaultUserData,
        native
          ? {
              ...template,
              config: liveSetupConfig(template, sources, current, replace),
            }
          : template,
        replace
      ),
    [current, template, sources, replace]
  );
  const result = useMemo(
    () => (scan ? withScan(draft, scan, excluded) : draft),
    [scan, draft, excluded]
  );
  const changes = useMemo(
    () => setupChanges(current, result),
    [current, result]
  );
  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of scan?.channels ?? []) {
      const name = c.group || 'Other';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [scan]);
  const invalidate = () => {
    setScan(undefined);
    setExcluded(new Set());
    setError('');
  };
  const update = (source: PresetObject, patch: Partial<PresetObject>) => {
    invalidate();
    setSources((old) =>
      old.map((p) => (p === source ? { ...p, ...patch } : p))
    );
  };
  const check = async () => {
    const controller = new AbortController();
    request.current = controller;
    invalidate();
    setLoading(true);
    try {
      const data = await fetchChannels(draft, {
        autoMatch: true,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setScan(data);
    } catch {
      if (!controller.signal.aborted)
        setError(
          'Could not scan channels. Check your source details or try again in Channels.'
        );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };
  const cancelScan = () => {
    request.current?.abort();
    setLoading(false);
  };
  const back = () => {
    cancelScan();
    setError('');
    if (!native || step === 'sources') onBack();
    else
      setStep(
        step === 'guide'
          ? 'sources'
          : step === 'channels'
            ? 'guide'
            : 'channels'
      );
  };
  const next = () => {
    setError('');
    if (step === 'review') {
      onApply(result);
      return;
    }
    if (step === 'sources' && !sources.some((p) => p.enabled && !isGuide(p))) {
      setError('Choose at least one available source.');
      return;
    }
    if (step === 'sources' || step === 'guide') {
      for (const p of sources.filter(
        (p) => p.enabled && isGuide(p) === (step === 'guide')
      )) {
        if (
          !replace &&
          current.presets.some(
            (previous) => previous.instanceId === p.instanceId
          )
        )
          continue;
        const issue = sourceError(p, status);
        if (issue) {
          setError(issue);
          return;
        }
      }
    }
    setStep(
      step === 'sources' ? 'guide' : step === 'guide' ? 'channels' : 'review'
    );
  };
  const policy = (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">
        How should this setup be applied?
      </legend>
      {[false, true].map((value) => (
        <label
          key={String(value)}
          className="flex items-start gap-3 rounded-lg border border-gray-700/70 bg-gray-900/60 p-3 cursor-pointer"
        >
          <input
            type="radio"
            name="setup-policy"
            className="mt-1 accent-[--brand]"
            checked={replace === value}
            onChange={() => {
              invalidate();
              setReplace(value);
            }}
          />
          <span className="text-sm">
            {value ? 'Replace configuration' : 'Add to current configuration'}
            <span className="block text-xs mt-1 text-gray-400">
              {value
                ? 'Start from defaults. Existing sources, channel edits and preferences will be removed.'
                : 'Keep current sources and channel edits. Existing source IDs take priority.'}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
  return (
    <SetupShell
      steps={steps}
      current={step}
      title={titles[step]}
      description={template.metadata.name}
      footer={
        <SetupFooter
          onBack={back}
          primary={
            <Button
              intent="primary"
              disabled={loading || (step === 'review' && !changes.length)}
              onClick={next}
            >
              {step === 'review'
                ? 'Apply to draft'
                : step === 'channels'
                  ? 'Review setup'
                  : 'Continue'}
            </Button>
          }
        />
      }
    >
      <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-4">
        {step === 'sources' &&
        (current.presets.length > 0 ||
          current.channelMappings?.length ||
          Object.keys(current).some((key) => !(key in DefaultUserData)))
          ? policy
          : null}
        {step === 'guide' && (
          <p className="text-sm text-gray-400">
            {template.config.epgMetadataLanguage
              ? 'Select one or more guides to define the channel list. Other sources supply streams only. Turn off every guide to list channels directly from your sources.'
              : 'A separate guide is optional. Sources with a built-in guide keep their schedules.'}
          </p>
        )}
        {(step === 'sources' || step === 'guide') &&
          sources
            .filter((p) => isGuide(p) === (step === 'guide'))
            .map((p) => {
              const options = sourceOptions(status, p.type);
              const available = options.length > 0;
              const existing =
                !replace &&
                current.presets.some(
                  (previous) => previous.instanceId === p.instanceId
                );
              const name =
                p.options.name ||
                status?.settings?.presets.find((item) => item.ID === p.type)
                  ?.NAME ||
                p.type;
              return (
                <section
                  key={p.instanceId}
                  className="space-y-4 rounded-lg border border-gray-700/70 bg-gray-900/60 p-4"
                >
                  <label className="flex items-center gap-3 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-[--brand] w-4 h-4"
                      checked={existing || p.enabled}
                      disabled={!available || existing}
                      onChange={(e) => update(p, { enabled: e.target.checked })}
                    />
                    {name}
                  </label>
                  {p.instanceId.startsWith('setup-') && (
                    <Button
                      size="sm"
                      intent="gray-subtle"
                      onClick={() => {
                        invalidate();
                        setSources((old) => old.filter((entry) => entry !== p));
                      }}
                    >
                      Remove
                    </Button>
                  )}
                  {!available ? (
                    <p className="text-sm text-amber-300">
                      Unavailable on this instance.
                    </p>
                  ) : existing ? (
                    <p className="text-sm text-gray-400">
                      Already configured. Edit this source in Addons.
                    </p>
                  ) : (
                    p.enabled &&
                    options
                      .filter(
                        (o) =>
                          fields.has(o.id) && (o.id !== 'url' || o.required)
                      )
                      .map((option) => (
                        <TemplateOption
                          key={option.id}
                          option={option}
                          value={p.options[option.id] ?? option.default ?? ''}
                          trusted
                          onChange={(v) =>
                            update(p, {
                              options: { ...p.options, [option.id]: v },
                            })
                          }
                        />
                      ))
                  )}
                </section>
              );
            })}
        {step === 'sources' && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-400">Add another source</span>
            {['m3u', 'xtream', 'custom']
              .filter((type) => sourceOptions(status, type).length)
              .map((type) => (
                <Button
                  key={type}
                  size="sm"
                  intent="gray-outline"
                  onClick={() => {
                    invalidate();
                    const instanceId =
                      'setup-' +
                      crypto.getRandomValues(new Uint32Array(2)).join('-');
                    const extra = initialSource(
                      { type, instanceId, enabled: true, options: {} },
                      status
                    );
                    setSources((old) => [...old, extra]);
                  }}
                >
                  + {status?.settings.presets.find((p) => p.ID === type)?.NAME}
                </Button>
              ))}
          </div>
        )}
        {step === 'channels' && (
          <>
            <p className="text-sm text-gray-400">
              Scan the proposed configuration to check sources, match streams
              and choose channel groups. You can also do this later in Channels.
            </p>
            <Button
              intent="gray-outline"
              onClick={loading ? cancelScan : check}
            >
              {loading ? 'Cancel scan' : scan ? 'Scan again' : 'Scan channels'}
            </Button>
            {loading && <p role="status">Checking sources…</p>}
            {scan && (
              <>
                <p role="status">
                  {scan.channels.length} channels · {groups.length} groups ·{' '}
                  {scan.duplicates.length} possible duplicates
                </p>
                {scan.scan?.truncated && (
                  <p className="text-amber-300">
                    Partial scan. Refresh in Channels to check the remaining
                    sources.
                  </p>
                )}
                {scan.sources.map((source) => (
                  <p className="text-sm" key={source.instanceId}>
                    {source.name} ·{' '}
                    {source.ok
                      ? source.epgProvider
                        ? 'Guide available'
                        : 'Available'
                      : source.issue || 'Unavailable'}
                  </p>
                ))}
                <div className="grid sm:grid-cols-2 gap-2">
                  {groups.map(([group, count]) => (
                    <label
                      key={group}
                      className="text-sm flex gap-2 items-center border border-gray-700 rounded-lg p-3"
                    >
                      <input
                        className="accent-[--brand]"
                        type="checkbox"
                        checked={!excluded.has(group)}
                        onChange={() =>
                          setExcluded((old) => {
                            const copy = new Set(old);
                            if (copy.has(group)) copy.delete(group);
                            else copy.add(group);
                            return copy;
                          })
                        }
                      />
                      {group} ({count})
                    </label>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {step === 'review' && (
          <>
            {!native && policy}
            <Section
              icon={<PuzzleIcon className="w-4 h-4" />}
              title="Sources after applying"
              count={result.presets.length}
            >
              <div className="flex gap-2 flex-wrap">
                {result.presets.map((p) => (
                  <span
                    className="text-xs bg-gray-700/50 rounded px-2 py-1"
                    key={p.instanceId}
                  >
                    {p.options?.name || p.type}
                    {isGuide(p)
                      ? ' · EPG'
                      : p.options?.resources?.length === 1 &&
                          p.options.resources[0] === 'stream'
                        ? ' · Streams only'
                        : ''}
                  </span>
                ))}
              </div>
            </Section>
            <Section
              icon={<GitCompareIcon className="w-4 h-4" />}
              title="Changes to your draft"
              count={changes.length}
            >
              {changes.length ? (
                <ul className="text-sm space-y-1">
                  {changes.map((change, index) => (
                    <li key={index}>{change}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm">This setup makes no changes.</p>
              )}
            </Section>
            {replace && (
              <p className="text-amber-300 text-sm">
                Replace is selected. Your current draft will be replaced.
              </p>
            )}
            {scan && (
              <p className="text-sm">
                {scan.channels.length} channels checked · {excluded.size} groups
                excluded
              </p>
            )}
            <p className="text-sm text-gray-400">
              Changes stay in your draft until you save in Save &amp; Install.
            </p>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-red-300 text-sm">
          {error}
        </p>
      )}
    </SetupShell>
  );
}
