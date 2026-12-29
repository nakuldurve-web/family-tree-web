import { useEffect } from 'react';
import { navigate, parseRoute, routePath, useLocationKey } from './router';
import { SessionProvider, useSession } from './session';
import { ToastProvider } from './ui/toast';
import { SignInScreen } from './screens/SignIn';
import { HomeScreen } from './screens/Home';
import { JoinScreen } from './screens/Join';
import { HelpScreen } from './help/HelpScreen';
import { TreeScreen } from './tree/TreeScreen';
import { t, useLocale } from './i18n';
import { errorText } from './ui/errors';

export function App() {
  return (
    <SessionProvider>
      <ToastProvider>
        <Routes />
      </ToastProvider>
    </SessionProvider>
  );
}

function Routes() {
  const key = useLocationKey();
  const locale = useLocale(); // Everything below is drawn again when the language changes.
  const { me, loadError, refresh } = useSession();
  const q = key.indexOf('?');
  const route = parseRoute(q >= 0 ? key.slice(0, q) : key, q >= 0 ? key.slice(q) : '');

  const needsSession = route.name === 'tree' || (route.name === 'home' && !route.signinError && !route.usedInvite);
  useEffect(() => {
    if (me === null && needsSession && !loadError) navigate(routePath({ name: 'signin', next: route.name === 'home' ? '/' : key }), { replace: true });
  }, [me, needsSession, loadError, key, route.name]);

  if (me === undefined) return <div className="center-page" aria-busy="true">{t('common.loading')}</div>;
  if (me === null && loadError && needsSession) {
    return (
      <div className="center-page">
        <p>{errorText(loadError)}</p>
        <button type="button" className="button" onClick={() => void refresh()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  switch (route.name) {
    case 'signin':
      return <SignInScreen next={route.next} />;
    case 'home':
      // After an old invitation: whoever joined with it goes on to their tree once signed in.
      if (!me && route.usedInvite) return <SignInScreen next={routePath({ name: 'join', code: route.usedInvite })} usedInvite />;
      if (!me) return <SignInScreen next="/" {...(route.signinError ? { signinError: route.signinError } : {})} />;
      return <HomeScreen me={me} usedInvite={!!route.usedInvite} {...(route.signinError ? { signinError: route.signinError } : {})} />;
    case 'join':
      return <JoinScreen code={route.code} me={me} />;
    case 'help':
      return <HelpScreen me={me} />;
    case 'tree':
      if (!me) return null;
      return <TreeScreen key={`${route.treeId} ${locale}`} me={me} treeId={route.treeId} {...(route.personId ? { personId: route.personId } : {})} />;
    case 'not-found':
      return (
        <div className="center-page">
          <h1>{t('notFound.title')}</h1>
          <a
            className="button"
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
          >
            {t('notFound.home')}
          </a>
        </div>
      );
  }
}
