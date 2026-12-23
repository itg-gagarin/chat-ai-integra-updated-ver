import { Link } from 'react-router-dom';
import { Alert, StatusPill } from '../../components';
import type { RulesPolicy } from './use-rules-policy';

/**
 * The two things about the live policy worth interrupting for: a published version the runtime
 * could not compile (so it is running on the built-in rules), destinations that would receive
 * messages with nobody on them, and categories that answer without telling anyone.
 *
 * The old landing summary (version tiles, a category count, task cards) is gone: the draft bar
 * now says what is live and what is being edited, and the tabs are the task list.
 */
export function RulesNotices({ policy }: { policy: RulesPolicy }) {
  const { stats } = policy;
  if (!stats) return null;
  const unstaffed = stats.unstaffedDestinations;
  if (!stats.degradedReason && !unstaffed.length && !stats.replyWithoutForward.length) return null;

  return <div className="flex flex-col gap-3">
    {stats.degradedReason && <Alert tone="critical" title="The live version cannot run, so the built-in rules are used">{stats.degradedReason}</Alert>}
    {unstaffed.length > 0 && <Alert tone="warning"
      action={<Link to="/settings?tab=pic" className="font-medium text-ink underline">Add PICs</Link>}
      title={<span title={unstaffed.map((destination) => destination.label).join(', ')}>
        {unstaffed.length === 1 ? `${unstaffed[0]!.label} has no PIC` : `${unstaffed.length} teams have no PIC`}
      </span>} />}
    {stats.replyWithoutForward.length > 0 && <Alert tone="warning"
      title={`${stats.replyWithoutForward.join(', ')}: answered, but no PIC is told`} />}
  </div>;
}

/** The one place the raw source metadata still appears, reached from Advanced. */
export function TechnicalSources({ policy }: { policy: RulesPolicy }) {
  const { sources, overview } = policy;
  if (!overview) return null;
  return <div className="flex flex-col gap-3">
    <div className="grid gap-2 sm:grid-cols-2">
      {sources.map((source) => <div key={source.source_file} className="rounded-md border border-hairline p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-body font-medium text-ink">{source.source_file}</span>
          <StatusPill tone={source.valid ? 'emerald' : 'red'}>{source.valid ? 'Valid' : 'Not valid'}</StatusPill>
        </div>
        <div className="mt-1 text-small text-muted">{source.kind}{source.rule_count ? ` · ${source.rule_count} ${source.rule_count === 1 ? 'rule' : 'rules'}` : ''}</div>
        <code className="mt-1.5 block truncate font-mono text-[11px] text-muted">{source.source_hash.slice(0, 16)}</code>
      </div>)}
    </div>
    <dl className="m-0 grid gap-2 sm:grid-cols-2">
      <div className="rounded-md border border-hairline p-3">
        <dt className="text-label text-muted">Live rules source</dt>
        <dd className="m-0 mt-1 text-body font-medium text-ink">{overview.active.source === 'DATABASE' ? `Database · v${overview.active.version}` : 'Built-in YAML files'}</dd>
      </div>
      <div className="rounded-md border border-hairline p-3">
        <dt className="text-label text-muted">Rules fingerprint</dt>
        <dd className="m-0 mt-1 truncate font-mono text-[11px] text-muted">{overview.active.document_hash?.slice(0, 24) ?? '—'}</dd>
      </div>
    </dl>
  </div>;
}
