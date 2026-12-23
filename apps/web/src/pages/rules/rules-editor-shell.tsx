import { Alert, CountBadge, Tabs } from '../../components';
import type { Category } from '../rules-policy.types';
import { RULES_VIEWS, issuePlace, issuesByView, plainMessage, sectionForIssue, viewForSection, type RulesView } from './rules-state';
import type { RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/**
 * The tab strip under the draft bar, and the list of validation issues above it.
 *
 * Issues surface as counts on the tab that owns them, and each line of the list jumps to its tab
 * (and to the category it names), so "6 issues to fix" leads somewhere instead of sending the
 * reader hunting.
 */
export function RulesTabs({ policy, view, onView }: { policy: RulesPolicy; view: RulesView; onView(next: RulesView): void }) {
  const counts = issuesByView(policy.issues);
  return <Tabs value={view} onChange={onView} tabs={RULES_VIEWS.map((entry) => ({
    id: entry.id,
    label: entry.label,
    badge: counts[entry.id] ? <CountBadge count={counts[entry.id] ?? 0} label={t('{0} to fix', counts[entry.id])} /> : undefined,
  }))} />;
}

export function RulesIssues({ policy, onView, onCategory }: {
  policy: RulesPolicy; onView(next: RulesView): void; onCategory(next: Category): void;
}) {
  const { issues } = policy;
  if (!issues.length) return null;

  const open = (index: number) => {
    const issue = issues[index]!;
    const view = viewForSection(sectionForIssue(issue));
    if (view === 'categories') {
      const named = Object.keys(policy.policy?.categories.definitions ?? {}).find((code) => new RegExp(`(^|\\.)${code}(\\.|$)`).test(issue.path));
      if (named) onCategory(named);
    }
    onView(view);
  };

  return <Alert tone="critical"
    title={t('{0} {1} to fix before publishing', issues.length, issues.length === 1 ? t('thing') : t('things'))}>
    <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
      {issues.slice(0, 6).map((issue, index) => {
        return <li key={index}>
          <button type="button" onClick={() => open(index)}
            className="rounded-xs text-left underline decoration-hairline-strong underline-offset-2 hover:decoration-current focus-visible:shadow-focus focus-visible:outline-none">
            <span className="font-medium text-ink">{issuePlace(issue, Object.keys(policy.policy?.categories.definitions ?? {}))}</span>: {plainMessage(issue.message)}
          </button>
        </li>;
      })}
      {issues.length > 6 && <li>{t('and')}{' '}{issues.length - 6}{' '}{t('more.')}</li>}
    </ul>
  </Alert>;
}
