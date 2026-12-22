import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button, IconButton } from '../components';
import { download } from '../lib';
import { useToast } from '../toast';

/**
 * Exports one conversation to Excel: a summary sheet and every message in full, with the
 * customer's complete number. The API records who exported it, which is why the toast says so.
 * `compact` renders an icon-only button for table rows and the thread header.
 */
export function ExportConversationButton({ conversationId, compact = false }: { conversationId: string; compact?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const name = await download(`/channels/conversations/${conversationId}/export`, 'conversation.xlsx');
      toast({ title: 'Conversation exported', body: `${name} downloaded. This export is recorded under your name.` });
    } catch (cause) {
      toast({ tone: 'error', title: 'Could not export the conversation', body: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  };

  if (compact) {
    return <IconButton icon={FileSpreadsheet} label={busy ? 'Exporting to Excel' : 'Export to Excel'} variant="ghost" disabled={busy} onClick={() => void run()}/>;
  }
  return <Button variant="outline" size="sm" icon={FileSpreadsheet} disabled={busy} onClick={() => void run()}>
    {busy ? 'Exporting…' : 'Export Excel'}
  </Button>;
}
