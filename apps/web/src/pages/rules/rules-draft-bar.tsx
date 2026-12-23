import { useState } from 'react';
import { CheckCircle2, FileCode2, Lock, Plus, Save, StickyNote, Trash2, Upload, X } from 'lucide-react';
import { Alert, Button, ConfirmDialog, IconButton, Input, StatusPill } from '../../components';
import { cn } from '../../lib';
import { formatMoment } from '../rules-policy.types';
import type { RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/**
 * The draft workflow, in one strip under the top bar that stays put while the user moves around.
 *
 * It answers four questions at a glance — what is live, what am I editing, is it saved, is it
 * checked — and offers the actions in a fixed order: Check, Save (indigo, it saves), and the one
 * green action of the screen, Publish draft (or Start a draft while there is none). Publish stays
 * visible but disabled until the draft is saved and checked, with the reason as its tooltip.
 */
export function RulesDraftBar({ policy }: { policy: RulesPolicy }) {
  const { workflow, capabilities, draft, overview, note, setNote, busy, actions, error, ok, issues, clearFeedback } = policy;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmFromYaml, setConfirmFromYaml] = useState(false);
  const [showNote, setShowNote] = useState(false);

  if (!overview) return null;
  const active = overview.active;
  const activeLabel = active.source === 'DATABASE' ? `v${active.version}` : t('the built-in rules');

  const pill = draft
    ? <StatusPill tone="amber" dot>{t('Draft v')}{draft.version}</StatusPill>
    : active.source === 'DATABASE'
      ? <StatusPill tone="emerald" dot>{t('Published v')}{active.version}</StatusPill>
      : <StatusPill tone="neutral" dot>{t('Built-in rules')}</StatusPill>;

  const summary: Array<{ text: string; strong?: boolean }> = draft
    ? [
      { text: workflow.dirty ? t('Unsaved changes') : t('All changes saved'), strong: workflow.dirty },
      {
        text: workflow.valid === null ? t('Not checked yet') : workflow.valid ? t('Check passed') : t('{0} {1} to fix', issues.length, issues.length === 1 ? t('issue') : t('issues')),
        strong: workflow.valid === false,
      },
      { text: t('live: {0}', activeLabel) },
    ]
    : [
      {
        text: active.published_at
          ? t('Published {0}{1}', formatMoment(active.published_at), active.published_by_email ? t(' by {0}', active.published_by_email) : '')
          : t('Nothing published yet'),
      },
    ];

  return <div className="sticky top-14 z-10 border-b border-hairline bg-card" data-testid="rules-draft-bar">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
      {pill}
      <span className="min-w-0 flex-1 basis-56 text-body text-muted">
        {summary.map((part, index) => <span key={index}>
          {index > 0 && ' · '}
          <span className={cn(part.strong && 'font-medium text-ink')}>{part.text}</span>
        </span>)}
      </span>

      <div className="flex flex-wrap items-center gap-2">
        {draft && capabilities.edit && <>
          <IconButton icon={StickyNote} label={t('Change note')} variant="ghost" onClick={() => setShowNote(!showNote)}
            aria-expanded={showNote} aria-controls="rules-draft-note" />
          <IconButton icon={Trash2} label={t('Discard draft')} disabled={busy} onClick={() => setConfirmDiscard(true)} />
          <Button variant="outline" icon={CheckCircle2} data-testid="rules-validate" disabled={busy || workflow.dirty}
            onClick={() => actions.validate.mutate()}>
            {actions.validate.isPending ? t('Checking…') : t('Check draft')}
          </Button>
          <Button variant="commit" icon={Save} data-testid="rules-save" disabled={busy || !workflow.dirty}
            onClick={() => actions.save.mutate()}>
            {actions.save.isPending ? t('Saving…') : t('Save draft')}
          </Button>
          {/* A disabled button takes no pointer events, so the reason sits on a wrapper. */}
          {capabilities.publish && <span title={workflow.publishBlockedReason ?? undefined} className="inline-flex">
            <Button variant="advance" icon={Upload}
              data-testid={workflow.canPublish ? 'rules-publish' : 'rules-publish-blocked'}
              disabled={busy || !workflow.canPublish} aria-describedby={workflow.publishBlockedReason ? 'rules-publish-reason' : undefined}
              onClick={() => actions.publish.mutate()}>
              {actions.publish.isPending ? t('Publishing…') : t('Publish draft')}
            </Button>
            {workflow.publishBlockedReason && <span id="rules-publish-reason" className="sr-only">{workflow.publishBlockedReason}</span>}
          </span>}
          {workflow.step === 'awaiting-publisher' && <span data-testid="rules-awaiting-publisher"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-hairline px-3 text-small text-muted">
            <Lock size={14} aria-hidden="true" />{' '}{t('Ready for a super admin to publish')}</span>}
        </>}

        {/* Only offered when no draft is open: seeding from the files is a starting point, not an
            edit that could be merged into work already in progress. */}
        {!draft && capabilities.edit && <>
          <Button variant="outline" icon={FileCode2} disabled={busy} data-testid="rules-start-from-yaml"
            onClick={() => setConfirmFromYaml(true)}>{t('Start from rule files')}</Button>
          <Button variant="advance" icon={Plus} disabled={busy} data-testid="rules-start-editing"
            onClick={() => actions.createDraft.mutate({})}>
            {actions.createDraft.isPending ? t('Creating…') : t('Start a draft')}
          </Button>
        </>}
      </div>
    </div>

    <div id="rules-draft-note" hidden={!showNote} className="border-t border-hairline px-4 py-3 sm:px-6">
      <Input id="rules-note-input" wrapperClassName="max-w-lg" label={t('Change note (optional)')} value={note}
        placeholder={t('For example: update the Sales reply')}
        onChange={(event) => setNote(event.target.value)} />
    </div>

    {(error || ok) && <div className="border-t border-hairline px-4 py-2 sm:px-6" role="status" aria-live="polite">
      {error && <Alert tone="critical" title={t('Not saved')}
        action={<IconButton icon={X} label={t('Dismiss')} variant="ghost" size={28} onClick={clearFeedback} />}>{error}</Alert>}
      {!error && ok && <Alert tone="success" title={ok}
        action={<IconButton icon={X} label={t('Dismiss')} variant="ghost" size={28} onClick={clearFeedback} />} />}
    </div>}

    {confirmFromYaml && <ConfirmDialog
      title={t('Start a draft from the rule files?')}
      body={<>{t('The draft starts from the rule files instead of the live version')}{' ('}{activeLabel}{')'}{t('. Publishing it replaces everything changed on this page.')}</>}
      confirmLabel={t('Create draft from files')} busy={busy}
      onCancel={() => setConfirmFromYaml(false)}
      onConfirm={() => { setConfirmFromYaml(false); actions.createDraft.mutate({ fromYaml: true }); }}
    />}

    {confirmDiscard && draft && <ConfirmDialog
      title={t('Discard draft v{0}?', draft.version)}
      body={t('Every change in it is lost. The live version stays as it is.')}
      confirmLabel={t('Discard draft')} busy={busy}
      onCancel={() => setConfirmDiscard(false)}
      onConfirm={() => { setConfirmDiscard(false); actions.discard.mutate(); }}
    />}
  </div>;
}
