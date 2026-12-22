import { useState } from 'react';
import { CheckCircle2, FileCode2, FlaskConical, History, Lock, Plus, Save, StickyNote, Trash2, Upload, X } from 'lucide-react';
import { Alert, Button, ConfirmDialog, IconButton, Input, StatusPill } from '../../components';
import { cn } from '../../lib';
import { formatMoment } from '../rules-policy.types';
import type { RulesPolicy } from './use-rules-policy';

/**
 * The draft workflow, in one strip under the top bar that stays put while the user moves around.
 *
 * It answers four questions at a glance — what is live, what am I editing, is it saved, is it
 * checked — and offers the actions in a fixed order: Check, Save (indigo, it saves), and the one
 * green action of the screen, Publish draft (or Start a draft while there is none). Publish stays
 * visible but disabled until the draft is saved and checked, with the reason as its tooltip.
 */
export function RulesDraftBar({ policy, onHistory, onSimulate }: { policy: RulesPolicy; onHistory(): void; onSimulate(): void }) {
  const { workflow, capabilities, draft, overview, note, setNote, busy, actions, error, ok, issues, clearFeedback } = policy;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmFromYaml, setConfirmFromYaml] = useState(false);
  const [showNote, setShowNote] = useState(false);

  if (!overview) return null;
  const active = overview.active;
  const activeLabel = active.source === 'DATABASE' ? `v${active.version}` : 'the built-in rules';

  const pill = draft
    ? <StatusPill tone="amber" dot>Draft v{draft.version}</StatusPill>
    : active.source === 'DATABASE'
      ? <StatusPill tone="emerald" dot>Published v{active.version}</StatusPill>
      : <StatusPill tone="neutral" dot>Built-in rules</StatusPill>;

  const summary: Array<{ text: string; strong?: boolean }> = draft
    ? [
      { text: workflow.dirty ? 'Unsaved changes' : 'All changes saved', strong: workflow.dirty },
      {
        text: workflow.valid === null ? 'Not checked yet' : workflow.valid ? 'Check passed' : `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'} to fix`,
        strong: workflow.valid === false,
      },
      { text: `last saved ${formatMoment(draft.updated_at)} by ${draft.created_by_email}` },
      { text: `live: ${activeLabel}` },
    ]
    : [
      {
        text: active.published_at
          ? `Published ${formatMoment(active.published_at)}${active.published_by_email ? ` by ${active.published_by_email}` : ''}`
          : 'No changes have been published from this page yet',
      },
      ...(capabilities.edit ? [{ text: 'start a draft to make changes' }] : [{ text: 'your role can view the rules only' }]),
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
        <Button variant="ghost" icon={History} onClick={onHistory}>History</Button>
        <Button variant="outline" icon={FlaskConical} onClick={onSimulate}>Simulate</Button>

        {draft && capabilities.edit && <>
          <IconButton icon={StickyNote} label="Change note" variant="ghost" onClick={() => setShowNote(!showNote)}
            aria-expanded={showNote} aria-controls="rules-draft-note" />
          <IconButton icon={Trash2} label="Discard draft" disabled={busy} onClick={() => setConfirmDiscard(true)} />
          <Button variant="outline" icon={CheckCircle2} data-testid="rules-validate" disabled={busy || workflow.dirty}
            onClick={() => actions.validate.mutate()}>
            {actions.validate.isPending ? 'Checking…' : 'Check draft'}
          </Button>
          <Button variant="commit" icon={Save} data-testid="rules-save" disabled={busy || !workflow.dirty}
            onClick={() => actions.save.mutate()}>
            {actions.save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
          {/* A disabled button takes no pointer events, so the reason sits on a wrapper. */}
          {capabilities.publish && <span title={workflow.publishBlockedReason ?? undefined} className="inline-flex">
            <Button variant="advance" icon={Upload}
              data-testid={workflow.canPublish ? 'rules-publish' : 'rules-publish-blocked'}
              disabled={busy || !workflow.canPublish} aria-describedby={workflow.publishBlockedReason ? 'rules-publish-reason' : undefined}
              onClick={() => actions.publish.mutate()}>
              {actions.publish.isPending ? 'Publishing…' : 'Publish draft'}
            </Button>
            {workflow.publishBlockedReason && <span id="rules-publish-reason" className="sr-only">{workflow.publishBlockedReason}</span>}
          </span>}
          {workflow.step === 'awaiting-publisher' && <span data-testid="rules-awaiting-publisher"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-hairline px-3 text-small text-muted">
            <Lock size={14} aria-hidden="true" /> Ready for a super admin to publish
          </span>}
        </>}

        {/* Only offered when no draft is open: seeding from the files is a starting point, not an
            edit that could be merged into work already in progress. */}
        {!draft && capabilities.edit && <>
          <Button variant="outline" icon={FileCode2} disabled={busy} data-testid="rules-start-from-yaml"
            onClick={() => setConfirmFromYaml(true)}>Start from rule files</Button>
          <Button variant="advance" icon={Plus} disabled={busy} data-testid="rules-start-editing"
            onClick={() => actions.createDraft.mutate({})}>
            {actions.createDraft.isPending ? 'Creating…' : 'Start a draft'}
          </Button>
        </>}
      </div>
    </div>

    <div id="rules-draft-note" hidden={!showNote} className="border-t border-hairline px-4 py-3 sm:px-6">
      <Input id="rules-note-input" wrapperClassName="max-w-lg" label="Change note (optional)" value={note}
        placeholder="For example: update the Sales reply"
        hint="Shown in the version history, so others know why this change was made."
        onChange={(event) => setNote(event.target.value)} />
    </div>

    {(error || ok) && <div className="border-t border-hairline px-4 py-2 sm:px-6" role="status" aria-live="polite">
      {error && <Alert tone="critical" title="Not saved"
        action={<IconButton icon={X} label="Dismiss" variant="ghost" size={28} onClick={clearFeedback} />}>{error}</Alert>}
      {!error && ok && <Alert tone="success" title={ok}
        action={<IconButton icon={X} label="Dismiss" variant="ghost" size={28} onClick={clearFeedback} />} />}
    </div>}

    {confirmFromYaml && <ConfirmDialog
      title="Start a draft from the rule files?"
      body={<>A new draft is created from the rule files the development team ships, not from the live version
        ({activeLabel}). Any change typed on this page that is not in those files is replaced once the draft is
        published. The live version does not change until you publish, and you can try the draft in Simulate first.</>}
      confirmLabel="Create draft from files" busy={busy}
      onCancel={() => setConfirmFromYaml(false)}
      onConfirm={() => { setConfirmFromYaml(false); actions.createDraft.mutate({ fromYaml: true }); }}
    />}

    {confirmDiscard && draft && <ConfirmDialog
      title={`Discard draft v${draft.version}?`}
      body={<>Every change in the draft is discarded and cannot be recovered. The live version
        ({activeLabel}) is not affected.</>}
      confirmLabel="Discard draft" busy={busy}
      onCancel={() => setConfirmDiscard(false)}
      onConfirm={() => { setConfirmDiscard(false); actions.discard.mutate(); }}
    />}
  </div>;
}
