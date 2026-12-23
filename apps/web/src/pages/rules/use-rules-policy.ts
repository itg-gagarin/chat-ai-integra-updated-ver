import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth';
import { isLimited } from '../../departments';
import { ApiError, api } from '../../lib';
import type {
  AdminRole, AuditEntry, EditablePolicy, PolicyOverview, ValidationIssue, VersionDetail,
} from '../rules-policy.types';
import {
  capabilitiesFor, issuesBySection, overviewStats, unsavedChangesFor, withoutBlankLines, workflowStateFor,
  type DestinationSummary, type EditorSection,
} from './rules-state';
import { t } from '../../i18n/t.ts';

export type Source = { source_file: string; source_hash: string; kind: string; rule_count: number; valid: boolean };
export type Pic = {
  id: string; category: string; routing_key: string; name: string;
  wa_number: string; email?: string | null; priority: number; active: boolean; usable: boolean;
};
/** One entry of a desk's delivery chain, cheapest priority first, as the server resolves it. */
export type PicChainEntry = {
  id?: string; name: string; wa_number: string; email?: string | null; priority: number; active: boolean;
  source: 'database' | 'rule';
};
export type PicResponse = {
  data: Pic[]; destinations: DestinationSummary[];
  /** The live delivery chain per message category, from the PIC registry. */
  routing: Record<string, PicChainEntry[] | undefined>;
};

const asMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** A rejected save names the fields that broke an invariant; keep them for the form to render. */
const asIssues = (cause: unknown): ValidationIssue[] =>
  (cause instanceof ApiError ? (cause.body as { issues?: ValidationIssue[] })?.issues : undefined) ?? [];

/**
 * The one owner of policy state for the whole Rules page.
 *
 * Every editor section receives `policy` and `update` from here rather than holding a copy, so
 * there is a single answer to "what is the draft?", "is it dirty?", and "what did the server
 * complain about?". Splitting the page into components deliberately did not split its state.
 *
 * API paths, query keys and mutation semantics are unchanged from the previous single-file page —
 * this is a move, not a rewrite of the data layer.
 */
