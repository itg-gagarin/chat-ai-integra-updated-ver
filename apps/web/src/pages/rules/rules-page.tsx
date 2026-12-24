import { useState } from 'react';
import { Alert, Button, Locked } from '../../components';
import { useFullBleed } from '../../shell';
import type { Category, Language } from '../rules-policy.types';
import type { RulesView } from './rules-state';
import { RulesAdvanced } from './rules-advanced';
import { RulesCategoryView } from './rules-category-editor';
import { RulesDraftBar } from './rules-draft-bar';
import { RulesIssues, RulesTabs } from './rules-editor-shell';
import { RulesHistory } from './rules-history';
import { RulesIntakeEditor } from './rules-intake-editor';
import { RulesNotices } from './rules-overview';
import { RulesProductEditor } from './rules-product-editor';
import { RulesSimulator } from './rules-simulator';
import { UnsavedChangesDialog, useUnsavedChangesBlocker } from './use-unsaved-changes-blocker';
import { useRulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/**
 * Category routing: a draft bar that stays under the top bar, then tabs — Categories (the
 * mockup's list of categories with their examples, auto-reply and PIC chain), Product routing,
 * Sales intake, Advanced, Simulate and History.
 *
 * The page lays itself out edge to edge (`useFullBleed`) so the draft bar can span the width as in
 * the mockup; the content below keeps the shell's usual 24px padding and 1400px width.
 *
 * All policy state lives in `useRulesPolicy` and is passed down; no child holds its own copy.
 */
export function RulesPage() {
  useFullBleed();
  const policy = useRulesPolicy();
  const [view, setView] = useState<RulesView>('categories');
  const [editorView, setEditorView] = useState<RulesView>('categories');
  const [category, setCategory] = useState<Category>('SALES');
  const [language, setLanguage] = useState<Language>('id');
  // View and category changes are local state, so they never reach this blocker; only a real
  // route change (a sidebar link, Back/Forward) does.
  const leaving = useUnsavedChangesBlocker(policy.unsaved);

  const show = (next: RulesView) => {
    if (next !== 'test' && next !== 'history') setEditorView(next);
    setView(next);
  };
  const outsideEditor = view === 'test' || view === 'history';

  return <div className="min-w-0">
    {policy.overview && <RulesDraftBar policy={policy} />}

    <div className="flex mx-auto w-full max-w-[1600px] flex-col gap-6 p-4 sm:p-6">
      {policy.loading && <div className="py-10 text-center text-body text-muted">{t('Loading the rules…')}</div>}
      {policy.loadError && <Alert tone="critical" title={t('Could not load the rules')}>{policy.loadError}</Alert>}

      {policy.overview && <>
        <RulesNotices policy={policy} />

        {!policy.capabilities.edit && <Locked>{t('Only a super admin or rule editor can change the rules.')}</Locked>}

        <RulesIssues policy={policy} onView={show} onCategory={setCategory} />

        {/* Simulate and History run against what the server has, so unsaved edits are easy to
            walk away from — and easy to forget they are not part of the test. */}
        {policy.dirty && outsideEditor && <Alert tone="warning" title={t('You have unsaved changes')}
          action={<Button variant="outline" size="sm" onClick={() => show(editorView)}>{t('Back to the editor')}</Button>}>{t('Simulate uses the last saved draft.')}</Alert>}

        <RulesTabs policy={policy} view={view} onView={show} />

        {view === 'categories' && <RulesCategoryView state={policy} category={category} onCategory={setCategory}
          language={language} onLanguage={setLanguage} onProductRouting={() => show('product')} onIntake={() => show('intake')} />}
        {view === 'product' && <RulesProductEditor policy={policy} />}
        {view === 'intake' && <RulesIntakeEditor policy={policy} />}
        {view === 'advanced' && <RulesAdvanced policy={policy} />}
        {view === 'test' && <RulesSimulator policy={policy} />}
        {view === 'history' && <RulesHistory policy={policy} />}
      </>}
    </div>

    <UnsavedChangesDialog blocked={leaving.blocked} reasons={leaving.reasons}
      stay={leaving.stay} leave={leaving.leave} />
  </div>;
}
