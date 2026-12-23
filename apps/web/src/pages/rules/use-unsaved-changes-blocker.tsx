import { useCallback, useEffect, useRef } from 'react';
import { useBlocker } from 'react-router-dom';
import { ConfirmDialog } from '../../components';
import { shouldBlockNavigation, unsavedChangesMessage, type UnsavedChanges } from './rules-state';
import { t } from '../../i18n/t.ts';

/**
 * Stops an in-app navigation from throwing away unsaved rule edits.
 *
 * `beforeunload` only covers reload and closing the tab; clicking "Settings" in the sidebar is a
 * client-side route change the browser never hears about, so it needs the router's own blocker.
 * The two protections are complementary and both stay.
 *
 * In-page movement between the views (Categories, Simulate, History and the rest) and between
 * categories is component state rather than routing, so it never reaches the blocker and never prompts.
 */
export function useUnsavedChangesBlocker(unsaved: UnsavedChanges) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    shouldBlockNavigation({
      dirty: unsaved.dirty,
      currentPathname: currentLocation.pathname,
      nextPathname: nextLocation.pathname,
    }));

  // A blocker left in `blocked` state after the page unmounts would keep the router wedged. The
  // ref keeps the cleanup on unmount only — depending on `blocker` directly would run the cleanup
  // on every re-render and silently dismiss the dialog the moment it appeared.
  const latest = useRef(blocker);
  latest.current = blocker;
  useEffect(() => () => {
    if (latest.current.state === 'blocked') latest.current.reset?.();
  }, []);

  const stay = useCallback(() => blocker.reset?.(), [blocker]);
  const leave = useCallback(() => blocker.proceed?.(), [blocker]);

  return { blocked: blocker.state === 'blocked', stay, leave, reasons: unsaved.reasons };
}

/**
 * The dialog itself. Rendered by the Rules page so it sits inside the page that owns the state.
 */
export function UnsavedChangesDialog({ blocked, reasons, stay, leave }: {
  blocked: boolean;
  reasons: UnsavedChanges['reasons'];
  stay(): void;
  leave(): void;
}) {
  if (!blocked) return null;
  return <ConfirmDialog
    title={t('Leave without saving?')}
    body={<>
      {unsavedChangesMessage(reasons)}{' '}{t('If you leave this page now, those changes are')}{' '}<strong>{t('lost')}</strong>{' '}{t('and the live version stays as it was. Choose')}{' '}<strong>{t('Stay on this page')}</strong>{' '}{t('to go back and save the draft.')}</>}
    confirmLabel={t('Discard changes and leave')}
    cancelLabel={t('Stay on this page')}
    tone="danger"
    onConfirm={leave}
    onCancel={stay}
  />;
}
