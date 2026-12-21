import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Id } from '@ft/core';
import { api } from '../api/client';
import { createKinship, createNamer, supportedVariant, VARIANTS } from '../domain/culture';
import { addSelfOp } from '../domain/ops';
import { canPropose, pendingClaimOf, realPersons, viewerPersonOf } from '../domain/roles';
import { t, type MessageKey } from '../i18n';
import { navigate, routePath } from '../router';
import { useSession, type Me } from '../session';
import { safeLocalStorage } from '../sync/storage';
import { AccountMenu } from '../ui/AccountMenu';
import { Link } from '../ui/common';
import { useToast } from '../ui/toast';
import { InvitePanel } from './InvitePanel';
import { PeopleList } from './PeopleList';
import { PersonForm, emptyPerson } from './PersonForm';
import { PersonPanel } from './PersonPanel';
import { ReviewPanel, pendingCounts } from './ReviewPanel';
import { TreeView, type TreeMode } from './TreeView';
import { useTreeSync } from './useTreeSync';

type Tab = 'tree' | 'people' | 'invite' | 'review';

const variantKey = (treeId: string, userId: string) => `ft.variant.${userId}.${treeId}`;

export function TreeScreen({ me, treeId, personId }: { me: Me; treeId: string; personId?: string }) {
  const toast = useToast();
  const { refresh } = useSession();
  const userId = me.user.id;
  const here = routePath({ name: 'tree', treeId, ...(personId ? { personId } : {}) });

  const sync = useTreeSync(treeId, userId, {
    onRejected: (message) => toast.show(t('tree.rejected', { message }), { kind: 'error', ms: 8000 }),
    onSuggested: () => toast.show(t('tree.suggested')),
    onUnauthorized: () => {
      void refresh().then(() => navigate(routePath({ name: 'signin', next: here }), { replace: true }));
    },
    onConnectTrouble: () => {
      // A refused handshake (signed out) looks like any network failure to scripts.
      void api.meOrNull().then((m) => {
        if (m === null) {
          void refresh();
          navigate(routePath({ name: 'signin', next: here }), { replace: true });
        }
      }).catch(() => {});
    },
    onError: (message) => toast.show(message, { kind: 'error' }),
  });
  const { state, status, pending, role, fatal, submit, undo } = sync;

  const [tab, setTab] = useState<Tab>('tree');
  const [mode, setMode] = useState<TreeMode>('family');
  const [focusId, setFocusId] = useState<Id | null>(personId ?? null);
  const [onboarded, setOnboarded] = useState<Id | null>(null);
  const [invitePerson, setInvitePerson] = useState<Id | null>(null);
  const [variantChoice, setVariantChoice] = useState<string | null>(() => safeLocalStorage()?.getItem(variantKey(treeId, userId)) ?? null);

  const variant = supportedVariant(variantChoice ?? state?.settings.defaultVariant);
  const setVariant = useCallback(
    (v: string) => {
      setVariantChoice(v);
      try {
        safeLocalStorage()?.setItem(variantKey(treeId, userId), v);
      } catch {
        // Not remembered.
      }
    },
    [treeId, userId],
  );

  const viewerPersonId = state ? viewerPersonOf(state, userId, sync.welcomePersonId) : null;
  const namer = useMemo(() => (state ? createNamer(state, variant) : () => ''), [state, variant]);
  const kinship = useMemo(() => (state ? createKinship(state, viewerPersonId, variant, userId) : () => null), [state, viewerPersonId, variant, userId]);
  const people = useMemo(() => (state ? realPersons(state) : []), [state]);

  const selectedId = personId && state?.persons[personId] && state.persons[personId].deletedAt === undefined ? personId : null;
  const rootId: Id | null = (() => {
    if (!state) return null;
    for (const c of [focusId, selectedId, viewerPersonId]) if (c && state.persons[c] && state.persons[c].deletedAt === undefined) return c;
    return people.slice().sort((a, b) => (state.persons[a]?.createdAt ?? 0) - (state.persons[b]?.createdAt ?? 0))[0] ?? null;
  })();

  useEffect(() => {
    if (personId) setFocusId(personId);
  }, [personId]);

  const select = useCallback(
    (id: Id) => {
      setFocusId(id);
      setTab('tree');
      navigate(routePath({ name: 'tree', treeId, personId: id }), { replace: !!personId });
    },
    [treeId, personId],
  );
  const closePanel = useCallback(() => {
    setOnboarded(null);
    navigate(routePath({ name: 'tree', treeId }), { replace: true });
  }, [treeId]);

  const treeName = state?.settings.name ?? me.trees.find((x) => x.id === treeId)?.name ?? '';
  const reviewCount = state ? pendingCounts(state, userId, role) : 0;
  const claim = state ? pendingClaimOf(state, userId) : null;

  useEffect(() => {
    document.title = treeName ? `${treeName} · ${t('app.name')}` : t('app.name');
  }, [treeName]);

  if (fatal) {
    return (
      <div className="center-page">
        <p>{fatal === 'not-found' || fatal === 'forbidden' ? t('tree.noAccess') : t('common.error')}</p>
        <Link to="/" className="button">
          {t('notFound.home')}
        </Link>
      </div>
    );
  }

  const tabs: Tab[] = ['tree', 'people', 'invite', 'review'];

  return (
    <div className="tree-page">
      <header className="topbar">
        <Link to="/" className="icon-button back" >
          <span aria-hidden="true">‹</span>
          <span className="sr-only">{t('common.back')}</span>
        </Link>
        <h1 className="topbar-title">{treeName}</h1>
        <span className={`status status-${status}`} role="status" title={pending ? t('tree.status.pending', { n: pending }) : undefined}>
          <span className="status-dot" aria-hidden="true" />
          <span className="status-text">{t(`tree.status.${status}` as MessageKey)}</span>
          {pending > 0 && <span className="status-pending">{pending}</span>}
        </span>
        <AccountMenu me={me} />
      </header>
      <nav className="tabs" aria-label={treeName}>
        {tabs.map((x) => (
          <button key={x} type="button" className={tab === x ? 'tab tab-on' : 'tab'} aria-current={tab === x ? 'page' : undefined} onClick={() => setTab(x)}>
            {t(`tree.tabs.${x}` as MessageKey)}
            {x === 'review' && reviewCount > 0 && <span className="badge">{reviewCount}</span>}
          </button>
        ))}
      </nav>

      <main className="tree-main">
        {!state ? (
          <div className="center-page" aria-busy="true">
            {t('tree.loading')}
          </div>
        ) : tab === 'tree' ? (
          people.length === 0 && !viewerPersonId ? (
            <Onboarding
              canAdd={canPropose(role)}
              onSubmit={(input) => {
                if (!role) return;
                const r = addSelfOp({ state, userId, now: Date.now() }, { ...input }, role);
                if (submit(r.op)) {
                  setOnboarded(r.personId);
                  select(r.personId);
                }
              }}
            />
          ) : (
            <>
              {!viewerPersonId && !claim && <p className="banner banner-inline">{t('tree.claimHint')}</p>}
              {claim && <p className="banner banner-inline">{t('person.claimSent')}</p>}
              <div className="tree-toolbar">
                <div className="segmented small" role="radiogroup" aria-label={t('tree.tabs.tree')}>
                  {(['family', 'ancestors', 'descendants'] as TreeMode[]).map((m) => (
                    <label key={m} className={mode === m ? 'seg seg-on' : 'seg'}>
                      <input type="radio" name="tree-mode" checked={mode === m} onChange={() => setMode(m)} />
                      {t(`tree.view.${m}` as MessageKey)}
                    </label>
                  ))}
                </div>
                <select aria-label={t('person.callIn')} className="small-select" value={variant} onChange={(e) => setVariant(e.target.value)}>
                  {VARIANTS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.short}
                    </option>
                  ))}
                </select>
              </div>
              {rootId ? (
                <TreeView
                  state={state}
                  rootId={rootId}
                  mode={mode}
                  namer={namer}
                  kinship={kinship}
                  selectedId={selectedId}
                  viewerPersonId={viewerPersonId}
                  onSelect={select}
                  panelOpen={!!selectedId}
                />
              ) : (
                <p className="content muted">{t('tree.empty')}</p>
              )}
            </>
          )
        ) : tab === 'people' ? (
          <PeopleList state={state} variant={variant} namer={namer} kinship={kinship} viewerPersonId={viewerPersonId} onSelect={select} />
        ) : tab === 'invite' ? (
          <InvitePanel treeId={treeId} treeName={treeName} state={state} role={role} namer={namer} presetPersonId={invitePerson} />
        ) : (
          <ReviewPanel state={state} userId={userId} role={role} namer={namer} submit={submit} onSelect={select} />
        )}
      </main>

      {state && selectedId && tab === 'tree' && (
        <PersonPanel
          key={selectedId}
          state={state}
          personId={selectedId}
          userId={userId}
          role={role}
          viewerPersonId={viewerPersonId}
          hasPendingClaim={!!claim}
          variant={variant}
          onVariant={setVariant}
          namer={namer}
          submit={submit}
          undo={undo}
          onClose={closePanel}
          onSelect={select}
          onInvite={(pid) => {
            setInvitePerson(pid);
            setTab('invite');
          }}
          onboarding={onboarded === selectedId}
        />
      )}
    </div>
  );
}

function Onboarding({ canAdd, onSubmit }: { canAdd: boolean; onSubmit(input: ReturnType<typeof emptyPerson>): void }) {
  return (
    <div className="content narrow">
      <div className="card stack">
        <h2>{t('onboard.title')}</h2>
        <p className="muted">{t('onboard.intro')}</p>
        {canAdd && <PersonForm initial={emptyPerson('unknown', 'living')} submitLabel={t('common.save')} onSubmit={onSubmit} onCancel={() => navigate('/')} />}
      </div>
    </div>
  );
}
