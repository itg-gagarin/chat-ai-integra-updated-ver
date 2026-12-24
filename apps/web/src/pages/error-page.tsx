import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { Button, ButtonLink } from '../components';
import { t } from '../i18n/t.ts';

/** An address that does not exist, inside the shell; or, as the router's error page, a screen that broke. */
export function NotFound() {
  return <Message title={t('This page does not exist')} body={t('The address may be old or mistyped.')}/>;
}

export function ErrorPage() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <main className="grid min-h-screen place-items-center bg-page"><NotFound/></main>;
  return <main className="grid min-h-screen place-items-center bg-page">
    <Message title={t('This page stopped working')} body={error instanceof Error ? error.message : undefined} reload/>
  </main>;
}

function Message({ title, body, reload }: { title: string; body?: string; reload?: boolean }) {
  return <div className="flex max-w-md flex-col items-start gap-2 p-6">
    <h2 className="m-0 text-h2 text-ink">{title}</h2>
    {body && <p className="m-0 text-body text-muted">{body}</p>}
    <div className="mt-3 flex gap-2">
      {reload && <Button onClick={() => window.location.reload()}>{t('Reload')}</Button>}
      <ButtonLink to="/" variant="outline">{t('Go to Overview')}</ButtonLink>
    </div>
  </div>;
}