export function useRulesPolicy() {
  const { user } = useAuth();
  const role = user?.role as AdminRole | undefined;
  const client = useQueryClient();

  const overviewQuery = useQuery({ queryKey: ['rule-policy'], queryFn: () => api<PolicyOverview>('/rules/policy') });
  const sourcesQuery = useQuery({ queryKey: ['rule-sources'], queryFn: () => api<{ data: Source[] }>('/rules/sources') });
  const picQuery = useQuery({ queryKey: ['pic'], queryFn: () => api<PicResponse>('/pic') });

  const overview = overviewQuery.data;
  const draft = overview?.draft ?? null;

  // The draft's own values once one exists, the live policy otherwise (read-only preview).
  const versionQuery = useQuery({
    enabled: Boolean(draft),
    queryKey: ['rule-policy-version', draft?.version],
    queryFn: () => api<{ data: VersionDetail }>(`/rules/policy/versions/${draft!.version}`),
  });

  const [local, setLocal] = useState<EditablePolicy | null>(null);
  const [note, setNote] = useState('');
  // The last note value the server acknowledged. A saved note stays in the box, so without this
  // the note would read as permanently unsaved and prompt on every navigation.
  const [sentNote, setSentNote] = useState('');
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [valid, setValid] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const server = versionQuery.data?.data.editable ?? overview?.editable ?? null;
  const policy = local ?? server;
  const dirty = local !== null;

  /** Everything that would be lost by leaving — policy edits and an un-sent draft note alike. */
  const unsaved = useMemo(
    () => unsavedChangesFor({ policyDirty: dirty, note, sentNote }),
    [dirty, note, sentNote],
  );

  // Covers reload and closing the tab. In-app route changes never fire `beforeunload`, so they are
  // handled separately by the router blocker in `useUnsavedChangesBlocker`.
  useEffect(() => {
    if (!unsaved.dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved.dirty]);

  const refresh = useCallback(() => Promise.all([
    client.invalidateQueries({ queryKey: ['rule-policy'] }),
    client.invalidateQueries({ queryKey: ['rule-policy-version'] }),
    client.invalidateQueries({ queryKey: ['rule-sources'] }),
    client.invalidateQueries({ queryKey: ['rules'] }),
    client.invalidateQueries({ queryKey: ['rule-policy-audit'] }),
    client.invalidateQueries({ queryKey: ['pic'] }),
    client.invalidateQueries({ queryKey: ['categories'] }),
    client.invalidateQueries({ queryKey: ['label-options'] }),
  ]), [client]);

  const settle = useCallback((cause: unknown) => {
    setOk(''); setError(asMessage(cause));
    const named = asIssues(cause);
    if (named.length) { setIssues(named); setValid(false); }
  }, []);

  /** Any edit invalidates the last check: the thing that was checked is no longer what is here. */
  const update = useCallback((recipe: (next: EditablePolicy) => void) => {
    setLocal((previous) => {
      const base = previous ?? policy;
      if (!base) return previous;
      const next = structuredClone(base);
      recipe(next);
      return next;
    });
    setOk(''); setValid(null);
  }, [policy]);

  const createDraft = useMutation({
    mutationFn: (options: { fromYaml?: boolean } = {}) => api<{ data: VersionDetail }>('/rules/policy/drafts', {
      method: 'POST', body: JSON.stringify({ note, from_yaml: options.fromYaml || undefined }),
    }),
    onSuccess: async (_result, options) => {
      setLocal(null); setIssues([]); setValid(null); setError(''); setSentNote(note);
      setOk(options?.fromYaml
        // Worth spelling out: seeding from the files REPLACES whatever was typed in the dashboard,
        // and that is the whole point of the button.
        ? t('Draft created from the rule files.')
        : t('Draft created. Nothing changes for customers until you publish.'));
      await refresh();
    },
    onError: settle,
  });

  const save = useMutation({
    mutationFn: () => api<{ data: VersionDetail }>(`/rules/policy/versions/${draft!.version}/save`, {
      method: 'POST', body: JSON.stringify({ note: note || undefined, policy: withoutBlankLines(policy), updated_at: versionQuery.data?.data.updated_at }),
    }),
    onSuccess: async (result) => {
      // Seed the cache with what the server stored, so clearing the local edit does not fall back
      // to the pre-save copy while the refetch is still in flight.
      client.setQueryData(['rule-policy-version', result.data.version], result);
      setLocal(null); setIssues(result.data.validation.issues); setValid(result.data.validation.valid); setError(''); setSentNote(note);
      setOk(t('Draft v{0} saved.', result.data.version));
      await refresh();
    },
    onError: settle,
  });

  const validate = useMutation({
    mutationFn: () => api<{ data: { valid: boolean; issues: ValidationIssue[] } }>(`/rules/policy/versions/${draft!.version}/validate`, { method: 'POST', body: '{}' }),
    onSuccess: (result) => {
      setIssues(result.data.issues); setValid(result.data.valid); setError('');
      setOk(result.data.valid ? t('Check passed. Ready to publish.') : '');
    },
    onError: settle,
  });

  const publish = useMutation({
    mutationFn: () => api(`/rules/policy/versions/${draft!.version}/publish`, { method: 'POST', body: JSON.stringify({ note: note || undefined }) }),
    onSuccess: async () => {
      setLocal(null); setNote(''); setSentNote(''); setIssues([]); setValid(null); setError('');
      setOk(t('Published. New messages use this version.'));
      await refresh();
    },
    onError: settle,
  });

  const discard = useMutation({
    mutationFn: () => api(`/rules/policy/versions/${draft!.version}/discard`, { method: 'POST', body: '{}' }),
    onSuccess: async () => {
      setLocal(null); setIssues([]); setValid(null); setNote(''); setSentNote(''); setError('');
      setOk(t('Draft discarded. The live version is unchanged.'));
      await refresh();
    },
    onError: settle,
  });

  const limited = isLimited(user);
  const capabilities = useMemo(() => capabilitiesFor(role, limited), [role, limited]);
  const workflow = useMemo(
    () => workflowStateFor({ capabilities, hasDraft: Boolean(draft), dirty, valid }),
    [capabilities, draft, dirty, valid],
  );

  /** How many usable PICs each destination has, keyed by routing key. */
  const staffing = useMemo(() => Object.fromEntries(
    (picQuery.data?.destinations ?? []).map((destination) => [destination.routing_key, destination.usable_pic_count]),
  ) as Record<string, number>, [picQuery.data]);

  const stats = useMemo(
    () => (overview ? overviewStats(overview, picQuery.data?.destinations ?? [], policy ?? overview.editable) : null),
    [overview, picQuery.data, policy],
  );

  const busy = save.isPending || validate.isPending || publish.isPending || discard.isPending || createDraft.isPending;

  return {
    role, capabilities, workflow, stats, staffing,
    overview, policy, draft, dirty, unsaved, note, setNote, issues, valid, error, ok, busy,
    issueCounts: issuesBySection(issues) as Partial<Record<EditorSection, number>>,
    sources: sourcesQuery.data?.data ?? [],
    pic: picQuery.data ?? null,
    destinations: picQuery.data?.destinations ?? [],
    loading: overviewQuery.isLoading,
    loadError: overviewQuery.isError ? asMessage(overviewQuery.error) : null,
    update,
    clearFeedback: () => { setError(''); setOk(''); },
    actions: { createDraft, save, validate, publish, discard },
    refresh,
  };
}

export type RulesPolicy = ReturnType<typeof useRulesPolicy>;
/** What one category's cards need. The rules page and a department's own page both supply it. */
export type CategoryState = Pick<RulesPolicy, 'policy' | 'update' | 'capabilities' | 'issues'> & {
  /** Whether there is something to edit. */
  draft: unknown;
  overview?: { editable: EditablePolicy } | null;
};
export type { AuditEntry };
