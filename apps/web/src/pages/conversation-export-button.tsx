import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button, IconButton } from '../components';
import { download } from '../lib';
import { useToast } from '../toast';
import { t } from '../i18n/t.ts';

/**
 * Exports one conversation to Excel: a summary sheet and every message in full, with the
 * customer's complete number. The API records who exported it, which is why the toast says so.
 */
export function useConversationExport() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async (conversationId: string) => {
    setBusy(true);
    try {
      const name = await download(`/channels/conversations/${conversationId}/export`, 'conversation.xlsx');
      toast({ title: t('Conversation exported'), body: t('{0} downloaded. This export is recorded under your name.', name) });
    } catch (cause) {
      toast({ tone: 'error', title: t('Could not export the conversation'), body: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** `compact` renders an icon-only button for the thread header. */
export function ExportConversationButton({ conversationId, compact = false }: { conversationId: string; compact?: boolean }) {
  const { busy, run } = useConversationExport();

  if (compact) {
    return <IconButton icon={FileSpreadsheet} label={busy ? t('Exporting to Excel') : t('Export to Excel')} variant="ghost" disabled={busy} onClick={() => void run(conversationId)}/>;
  }
  return <Button variant="outline" size="sm" icon={FileSpreadsheet} disabled={busy} onClick={() => void run(conversationId)}>
    {busy ? t('Exporting…') : t('Export Excel')}
  </Button>;
}
