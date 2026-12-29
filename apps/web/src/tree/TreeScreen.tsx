import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { Id } from '@ft/core';
import { api, ApiError } from '../api/client';
import { createBirthNamer, createCalls, createNamer, supportedVariant, variantOfLocale } from '../domain/culture';
import { addSelfOp, importOrderOp } from '../domain/ops';
import { nameFromAccount } from '../domain/profile';
import { canEditOthers, canPropose, isAdmin, pendingClaimOf, realPersons, viewerPersonOf } from '../domain/roles';
import { getLocale, localMessage, num, t, type MessageKey } from '../i18n';
import { navigate, routePath } from '../router';
import { useSession, type Me } from '../session';
import { safeLocalStorage } from '../sync/storage';
import { AccountMenu } from '../ui/AccountMenu';
import { LanguageButton } from '../ui/LanguageButton';
import { Link, Modal } from '../ui/common';
import { Icon, type IconName } from '../ui/Icon';
import { errorText } from '../ui/errors';
import { useToast } from '../ui/toast';
import { AlbumStrip } from './AlbumStrip';
import { AskAdmin } from './AskAdmin';
import type { AdminMessage } from '@ft/api-contract';
import { InvitePanel } from './InvitePanel';
import { PeopleList } from './PeopleList';
import { PersonForm, emptyPerson } from './PersonForm';
import { PersonPanel } from './PersonPanel';
import type { TidyCounts, TidySection } from '../domain/tidy';
import { ReviewPanel, pendingCounts } from './ReviewPanel';
import { forgetExplorerPrefs, TreeExplorer } from './TreeExplorer';
import { useTreeSync } from './useTreeSync';
import { importBlocker, type ImportBlocker } from '../import/eligibility';
import type { ExternalPhoto } from '@ft/import-export/portable';
import type { BackupPhoto } from '../backup/format';
import { TemplateLink } from '../import/TemplateLink';
import { profilePhotoMap } from '../domain/photos';

type Tab = 'tree' | 'people' | 'invite' | 'review';
const TAB_ICONS: Record<Tab, [IconName, IconName]> = {
  tree: ['tree', 'treeFill'],
  people: ['people', 'peopleFill'],
  invite: ['invite', 'inviteFill'],
  review: ['review', 'reviewFill'],
};

/** Loaded when first opened: the import flow is rare and stays out of the main bundle. */
const ImportDialog = lazy(() => import('../import/ImportDialog').then((m) => ({ default: m.ImportDialog })));
/** Loaded when first opened, like the import. */
const CopyPhotos = lazy(() => import('../media/CopyPhotos').then((m) => ({ default: m.CopyPhotos })));
const TreeNotes = lazy(() => import('./TreeNotes').then((m) => ({ default: m.TreeNotes })));
const Members = lazy(() => import('./Members').then((m) => ({ default: m.Members })));
const EndTree = lazy(() => import('./EndTree').then((m) => ({ default: m.EndTree })));
const BackupDialog = lazy(() => import('../backup/SaveBackup').then((m) => ({ default: m.BackupDialog })));
const ViewAs = lazy(() => import('./ViewAs').then((m) => ({ default: m.ViewAs })));
const ViewAsPicker = lazy(() => import('./ViewAs').then((m) => ({ default: m.ViewAsPicker })));
const SiblingOrder = lazy(() => import('./SiblingOrder').then((m) => ({ default: m.SiblingOrder })));
/** Loaded when first opened; its to-do count is computed by the same lazily loaded module. */
const TidyScreen = lazy(() => import('./TidyScreen').then((m) => ({ default: m.TidyScreen })));

/** The kinship language someone chose for a tree: one choice for each language of the site, whose own is the default. */
const variantKey = (treeId: string, userId: string) => `ft.variant.${userId}.${treeId}${variantOfLocale() ? `.${getLocale()}` : ''}`;

