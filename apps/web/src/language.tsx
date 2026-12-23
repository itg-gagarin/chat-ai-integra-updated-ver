import { Segmented } from './ui/forms';
import { setUiLanguage, t, uiLanguage } from './i18n/t.ts';

/**
 * EN | ID, for the language of the dashboard itself. The choice stays in this browser, like the
 * theme, and reloads the page. Unsaved work is safe: the page asks before it reloads.
 */
export function LanguageToggle({ className }: { className?: string }) {
  return <Segmented size="sm" label={t('Language of the dashboard')} value={uiLanguage} className={className}
    onChange={(next) => { if (next !== uiLanguage) setUiLanguage(next); }}
    options={[
      { id: 'en', label: <span title="English" lang="en">EN</span> },
      { id: 'id', label: <span title="Bahasa Indonesia" lang="id">ID</span> },
    ]}/>;
}
