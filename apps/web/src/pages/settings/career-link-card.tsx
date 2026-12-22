import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Link2 } from 'lucide-react';
import { Button, Card, Input, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';

type CareerLink = {
  url: string;
  is_default: boolean;
  default_url: string;
  updated_at: string | null;
  updated_by_email: string | null;
};

const HTTPS_URL = /^https:\/\/[^\s/]+\.[^\s]+$/;

/**
 * The link every job applicant is sent. The JOB reply templates carry {career_link} where it
 * goes, so changing it here changes every language at once, with no policy edit and no publish.
 * Changed by SUPER_ADMIN, like testing mode: a wrong link reaches every applicant.
 */
export function CareerLinkCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';

  const query = useQuery({ queryKey: ['career-link'], queryFn: () => api<{ data: CareerLink }>('/settings/career-link') });
  const saved = query.data?.data;
  const [url, setUrl] = useState('');

  // The server is the source of truth; the field starts from whatever it last confirmed.
  useEffect(() => { if (saved) setUrl(saved.url); }, [saved]);

  const save = useMutation({
    mutationFn: (next: string) => api<{ data: CareerLink }>('/settings/career-link', { method: 'POST', body: JSON.stringify({ url: next }) }),
    onSuccess: (result) => {
      client.setQueryData(['career-link'], result);
      toast({ title: 'Career link saved', body: 'The next reply to a job applicant uses this link.' });
    },
    onError: (cause) => toast({ tone: 'error', title: 'Career link not saved', body: cause instanceof Error ? cause.message : String(cause) }),
  });

  const value = url.trim();
  const invalid = value.length > 0 && !HTTPS_URL.test(value);
  const changed = Boolean(saved) && value !== saved?.url;

  return <Card title="Career link" subtitle="Sent with every reply to a job enquiry" icon={Link2}
    actions={saved ? (saved.is_default ? <StatusPill>System default</StatusPill> : <StatusPill tone="commit">Custom</StatusPill>) : undefined}>
    <div className="flex flex-col gap-4">
      <p className="m-0 text-body leading-relaxed text-muted">
        Sent in every reply to a job enquiry, in all three languages. The reply text is set in Category routing,
        where this link is written as <code className="font-mono text-[12px] text-ink">{'{career_link}'}</code>.
      </p>
      <Input label="Career page address" wrapperClassName="max-w-xl" value={url}
        disabled={!canEdit || save.isPending || query.isLoading} placeholder="https://..." onChange={(event) => setUrl(event.target.value)}
        error={invalid ? 'Use a full https:// address, without spaces.' : undefined}
        hint={saved ? `System default: ${saved.default_url}` : undefined}
        suffix={value && HTTPS_URL.test(value) ? <a href={value} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-xs font-medium text-muted hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
          Open <ExternalLink size={13} aria-hidden="true"/>
        </a> : <span aria-hidden="true"/>}/>{/* Always a suffix: switching Input's layout would remount the field mid-typing. */}
      <div className="flex flex-wrap items-center gap-3">
        {canEdit
          ? <Button variant="commit" disabled={!changed || invalid || !value || save.isPending} onClick={() => save.mutate(value)}>
              {save.isPending ? 'Saving…' : 'Save link'}
            </Button>
          : <Locked>Only a super admin can change this link.</Locked>}
        {saved?.updated_at && <span className="text-caption text-muted tabular-nums">
          Last changed {formatDateTime(saved.updated_at)}{saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}
        </span>}
      </div>
    </div>
  </Card>;
}