export function TreeScreen({ me, treeId, personId }: { me: Me; treeId: string; personId?: string }) {
  const toast = useToast();
  const { refresh } = useSession();
  const userId = me.user.id;
  const here = routePath({ name: 'tree', treeId, ...(personId ? { personId } : {}) });

  const sync = useTreeSync(treeId, userId, {
    onRejected: (message) => toast.show(t('tree.rejected', { message: localMessage(message) }), { kind: 'error', ms: 8000 }),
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
    stillMember: async () => {
      try {
        await api.call('getTree', { params: { id: treeId } });
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'not-found')) return true;
        void refresh(); // The tree leaves the home screen too.
        return false;
      }
      return true;
    },
    onError: (message) => toast.show(localMessage(message), { kind: 'error' }),
  });
  const { state, status, pending, role, fatal, submit, undo } = sync;

  const [tab, setTab] = useState<Tab>('tree');
  const [rootRequest, setRootRequest] = useState<{ personId: Id; seq: number } | null>(null);
  const [importSeq, setImportSeq] = useState(0);
  const [onboarded, setOnboarded] = useState<Id | null>(null);
  const [invitePerson, setInvitePerson] = useState<Id | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState<{ photos?: ExternalPhoto[]; backup?: BackupPhoto[] } | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  /** Seeing the tree as someone else: picking whom, then as them. */
  const [viewing, setViewing] = useState<'pick' | { personId: Id } | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [siblingsOpen, setSiblingsOpen] = useState<{ personId?: Id } | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const [askOpen, setAskOpen] = useState<{ personId?: Id } | null>(null);
  const [messages, setMessages] = useState<AdminMessage[]>([]);
  const [tidyOpen, setTidyOpen] = useState<{ section?: TidySection } | null>(null);
  const [tidyCounts, setTidyCounts] = useState<TidyCounts | null>(null);
  const [variantChoice, setVariantChoice] = useState<string | null>(() => safeLocalStorage()?.getItem(variantKey(treeId, userId)) ?? null);

  const variant = supportedVariant(variantChoice ?? variantOfLocale() ?? state?.settings.defaultVariant);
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
  const birthNamer = useMemo(() => (state ? createBirthNamer(state, variant) : () => ''), [state, variant]);
  const calls = useMemo(() => (state ? createCalls(state, viewerPersonId, variant, userId) : () => ''), [state, viewerPersonId, variant, userId]);
  const people = useMemo(() => (state ? realPersons(state) : []), [state]);
  /** Profile photo per person, for avatars (only photos with a thumbnail: avatars never load a full photo). */
  const photos = useMemo(() => {
    const out = new Map<Id, Id>();
    if (state) for (const [pid, m] of profilePhotoMap(state)) if (m.thumb) out.set(pid, m.id);
    return out;
  }, [state]);

  const selectedId = personId && state?.persons[personId] && state.persons[personId].deletedAt === undefined ? personId : null;

  const select = useCallback(
    (id: Id) => {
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
  const reviewCount = (state ? pendingCounts(state, userId, role) : 0) + messages.length;
  const claim = state ? pendingClaimOf(state, userId) : null;
  const blocker: ImportBlocker | null = state ? importBlocker(state, role) : 'not-owner';

  const canTidy = canEditOthers(role);

  // Members' messages to the admins: not part of the synced tree, so fetched on opening the
  // tree, on opening Review and on coming back to the app.
  const admin = isAdmin(role);
  const reviewing = tab === 'review';
  useEffect(() => {
    if (!admin) return;
    let live = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api
        .call('listAdminMessages', { params: { id: treeId } })
        .then((m) => live && setMessages(m))
        .catch(() => {}); // Offline, say: the next visit tries again.
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', load);
    };
  }, [admin, treeId, reviewing]);
  const closeMessage = async (id: string) => {
    try {
      await api.call('closeAdminMessage', { params: { id: treeId, messageId: id } });
      toast.show(t('review.messageClosed'));
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'not-found')) return toast.show(errorText(err), { kind: 'error' });
    }
    setMessages((ms) => ms.filter((m) => m.id !== id));
  };

  /** Brothers and sisters back in the order the imported file listed them in. */
  const useImportedOrder = async () => {
    setMenuOpen(false);
    try {
      const { groups } = await api.call('importOrder', { params: { id: treeId } });
      const now = sync.client?.state ?? state;
      if (groups.length === 0 || !now) return toast.show(t('order.none'));
      const op = importOrderOp(now, groups);
      if (!op) return toast.show(t('order.already'));
      const sent = submit(op);
      if (sent) toast.show(t('order.done'), { ms: 8000, action: { label: t('common.undo'), run: () => undo(sent.opId) && toast.show(t('tree.undone')) } });
    } catch (err) {
      toast.show(errorText(err), { kind: 'error' });
    }
  };
  // Details left to check, for the Review tab and the Tree menu. Counted by the Tidy up chunk
  // shortly after the tree settles, and again when Tidy up closes (skips are not in the tree).
  const tidying = tidyOpen !== null;
  useEffect(() => {
    if (!state || !canTidy || tidying) return;
    let live = true;
    const timer = setTimeout(() => {
      void import('../domain/tidy')
        .then((m) => {
          if (!live) return;
          const list = m.findTidyItems(state, { userId, today: m.todayUtc() });
          setTidyCounts(m.tidyCounts(list, m.readMarks(safeLocalStorage(), userId, treeId)));
        })
        .catch(() => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [state, canTidy, tidying, userId, treeId]);
  const tidyCount = tidyCounts && Object.values(tidyCounts).reduce((n, c) => n + c, 0);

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

  if (viewing && viewing !== 'pick' && state && admin && state.persons[viewing.personId]) {
    return (
      <Suspense fallback={<div className="center-page">{t('common.loading')}</div>}>
        <ViewAs treeId={treeId} state={state} personId={viewing.personId} variant={variant} onClose={() => setViewing(null)} />
      </Suspense>
    );
  }

  const tabs: Tab[] = ['tree', 'people', 'invite', 'review'];

  return (
    <div className="tree-page">
      <header className="topbar">
        <Link to="/" className="icon-button back">
          <Icon name="back" />
          <span className="sr-only">{t('common.back')}</span>
        </Link>
        <h1 className="topbar-title">{treeName}</h1>
        <span className={`status status-${status}`} role="status" title={pending ? t('tree.status.pending', { n: pending }) : undefined}>
          <span className="status-dot" aria-hidden="true" />
          <span className="status-text">{t(`tree.status.${status}` as MessageKey)}</span>
          {pending > 0 && <span className="status-pending">{num(pending)}</span>}
        </span>
        {state && (
          <button type="button" className="icon-button tree-menu-button" aria-label={t('treeMenu.open')} onClick={() => setMenuOpen(true)}>
            <Icon name="more" />
          </button>
        )}
        <AccountMenu me={me} />
      </header>
      <nav className="tabs" aria-label={treeName}>
        {tabs.map((x) => (
          <button key={x} type="button" className={tab === x ? 'tab tab-on' : 'tab'} aria-current={tab === x ? 'page' : undefined} onClick={() => setTab(x)}>
            <span className="tab-indicator">
              <Icon name={TAB_ICONS[x][tab === x ? 1 : 0]} />
              {x === 'review' && reviewCount > 0 && <span className="badge">{num(reviewCount)}</span>}
              {x === 'review' && reviewCount === 0 && canTidy && !!tidyCount && <span className="badge badge-dot" aria-hidden="true" />}
            </span>
            {t(`tree.tabs.${x}` as MessageKey)}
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
              accountName={me.user.displayName}
              canAdd={canPropose(role)}
              {...(blocker === null ? { onImport: () => setImportOpen(true) } : {})}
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
              {people.length > 0 || viewerPersonId ? (
                <TreeExplorer
                  key={treeId}
                  state={state}
                  treeId={treeId}
                  userId={userId}
                  viewerPersonId={viewerPersonId}
                  selectedId={selectedId}
                  namer={namer}
                  birthNamer={birthNamer}
                  calls={calls}
                  variant={variant}
                  onVariant={setVariant}
                  onSelect={select}
                  panelOpen={!!selectedId}
                  rootRequest={rootRequest}
                  importSeq={importSeq}
                  photos={photos}
                />
              ) : (
                <p className="content muted">{t('tree.empty')}</p>
              )}
              <AlbumStrip state={state} canEdit={canEditOthers(role)} onAll={() => setNotesOpen(true)} />
            </>
          )
        ) : tab === 'people' ? (
          <PeopleList treeId={treeId} photos={photos} state={state} variant={variant} namer={namer} calls={calls} viewerPersonId={viewerPersonId} onSelect={select} />
        ) : tab === 'invite' ? (
          <InvitePanel treeId={treeId} treeName={treeName} state={state} role={role} namer={namer} presetPersonId={invitePerson} onMembers={() => setMembersOpen(true)} />
        ) : (
          <ReviewPanel state={state} userId={userId} role={role} namer={namer} submit={submit} onSelect={select} treeName={treeName} messages={messages} onMessageDone={(id) => void closeMessage(id)} {...(canTidy ? { tidyCounts, onTidy: (section: TidySection) => setTidyOpen({ section }) } : {})} />
        )}
      </main>

      {menuOpen && (
        <TreeMenu
          blocker={blocker}
          canCopyPhotos={isAdmin(role)}
          onMembers={() => {
            setMenuOpen(false);
            setMembersOpen(true);
          }}
          {...(role
            ? {
                owner: role === 'owner',
                onEnd: () => {
                  setMenuOpen(false);
                  setEndOpen(true);
                },
              }
            : {})}
          tidyCount={tidyCount}
          onTidy={
            canTidy
              ? () => {
                  setMenuOpen(false);
                  setTidyOpen({});
                }
              : undefined
          }
          {...(canTidy ? { onOrder: () => void useImportedOrder() } : {})}
          {...(isAdmin(role)
            ? {
                onSiblings: () => {
                  setMenuOpen(false);
                  setSiblingsOpen({});
                },
                onViewAs: () => {
                  setMenuOpen(false);
                  setViewing('pick');
                },
                onBackup: () => {
                  setMenuOpen(false);
                  setBackupOpen(true);
                },
              }
            : {})}
          {...(!admin && role
            ? {
                onAskAdmin: () => {
                  setMenuOpen(false);
                  setAskOpen({});
                },
              }
            : {})}
          onClose={() => setMenuOpen(false)}
          onImport={() => {
            setMenuOpen(false);
            setImportOpen(true);
          }}
          onCopyPhotos={() => {
            setMenuOpen(false);
            setCopyOpen({});
          }}
          onNotes={() => {
            setMenuOpen(false);
            setNotesOpen(true);
          }}
        />
      )}
      {importOpen && (
        <Suspense fallback={null}>
        <ImportDialog
          treeId={treeId}
          treeName={treeName}
          ownerId={userId}
          onClose={() => setImportOpen(false)}
          onFinished={(view) => {
            setImportOpen(false);
            forgetExplorerPrefs(userId, treeId);
            setImportSeq((n) => n + 1);
            setTab(view === 'people' ? 'people' : 'tree');
          }}
          onCopyPhotos={(list) => {
            setImportOpen(false);
            forgetExplorerPrefs(userId, treeId);
            setImportSeq((n) => n + 1);
            setTab('tree');
            setCopyOpen({ photos: list });
          }}
          onAddPhotos={(list) => {
            setImportOpen(false);
            forgetExplorerPrefs(userId, treeId);
            setImportSeq((n) => n + 1);
            setTab('tree');
            setCopyOpen({ backup: list });
          }}
          onTerms={(terms) => {
            submit({ type: 'batch', ops: terms.map((value) => ({ type: 'entity.put', entity: 'termOverride', value })) });
          }}
          onTidy={() => {
            setImportOpen(false);
            forgetExplorerPrefs(userId, treeId);
            setImportSeq((n) => n + 1);
            setTab('tree');
            setTidyOpen({});
          }}
        />
        </Suspense>
      )}
      {copyOpen && state && (
        <Suspense fallback={null}>
          <CopyPhotos
            treeId={treeId}
            treeName={treeName}
            state={state}
            userId={userId}
            namer={namer}
            submit={submit}
            onClose={() => setCopyOpen(null)}
            {...(copyOpen.photos ? { initial: copyOpen.photos } : {})}
            {...(copyOpen.backup ? { backup: copyOpen.backup } : {})}
          />
        </Suspense>
      )}
      {tidyOpen && state && (
        <Suspense fallback={null}>
          <TidyScreen treeId={treeId} state={state} userId={userId} role={role} namer={namer} submit={submit} undo={undo} onClose={() => setTidyOpen(null)} {...(tidyOpen.section ? { initialSection: tidyOpen.section } : {})} />
        </Suspense>
      )}
      {siblingsOpen && state && (
        <Suspense fallback={null}>
          <SiblingOrder treeId={treeId} state={state} namer={namer} photos={photos} submit={submit} undo={undo} onClose={() => setSiblingsOpen(null)} {...siblingsOpen} />
        </Suspense>
      )}
      {endOpen && state && role && (
        <Suspense fallback={null}>
          <EndTree
            treeId={treeId}
            treeName={treeName}
            role={role}
            unsent={pending}
            onDone={async () => {
              await sync.forget().catch(() => {});
              forgetExplorerPrefs(userId, treeId);
              await refresh();
              navigate('/', { replace: true });
            }}
            onClose={() => setEndOpen(false)}
          />
        </Suspense>
      )}
      {backupOpen && state && (
        <Suspense fallback={null}>
          <BackupDialog treeId={treeId} treeName={treeName} unsent={pending} onClose={() => setBackupOpen(false)} />
        </Suspense>
      )}
      {viewing === 'pick' && state && (
        <Suspense fallback={null}>
          <ViewAsPicker treeId={treeId} state={state} variant={variant} namer={namer} photos={photos} viewerPersonId={viewerPersonId} onPick={(pid) => setViewing({ personId: pid })} onClose={() => setViewing(null)} />
        </Suspense>
      )}
      {membersOpen && state && (
        <Suspense fallback={null}>
          <Members
            treeId={treeId}
            treeName={treeName}
            state={state}
            userId={userId}
            namer={namer}
            photos={photos}
            submit={submit}
            undo={undo}
            onSelect={(pid) => {
              setMembersOpen(false);
              select(pid);
            }}
            onClose={() => setMembersOpen(false)}
          />
        </Suspense>
      )}
      {askOpen && state && <AskAdmin me={me} treeId={treeId} treeName={treeName} state={state} namer={namer} onClose={() => setAskOpen(null)} {...askOpen} />}
      {notesOpen && state && (
        <Suspense fallback={null}>
          <TreeNotes state={state} userId={userId} role={role} submit={submit} undo={undo} onClose={() => setNotesOpen(false)} />
        </Suspense>
      )}

      {state && selectedId && tab === 'tree' && (
        <PersonPanel
          key={selectedId}
          treeId={treeId}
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
          {...(isAdmin(role) ? { onSiblings: (pid: Id) => setSiblingsOpen({ personId: pid }), onViewAs: (pid: Id) => setViewing({ personId: pid }) } : {})}
          onAskAdmin={(pid) => setAskOpen({ personId: pid })}
          onboarding={onboarded === selectedId}
          onRootHere={(pid) => {
            setRootRequest((r) => ({ personId: pid, seq: (r?.seq ?? 0) + 1 }));
            closePanel();
          }}
        />
      )}
    </div>
  );
}

function Onboarding({ accountName, canAdd, onSubmit, onImport }: { accountName: string; canAdd: boolean; onSubmit(input: ReturnType<typeof emptyPerson>): void; onImport?: () => void }) {
  return (
    <div className="content narrow stack">
      {onImport && (
        <div className="card stack onboard-import">
          <h2>{t('onboard.importTitle')}</h2>
          <p className="muted">{t('onboard.importHelp')}</p>
          <button type="button" className="button button-secondary" onClick={onImport}>
            {t('onboard.import')}
          </button>
          <p className="muted">{t('onboard.template')}</p>
          <TemplateLink />
        </div>
      )}
      <div className="card stack">
        <h2>{t('onboard.title')}</h2>
        <p className="muted">{t('onboard.intro')}</p>
        {canAdd && <PersonForm initial={{ ...emptyPerson('unknown', 'living'), ...nameFromAccount(accountName) }} submitLabel={t('common.save')} onSubmit={onSubmit} onCancel={() => navigate('/')} />}
      </div>
    </div>
  );
}

/** Tree actions. Import is offered to the owner of an empty tree, and explained otherwise. */
function TreeMenu({
  blocker,
  canCopyPhotos,
  tidyCount,
  onTidy,
  onClose,
  onImport,
  onCopyPhotos,
  onNotes,
  onOrder,
  onSiblings,
  onViewAs,
  onBackup,
  onAskAdmin,
  onMembers,
  owner,
  onEnd,
}: {
  blocker: ImportBlocker | null;
  canCopyPhotos: boolean;
  /** Items left to tidy up (null while counting); with onTidy only for those who may tidy up. */
  tidyCount?: number | null;
  onTidy?(): void;
  onClose(): void;
  onImport(): void;
  onCopyPhotos(): void;
  onNotes(): void;
  onOrder?(): void;
  /** Owner and admins only. */
  onSiblings?(): void;
  onViewAs?(): void;
  onBackup?(): void;
  /** Everyone else. */
  onAskAdmin?(): void;
  onMembers(): void;
  owner?: boolean;
  /** The owner deletes the tree; everyone else leaves it. */
  onEnd?(): void;
}) {
  return (
    <Modal title={t('treeMenu.title')} onClose={onClose}>
      <div className="menu-list">
        <LanguageButton menu />
        {onAskAdmin && (
          <button type="button" className="menu-item" onClick={onAskAdmin}>
            <Icon name="person" />
            {t('ask.title')}
          </button>
        )}
        <button type="button" className="menu-item" onClick={onMembers}>
          <Icon name="people" />
          {t('members.title')}
        </button>
        {onTidy && (
          <button type="button" className="menu-item" onClick={onTidy}>
            <Icon name="tidy" />
            {typeof tidyCount === 'number' && tidyCount > 0 ? t('treeMenu.tidyCount', { n: tidyCount }) : t('treeMenu.tidy')}
          </button>
        )}
        <button type="button" className="menu-item" onClick={onNotes}>
          <Icon name="notes" />
          {t('treeMenu.notes')}
        </button>
        {onSiblings && (
          <button type="button" className="menu-item" onClick={onSiblings}>
            <Icon name="people" />
            {t('treeMenu.siblings')}
          </button>
        )}
        {onOrder && (
          <button type="button" className="menu-item" onClick={onOrder}>
            <Icon name="people" />
            {t('treeMenu.order')}
          </button>
        )}
        {onViewAs && (
          <button type="button" className="menu-item" onClick={onViewAs}>
            <Icon name="person" />
            {t('viewAs.title')}
          </button>
        )}
        {onBackup && (
          <button type="button" className="menu-item" onClick={onBackup}>
            <Icon name="download" />
            {t('backup.title')}
          </button>
        )}
        <button type="button" className="menu-item" disabled={!canCopyPhotos} onClick={onCopyPhotos} aria-describedby={canCopyPhotos ? undefined : 'tree-menu-copy-why'}>
          <Icon name="photos" />
          {t('treeMenu.copyPhotos')}
        </button>
        {!canCopyPhotos && (
          <p id="tree-menu-copy-why" className="muted small">
            {t('treeMenu.copyPhotosNotAdmin')}
          </p>
        )}
        <button type="button" className="menu-item" disabled={blocker !== null} onClick={onImport} aria-describedby={blocker ? 'tree-menu-import-why' : undefined}>
          <Icon name="upload" />
          {t('treeMenu.import')}
        </button>
        {blocker && (
          <p id="tree-menu-import-why" className="muted small">
            {t(blocker === 'not-owner' ? 'treeMenu.importNotOwner' : 'treeMenu.importNotEmpty')}
          </p>
        )}
        <button type="button" className="menu-item" onClick={() => navigate('/help')}>
          <Icon name="review" />
          {t('help.title')}
        </button>
        {onEnd && (
          <button type="button" className="menu-item menu-item-danger" onClick={onEnd}>
            <Icon name={owner ? 'delete' : 'logout'} />
            {t(owner ? 'end.delete' : 'end.leave')}
          </button>
        )}
      </div>
    </Modal>
  );
}
