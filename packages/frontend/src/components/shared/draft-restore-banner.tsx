import React from 'react';
import { BiDotsVerticalRounded } from 'react-icons/bi';
import { LuEye, LuHistory } from 'react-icons/lu';
import { Button, IconButton } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Modal } from '@/components/ui/modal';
import { useUserData } from '@/context/userData';
import { useStatus } from '@/context/status';
import { setupChanges } from '@/lib/templates/live';

/** Offers unsaved work found on this browser, rather than applying it. */
export function DraftRestoreBanner() {
  const {
    userData,
    pendingDraft,
    restoreDraft,
    discardDraft,
    setKeepDrafts,
    storageFailed,
    uuid,
  } = useUserData();
  const { status } = useStatus();
  const [diffOpen, setDiffOpen] = React.useState(false);

  const changes = React.useMemo(() => {
    if (!diffOpen || !pendingDraft) return [];
    const next = pendingDraft.data;
    const list = setupChanges(userData, next);
    if (
      userData.presets.length === next.presets.length &&
      userData.presets.some(
        (p, i) => p.instanceId !== next.presets[i].instanceId
      )
    )
      list.push('Change source order');
    return list;
  }, [diffOpen, pendingDraft, userData]);
  if (!pendingDraft)
    return storageFailed ? (
      <p role="alert" className="px-4 py-2 text-sm text-amber-400">
        Browser storage unavailable or full. Save or export your edits before
        leaving.
      </p>
    ) : null;

  // Only worth naming when renamed away from what this instance serves.
  const name = pendingDraft.addonName?.trim();
  const customName =
    name && name !== (status?.settings?.addonName || 'AIOLiveTV') ? name : null;

  const details = [
    `Last edited ${new Date(pendingDraft.savedAt).toLocaleString()}`,
    customName && `"${customName}"`,
    uuid === null && 'Not signed in',
  ].filter(Boolean);

  return (
    <div className="px-4 pt-4 sm:px-8">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[--border] bg-gray-900/60 p-3 sm:flex-nowrap sm:p-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-500/20 text-[--brand]">
          <LuHistory className="size-[18px]" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">
            Restore unsaved changes?
          </p>
          <p className="truncate text-xs text-[--muted]">
            {details.join(' · ')}
          </p>
        </div>
        <div className="order-last grid w-full grid-cols-3 gap-2 sm:order-none sm:flex sm:w-auto">
          <Button
            intent="gray-basic"
            size="sm"
            rounded
            leftIcon={<LuEye />}
            onClick={() => setDiffOpen(true)}
          >
            Review
          </Button>
          <Button
            intent="gray-outline"
            size="sm"
            rounded
            onClick={discardDraft}
          >
            Discard
          </Button>
          <Button intent="white" size="sm" rounded onClick={restoreDraft}>
            Restore
          </Button>
        </div>
        <DropdownMenu
          align="end"
          trigger={
            <IconButton
              size="sm"
              intent="gray-basic"
              icon={<BiDotsVerticalRounded />}
              aria-label="More draft options"
            />
          }
        >
          <DropdownMenuItem onSelect={() => setKeepDrafts(false)}>
            Delete all local drafts and keep future edits in this tab only
          </DropdownMenuItem>
        </DropdownMenu>
      </div>

      <Modal
        open={diffOpen}
        onOpenChange={setDiffOpen}
        title="Unsaved changes"
        description="Restoring replaces the current edits. Save separately to update the server."
        contentClass="max-w-4xl"
      >
        <div className="space-y-4">
          {changes.length ? (
            <ul className="list-disc pl-5 text-sm space-y-1">
              {changes.map((change, index) => (
                <li key={index}>{change}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[--muted]">
              No visible changes to sources or settings.
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 pt-4 sm:flex-row sm:justify-end">
            <Button
              intent="gray-outline"
              rounded
              className="w-full sm:w-auto"
              onClick={() => {
                setDiffOpen(false);
                discardDraft();
              }}
            >
              Discard
            </Button>
            <Button
              intent="white"
              rounded
              className="w-full sm:w-auto"
              onClick={() => {
                setDiffOpen(false);
                restoreDraft();
              }}
            >
              Restore
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
