import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import { Alert, Button, Card, IconButton, Input, Locked, StatusPill, Toggle, formatDateTime } from '../components';
import { useAuth } from '../auth';
import { api } from '../lib';
import { useToast } from '../toast';

type TestingNumber = { wa_number: string; note: string };
type TestingMode = {
  enabled: boolean;
  numbers: TestingNumber[];
  updated_at: string | null;
  updated_by_email: string | null;
};

/**
 * The switch that lets a live WhatsApp number be tested without answering the strangers who also
 * write to it.
 *
 * It is built around the failure that matters more: forgetting it is on. While it is enabled,
 * every message from an unlisted number is dropped before it is even stored, so the card shouts
 * rather than whispers, and it says in plain words what is happening to everyone else's messages.
 */
export function TestingModeCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';

  const query = useQuery({ queryKey: ['testing-mode'], queryFn: () => api<{ data: TestingMode }>('/settings/testing-mode') });
  const saved = query.data?.data;

  const [enabled, setEnabled] = useState(false);
  const [numbers, setNumbers] = useState<TestingNumber[]>([]);
  const [draft, setDraft] = useState<TestingNumber>({ wa_number: '', note: '' });
  const [error, setError] = useState('');

  // The server is the source of truth; local edits start from whatever it last confirmed.
  useEffect(() => {
    if (!saved) return;
    setEnabled(saved.enabled);
    setNumbers(saved.numbers);
  }, [saved]);

  type Change = { enabled: boolean; numbers: TestingNumber[]; done: { title: string; body?: string } };
  const save = useMutation({
    mutationFn: ({ enabled: nextEnabled, numbers: nextNumbers }: Change) =>
      api<{ data: TestingMode }>('/settings/testing-mode', { method: 'POST', body: JSON.stringify({ enabled: nextEnabled, numbers: nextNumbers }) }),
    onSuccess: (result, change) => {
      setError('');
      setEnabled(result.data.enabled);
      setNumbers(result.data.numbers);
      client.setQueryData(['testing-mode'], result);
      toast({ tone: change.enabled ? 'info' : 'success', ...change.done });
    },
    onError: (cause) => {
      // What the server last confirmed is put back, so the switch never shows a state it is not in.
      if (saved) { setEnabled(saved.enabled); setNumbers(saved.numbers); }
      const text = cause instanceof Error ? cause.message : String(cause);
      setError(text);
      toast({ tone: 'error', title: 'Testing mode not saved', body: text });
    },
  });

  const commit = (next: Change) => {
    setEnabled(next.enabled);
    setNumbers(next.numbers);
    save.mutate(next);
  };

  const add = () => {
    const wa_number = draft.wa_number.trim();
    if (!wa_number) return;
    setDraft({ wa_number: '', note: '' });
    commit({ enabled, numbers: [...numbers, { wa_number, note: draft.note.trim() }], done: { title: 'Test number added', body: wa_number } });
  };

  const busy = save.isPending || query.isLoading;

  return <Card title="Testing mode" subtitle="Only allowlisted numbers are processed while on" icon={FlaskConical}
    actions={enabled ? <StatusPill tone="amber" dot>On</StatusPill> : <StatusPill dot>Off</StatusPill>}>
    <div className="flex flex-col gap-4">
      {enabled && <Alert tone="warning" title="Messages from numbers outside this list are not processed at all">
        They are not replied to, not forwarded to a PIC, and not stored as conversations. Switch testing mode off when
        testing is done: while it is on, real customers' messages are ignored too.
        {numbers.length === 0 && <> The list is empty right now, so <strong className="font-semibold text-ink">every</strong> incoming message is ignored.</>}
        {' '}One exception: a Sales lead already running before testing mode was switched on is still handed to its PIC
        on schedule, and the buyer receives one closing message.
      </Alert>}

      <Toggle
        checked={enabled}
        disabled={!canEdit || busy}
        label="Process allowlisted numbers only"
        hint="Used when trying the assistant on a WhatsApp number that customers also use."
        onChange={(next) => commit({
          enabled: next, numbers,
          done: next
            ? { title: 'Testing mode switched on', body: 'Only allowlisted numbers are processed. Remember to switch it off when you are done.' }
            : { title: 'Testing mode switched off', body: 'Every incoming message is processed as usual again.' },
        })}
      />

      {error && <Alert tone="critical" title="Not saved">{error}</Alert>}

      <div className="flex flex-col gap-2">
        <div className="text-label text-muted">Allowlisted numbers</div>
        {numbers.length === 0
          ? <p className="m-0 text-body text-muted">No numbers on the list yet.</p>
          : numbers.map((entry) => <div key={entry.wa_number}
              className="flex min-h-10 flex-wrap items-center gap-3 rounded-md border border-hairline py-1 pl-3 pr-1">
              <span className="font-mono text-[12px] font-medium text-ink">{entry.wa_number}</span>
              {entry.note && <span className="text-small text-muted">{entry.note}</span>}
              {canEdit && <IconButton icon={Trash2} variant="ghost" size={28} className="ml-auto" disabled={busy}
                label={`Remove ${entry.wa_number}`}
                onClick={() => commit({
                  enabled, numbers: numbers.filter((candidate) => candidate.wa_number !== entry.wa_number),
                  done: { title: 'Test number removed', body: entry.wa_number },
                })}/>}
            </div>)}
      </div>

      {canEdit && <div className="flex flex-wrap items-end gap-3">
        <Input label="WhatsApp number" mono wrapperClassName="w-56" value={draft.wa_number} placeholder="0812-3456-7890" disabled={busy}
          onChange={(event) => setDraft({ ...draft, wa_number: event.target.value })}
          onKeyDown={(event) => { if (event.key === 'Enter') add(); }}/>
        <Input label="Note" wrapperClassName="w-56" value={draft.note} placeholder="Rizal's phone" disabled={busy}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })}
          onKeyDown={(event) => { if (event.key === 'Enter') add(); }}/>
        <Button variant="commit" size="lg" icon={Plus} disabled={busy || !draft.wa_number.trim()} onClick={add}>Add number</Button>
      </div>}

      <p className="m-0 text-caption leading-relaxed text-muted">
        Any format works: <span className="font-mono">0812…</span>, <span className="font-mono">+62 812…</span> and{' '}
        <span className="font-mono">62812…</span> count as the same number.
        {saved?.updated_at && <> Last changed {formatDateTime(saved.updated_at)}
          {saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}.</>}
      </p>

      {!canEdit && <Locked className="self-start">Only a super admin can change testing mode.</Locked>}
    </div>
  </Card>;
}
