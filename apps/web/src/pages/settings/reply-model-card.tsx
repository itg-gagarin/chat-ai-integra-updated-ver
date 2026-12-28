import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Locked, Select, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { shortModelName } from '../model-usage';
import { t } from '../../i18n/t.ts';

interface ReplyModels {
  server_model: string | null;
  options: string[];
  channels: Array<{ channel: 'whatsapp' | 'email'; model: string | null; last_used: { model: string; at: string } | null }>;
}

const KEY = ['reply-models'];
/** "claude-sonnet-5-6" → "Claude Sonnet 5.6". */
const modelName = (id: string) => {
  const [, family = '', ...version] = shortModelName(id).split('-');
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.join('.')}`;
};

/** The model that writes the replies on one channel, and the one the last reply was really written with. */
export function ReplyModelCard({ channel }: { channel: 'whatsapp' | 'email' }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';
  const query = useQuery({ queryKey: KEY, queryFn: () => api<{ data: ReplyModels }>('/settings/reply-models') });
  const saved = query.data?.data.channels.find((entry) => entry.channel === channel);
  const server = query.data?.data.server_model;
  const [draft, setDraft] = useState<string | null>(null);
  const current = saved?.model ?? '';
  const value = draft ?? current;

  const save = useMutation({
    mutationFn: () => api<{ data: ReplyModels }>('/settings/reply-models', { method: 'POST', body: JSON.stringify({ channel, model: value || null }) }),
    onSuccess: (result) => {
      client.setQueryData(KEY, result);
      setDraft(null);
      toast({ title: t('AI model saved'), body: t('The next reply uses it.') });
    },
    onError: (cause) => toast({ tone: 'error', title: t('AI model not saved'), body: cause instanceof Error ? cause.message : String(cause) }),
  });

  return <Card title={t('AI model')} subtitle={channel === 'email' ? t('Writes the email replies') : t('Writes the WhatsApp replies')}>
    <div className="flex flex-col gap-4">
      <Select label={t('Model')} wrapperClassName="max-w-sm" value={value} disabled={!canEdit || !saved || save.isPending}
        error={query.isError ? t('The AI model could not be loaded.') : undefined}
        hint={saved?.last_used ? t('Last reply: {0}, {1}', modelName(saved.last_used.model), formatDateTime(saved.last_used.at)) : saved ? t('No reply yet.') : undefined}
        options={[{ value: '', label: server ? t('Server default ({0})', modelName(server)) : t('Server default') },
          ...(query.data?.data.options ?? []).map((id) => ({ value: id, label: modelName(id) }))]}
        onChange={(event) => setDraft(event.target.value)}/>
      {canEdit
        ? <div><Button variant="commit" disabled={!saved || value === current || save.isPending} onClick={() => save.mutate()}>{save.isPending ? t('Saving…') : t('Save model')}</Button></div>
        : <Locked>{t('Only a super admin can change this.')}</Locked>}
    </div>
  </Card>;
}
