import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { Alert, Button, Card, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { ApiError, api } from '../../lib';
import { useToast } from '../../toast';
import { AddressList } from './address-list';
import {
  LIST_NAME, MAX_FORWARD_RECIPIENTS, addressProblem, normalizeAddress, sameRecipients, serverProblems,
  type ForwardRecipients, type RecipientList,
} from './forward-recipients';

type ForwardRecipientsSetting = ForwardRecipients & {
  updated_at: string | null;
  updated_by_email: string | null;
};

type Problems = Partial<Record<RecipientList | 'other', string>>;

const HINT: Record<RecipientList, string> = {
  cc: 'Visible to the PIC and to everyone else on the email.',
  bcc: 'Hidden from the PIC and from the other recipients.',
};

/**
 * Who gets a copy of every email forward to a PIC (2026-10-23): one CC and one BCC list for all
 * categories and desks, except misconduct reports (HR_MISCONDUCT, 2026-12-11), which go to their
 * own PIC only. The test email in the card above carries neither. Changed by SUPER_ADMIN,
 * like the Gmail account itself: every address here receives every forwarded customer message.
 */
export function ForwardRecipientsCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';

  const query = useQuery({
    queryKey: ['forward-recipients'],
    queryFn: () => api<{ data: ForwardRecipientsSetting }>('/settings/forward-recipients'),
  });
  const saved = query.data?.data;
  const [lists, setLists] = useState<ForwardRecipients>({ cc: [], bcc: [] });
  const [drafts, setDrafts] = useState<Record<RecipientList, string>>({ cc: '', bcc: '' });
  const [problems, setProblems] = useState<Problems>({});

  // The server is the source of truth; the lists start from whatever it last confirmed.
  useEffect(() => { if (saved) setLists({ cc: saved.cc, bcc: saved.bcc }); }, [saved]);

  const save = useMutation({
    mutationFn: (next: ForwardRecipients) => api<{ data: ForwardRecipientsSetting }>('/settings/forward-recipients', {
      method: 'POST', body: JSON.stringify(next),
    }),
    onSuccess: (result) => {
      client.setQueryData(['forward-recipients'], result);
      setProblems({});
      toast({ title: 'Forward copies saved', body: 'The next forward to a PIC is copied to these addresses.' });
    },
    onError: (cause) => {
      setProblems(cause instanceof ApiError ? serverProblems(cause.body) : {});
      toast({ tone: 'error', title: 'Forward copies not saved', body: cause instanceof Error ? cause.message : String(cause) });
    },
  });

  const add = (list: RecipientList) => {
    const problem = addressProblem(drafts[list], list, lists);
    if (problem) {
      setProblems((current) => ({ ...current, [list]: problem }));
      return;
    }
    setLists((current) => ({ ...current, [list]: [...current[list], normalizeAddress(drafts[list])] }));
    setDrafts((current) => ({ ...current, [list]: '' }));
    setProblems((current) => ({ ...current, [list]: undefined }));
  };

  const remove = (list: RecipientList, address: string) => {
    setLists((current) => ({ ...current, [list]: current[list].filter((entry) => entry !== address) }));
    setProblems((current) => ({ ...current, [list]: undefined, other: undefined }));
  };

  const changed = Boolean(saved) && !sameRecipients(lists, { cc: saved?.cc ?? [], bcc: saved?.bcc ?? [] });
  const copies = saved ? saved.cc.length + saved.bcc.length : 0;

  return <Card title="Forward copies" subtitle="CC and BCC on every forward to a PIC" icon={Users}
    actions={saved ? (copies
      ? <StatusPill tone="commit"><span className="tabular-nums">{copies}</span> {copies === 1 ? 'copy' : 'copies'}</StatusPill>
      : <StatusPill>No copies</StatusPill>) : undefined}>
    <div className="flex flex-col gap-4">
      <p className="m-0 text-body leading-relaxed text-muted">
        Every email forward to a PIC is also sent to these addresses, for every category and desk, including
        follow-ups and resent forwards. The PIC the email is addressed to never gets a second copy. The test email
        goes only to the address typed.
      </p>
      <p className="m-0 text-body leading-relaxed text-muted">Not added to misconduct reports.</p>

      {query.isLoading ? <div className="text-body text-muted">Loading…</div>
        : query.isError ? <Alert tone="critical" title="The forward copies could not be loaded">
            {query.error instanceof Error ? query.error.message : String(query.error)}
          </Alert>
        : <>
            {(['cc', 'bcc'] as const).map((list) => <AddressList key={list} id={`forward-copies-${list}`} name={LIST_NAME[list]}
              hint={HINT[list]} max={MAX_FORWARD_RECIPIENTS}
              empty={`No ${LIST_NAME[list]} addresses. Forwards go to the PIC only${list === 'bcc' ? ', with no hidden copy' : ''}.`}
              addresses={lists[list]} draft={drafts[list]} problem={problems[list]}
              canEdit={canEdit} busy={save.isPending}
              onDraft={(value) => {
                setDrafts((current) => ({ ...current, [list]: value }));
                if (problems[list]) setProblems((current) => ({ ...current, [list]: undefined }));
              }}
              onAdd={() => add(list)} onRemove={(address) => remove(list, address)}/>)}

            <p className="m-0 text-small leading-relaxed text-muted">
              Every address here is one more recipient on every forward, and counts toward the daily sending limit
              of the Google Workspace account.
            </p>

            {problems.other && <Alert tone="critical" title="The server refused the lists">{problems.other}</Alert>}

            <div className="flex flex-wrap items-center gap-3">
              {canEdit
                ? <Button variant="commit" disabled={!changed || save.isPending} onClick={() => save.mutate(lists)}>
                    {save.isPending ? 'Saving…' : 'Save copies'}
                  </Button>
                : <Locked>Only a super admin can change the forward copies.</Locked>}
              {saved?.updated_at && <span className="text-caption text-muted tabular-nums">
                Last changed {formatDateTime(saved.updated_at)}{saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}
              </span>}
            </div>
          </>}
    </div>
  </Card>;
}
