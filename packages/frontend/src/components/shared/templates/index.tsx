import React, { useState, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { Modal } from '../../ui/modal';
import { ConfirmationDialog } from '../confirmation-dialog';
import type { Template, UserData } from '@aiolivetv/core';
import { SetupShell } from './setup-shell';
import { ReviewStep } from './steps/review';
import { WIZARD_STEP_LABELS } from '@/lib/templates/types';
import { useUserData } from '@/context/userData';
import { templateTags, templateRequirements } from '@/lib/templates/summary';
import { useStatus } from '@/context/status';
import { useMenu } from '@/context/menu';
import { useMode } from '@/context/mode';
import { APIError } from '@/lib/api';

import { useValidationModal } from '@/hooks/templates/validationModal';
import { useTemplateLoader } from '@/hooks/templates/loader';
import { useTemplateWizard } from '@/hooks/templates/wizard';
import { useTemplateImport } from '@/hooks/templates/import';

import { TemplateBrowseStep } from './steps/browse';
import { TemplateServiceSelectionStep } from './steps/service-selection';
import { TemplateInputsStep } from './steps/template-inputs';
import { TemplateCredentialInputsStep } from './steps/credential-inputs';
import { TemplateValidationModal } from './validation-modal';
import { TemplateImportModal } from './import-modal';

import type { ConfigTemplatesModalProps } from '@/lib/templates/types';

export function ConfigTemplatesModal({
  open,
  onOpenChange,
  openImportModal = false,
  deepLinkUrl,
  deepLinkTemplateId,
  initialExpandedTemplateId,
}: ConfigTemplatesModalProps) {
  const { setUserData, userData } = useUserData();
  const { status } = useStatus();
  const { setSelectedMenu } = useMenu();
  const { mode, setMode } = useMode();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedSource, setSelectedSource] = useState<string>('all');

  const deepLinkFetchedRef = React.useRef<string | null>(null);

  const validationModal = useValidationModal();

  const loader = useTemplateLoader(status);

  const [proposal, prepare] = useState<Template | null>(null);
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    if (open) {
      setExpanded(initialExpandedTemplateId);
      setSearchQuery('');
      setSelectedCategory('all');
      setSelectedSource('all');
    } else prepare(null);
  }, [open, initialExpandedTemplateId]);
  const wizard = useTemplateWizard({
    status,
    userData,
    onPrepare: prepare,
    validationModal,
    templateValidations: loader.templateValidations,

    onOpenChange,
    mode,
  });

  const importer = useTemplateImport({
    status,
    templates: loader.templates,
    setTemplates: loader.setTemplates,
    setTemplateValidations: loader.setTemplateValidations,
    validationModal,
    handleLoadTemplate: wizard.handleLoadTemplate,
    executeLoadTemplate: wizard.executeLoadTemplate,
  });

  // load templates when modal opens, and optionally open the import modal
  useEffect(() => {
    if (open) {
      try {
        loader.loadTemplates();
        if (openImportModal) {
          importer.setShowImportModal(true);
        }
      } catch (error) {
        let msg = 'Failed to load templates';
        if (error instanceof APIError) {
          msg += `: ${error.message}`;
        } else {
          console.error('Error loading templates:', error);
        }
        toast.error(msg);
      }
    }
  }, [open]);

  // auto-fetch template from deep-link URL when the modal first opens
  useEffect(() => {
    if (open && deepLinkUrl && deepLinkFetchedRef.current !== deepLinkUrl) {
      deepLinkFetchedRef.current = deepLinkUrl;
      importer.setShowDeepLinkWarning(true);
      const doFetch = async () => {
        try {
          const response = await fetch(deepLinkUrl);
          if (!response.ok)
            throw new Error(`HTTP error! status: ${response.status}`);
          const data = await response.json();
          importer.processImportedTemplate(data, deepLinkUrl);
        } catch (error) {
          toast.error(
            'Failed to load template from link: ' + (error as Error).message
          );
        }
      };
      doFetch();
    }
  }, [open, deepLinkUrl]);

  // auto-select a template by ID once the confirm list is populated
  useEffect(() => {
    if (deepLinkTemplateId && importer.pendingImportTemplates.length > 0) {
      const idx = importer.pendingImportTemplates.findIndex(
        (t) => t.metadata.id === deepLinkTemplateId
      );
      if (idx !== -1) importer.setSelectedPendingTemplateIndex(idx);
    }
  }, [importer.pendingImportTemplates, deepLinkTemplateId]);

  const categories = useMemo(
    () => [
      'all',
      ...Array.from(
        new Set(loader.templates.flatMap((t) => templateTags(t.metadata)))
      ),
    ],
    [loader.templates]
  );

  const sources = ['all', 'builtin', 'custom', 'external'];

  const filteredTemplates = useMemo(
    () =>
      loader.templates.filter((template) => {
        const matchesSearch =
          [
            ...templateTags(template.metadata),
            ...templateRequirements(template).addons,
            template.metadata.author,
          ].some((value) =>
            value.toLowerCase().includes(searchQuery.trim().toLowerCase())
          ) ||
          template.metadata.name
            .toLowerCase()
            .includes(searchQuery.toLowerCase()) ||
          template.metadata.description
            .toLowerCase()
            .includes(searchQuery.toLowerCase()) ||
          template.metadata.services?.some((service) =>
            service.toLowerCase().includes(searchQuery.toLowerCase())
          );

        const matchesCategory =
          selectedCategory === 'all' ||
          templateTags(template.metadata).includes(selectedCategory);

        const matchesSource =
          selectedSource === 'all' ||
          template.metadata.source === selectedSource;

        return matchesSearch && matchesCategory && matchesSource;
      }),
    [loader.templates, searchQuery, selectedCategory, selectedSource]
  );

  const close = () => {
    prepare(null);
    wizard.handleCancel();
  };
  const apply = (draft: UserData) => {
    setUserData(() => draft);
    const goToSave =
      proposal?.metadata.setToSaveInstallMenu !== false ||
      proposal.metadata.source === 'builtin';
    close();
    if (goToSave) setSelectedMenu('save-install');
    toast.success('Setup applied to your draft.');
  };
  const current = wizard.currentStep;
  return (
    <>
      <Modal
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
        contentClass="flex flex-col w-full max-w-6xl h-[90dvh] min-h-0 overflow-hidden p-4 sm:p-6"
      >
        {proposal ? (
          <ReviewStep
            current={userData}
            template={proposal}
            status={status}
            onApply={apply}
            onBack={() => prepare(null)}
          />
        ) : (
          <SetupShell
            steps={
              current === 'browse'
                ? ['browse']
                : [
                    ...wizard.wizardHistory.map((snapshot) => snapshot.step),
                    current,
                    'review',
                  ]
            }
            current={current}
            title={WIZARD_STEP_LABELS[current]}
            description={
              current === 'browse'
                ? 'Open one to see what it installs and what you will need.'
                : (wizard.pendingTemplate?.metadata.name ??
                  wizard.processedTemplate?.template.metadata.name)
            }
          >
            {current === 'browse' && (
              <TemplateBrowseStep
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                selectedCategory={selectedCategory}
                onCategoryChange={setSelectedCategory}
                selectedSource={selectedSource}
                onSourceChange={setSelectedSource}
                categories={categories}
                sources={sources}
                allTemplates={loader.templates}
                filteredTemplates={filteredTemplates}
                loadingTemplates={loader.loadingTemplates}
                templateValidations={loader.templateValidations}
                isLoading={wizard.isLoading}
                onLoadTemplate={wizard.handleLoadTemplate}
                onImportOpen={() => importer.setShowImportModal(true)}
                onDeleteRequest={(t) => {
                  importer.setTemplateToDelete(t);
                  importer.confirmDeleteTemplate.open();
                }}
                totalTemplateCount={loader.templates.length}
                onInitialExpandedConsumed={() => setExpanded(undefined)}
                initialExpandedTemplate={
                  expanded
                    ? (loader.templates.find(
                        (t) => t.metadata.id === expanded
                      ) ?? undefined)
                    : undefined
                }
              />
            )}
            {current === 'templateInputs' && (
              <TemplateInputsStep
                mode={mode}
                onModeChange={setMode}
                options={wizard.templateInputOptions}
                values={wizard.templateInputValues}
                onValuesChange={wizard.setTemplateInputValues}
                trusted={
                  wizard.pendingTemplate?.metadata?.source !== 'external'
                }
                selectedServices={wizard.selectedServices}
                onBack={wizard.handleBack}
                onNext={wizard.handleTemplateInputsNext}
              />
            )}
            {current === 'selectService' && wizard.processedTemplate && (
              <TemplateServiceSelectionStep
                processedTemplate={wizard.processedTemplate}
                selectedServices={wizard.selectedServices}
                onServicesChange={wizard.setSelectedServices}
                onBack={wizard.handleBack}
                onSkip={wizard.handleServiceSelectionSkip}
                onNext={wizard.handleServiceSelectionNext}
                status={status}
              />
            )}
            {current === 'inputs' && wizard.processedTemplate && (
              <TemplateCredentialInputsStep
                processedTemplate={wizard.processedTemplate}
                inputValues={wizard.inputValues}
                onInputValuesChange={wizard.setInputValues}
                isLoading={wizard.isLoading}
                onBack={wizard.handleBack}
                onConfirm={wizard.confirmLoadTemplate}
              />
            )}
          </SetupShell>
        )}
      </Modal>
      {/* Import Modals */}
      <TemplateImportModal
        showImportModal={importer.showImportModal}
        onImportModalChange={importer.setShowImportModal}
        importUrl={importer.importUrl}
        onImportUrlChange={importer.setImportUrl}
        isImporting={importer.isImporting}
        onImportFromUrl={importer.handleImportFromUrl}
        onImportFromFile={importer.handleImportFromFile}
        showImportConfirmModal={importer.showImportConfirmModal}
        onImportConfirmModalChange={importer.setShowImportConfirmModal}
        pendingImportTemplates={importer.pendingImportTemplates}
        selectedPendingTemplateIndex={importer.selectedPendingTemplateIndex}
        onSelectedIndexChange={importer.setSelectedPendingTemplateIndex}
        showDeepLinkWarning={importer.showDeepLinkWarning}
        onConfirmImport={importer.handleConfirmImport}
        onCancelImport={importer.handleCancelImport}
        status={status}
      />

      <TemplateValidationModal
        open={validationModal.show}
        template={validationModal.template}
        data={validationModal.data}
        onProceed={validationModal.onProceed}
        proceedLabel={validationModal.proceedLabel}
        onClose={validationModal.close}
      />

      <ConfirmationDialog {...importer.confirmDeleteTemplate} />
    </>
  );
}
