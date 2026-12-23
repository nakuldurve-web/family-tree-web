import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import type { InviteSummary, RouteResponse } from '@ft/api-contract';
import type { Id, Role, TreeState } from '@ft/core';
import { api } from '../api/client';
import type { Namer } from '../domain/culture';
import { membersOf } from '../domain/members';
import { isAdmin, realPersons } from '../domain/roles';
import { t, type MessageKey } from '../i18n';
import { CopyButton, Field } from '../ui/common';
import { errorText } from '../ui/errors';
import { useToast } from '../ui/toast';

type InviteRole = 'admin' | 'editor' | 'contributor' | 'viewer';

/** wa.me link with a prefilled message (a plain link: no script or tracker from WhatsApp is loaded). */
export function whatsappLink(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function InvitePanel({
  treeId,
  treeName,
  state,
  role,
  namer,
  presetPersonId,
  onMembers,
}: {
  treeId: string;
  treeName: string;
  state: TreeState;
  role: Role | null;
  namer: Namer;
  presetPersonId?: Id | null;
  onMembers(): void;
}) {
  const id = useId();
  const toast = useToast();
  const [inviteRole, setInviteRole] = useState<InviteRole>('editor');
  const [personId, setPersonId] = useState<string>(presetPersonId ?? '');
  const [autoApprove, setAutoApprove] = useState(true);
  const [maxUses, setMaxUses] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<RouteResponse<'createInvite'> | null>(null);
  const [list, setList] = useState<InviteSummary[] | null>(null);

  useEffect(() => {
    if (presetPersonId) setPersonId(presetPersonId);
  }, [presetPersonId]);

  const candidates = useMemo(
    () =>
      realPersons(state)
        .filter((pid) => !state.persons[pid]?.claimedBy)
        .map((pid) => ({ pid, name: namer(pid) || t('tree.noName') }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state, namer],
  );

  const load = useCallback(async () => {
    try {
      setList(await api.call('listInvites', { params: { id: treeId } }));
    } catch (err) {
      setError(errorText(err));
    }
  }, [treeId]);

  useEffect(() => {
    if (isAdmin(role)) void load();
  }, [load, role]);

  if (!isAdmin(role)) return <div className="content narrow"><p className="muted">{t('invite.notAdmin')}</p></div>;

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.call('createInvite', {
        params: { id: treeId },
        body: { role: inviteRole, maxUses: personId ? 1 : maxUses, ...(personId ? { personId, autoApprove } : {}) },
      });
      setCreated(res);
      void load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(inv: InviteSummary) {
    try {
      await api.call('revokeInvite', { params: { id: treeId, inviteId: inv.id } });
      toast.show(t('invite.revoked'));
      void load();
    } catch (err) {
      toast.show(errorText(err), { kind: 'error' });
    }
  }

  const message = created ? t('invite.message', { tree: treeName, url: created.url }) : '';
  const roles: InviteRole[] = role === 'owner' ? ['viewer', 'contributor', 'editor', 'admin'] : ['viewer', 'contributor', 'editor'];

  return (
    <div className="content narrow stack">
      <h2>{t('invite.title')}</h2>
      <p className="muted">{t('invite.intro')}</p>
      <button type="button" className="button button-secondary align-start" onClick={onMembers}>
        {t('members.count', { n: membersOf(state).length })}
      </button>
      {created ? (
        <div className="card stack invite-result">
          <Field label={t('invite.link')} help={t('invite.linkHelp', { date: fmtDate(created.expiresAt) })} htmlFor={`${id}-link`}>
            <input id={`${id}-link`} readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} data-testid="invite-link" />
          </Field>
          <div className="row-wrap">
            <CopyButton text={created.url} />
            <a className="button button-whatsapp" href={whatsappLink(message)} target="_blank" rel="noopener noreferrer">
              {t('invite.whatsapp')}
            </a>
            {typeof navigator.share === 'function' && (
              <button type="button" className="button button-secondary" onClick={() => void navigator.share({ title: treeName, text: message }).catch(() => {})}>
                {t('invite.share')}
              </button>
            )}
          </div>
          <button type="button" className="link-button align-start" onClick={() => setCreated(null)}>
            + {t('invite.create')}
          </button>
        </div>
      ) : (
        <form className="card stack" onSubmit={create}>
          <fieldset className="fieldset">
            <legend>{t('invite.role')}</legend>
            {roles.map((r) => (
              <label key={r} className="check">
                <input type="radio" name={`${id}-role`} checked={inviteRole === r} onChange={() => setInviteRole(r)} />
                <span>
                  <strong>{t(`role.${r}` as MessageKey)}</strong> — {t(`role.help.${r}` as MessageKey)}
                </span>
              </label>
            ))}
          </fieldset>
          <Field label={t('invite.forPerson')} help={t('invite.forPersonHelp')} htmlFor={`${id}-person`}>
            <select id={`${id}-person`} value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">{t('invite.forPersonNone')}</option>
              {candidates.map((c) => (
                <option key={c.pid} value={c.pid}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          {personId ? (
            <label className="check">
              <input type="checkbox" checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} />
              {t('invite.autoApprove')}
            </label>
          ) : (
            <Field label={t('invite.uses')} htmlFor={`${id}-uses`}>
              <select id={`${id}-uses`} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))}>
                <option value={1}>{t('invite.uses.one')}</option>
                {[5, 20].map((n) => (
                  <option key={n} value={n}>
                    {t('invite.uses.many', { n })}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {error && (
            <p className="banner banner-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="button" disabled={busy}>
            {busy ? t('invite.creating') : t('invite.create')}
          </button>
        </form>
      )}

      <h3>{t('invite.list')}</h3>
      {list === null ? (
        <p aria-busy="true">{t('common.loading')}</p>
      ) : list.filter((i) => !i.expired).length === 0 ? (
        <p className="muted">{t('invite.none')}</p>
      ) : (
        <ul className="invite-list">
          {list
            .filter((i) => !i.expired)
            .map((inv) => (
              <li key={inv.id} className="invite-row">
                <div>
                  <strong>{t(`role.${inv.role}` as MessageKey)}</strong>
                  {inv.personId && <span> {t('invite.for', { name: namer(inv.personId) || t('tree.noName') })}</span>}
                  <div className="muted small">
                    {t('invite.usesOf', { uses: inv.uses, max: inv.maxUses })} · {t('invite.expires', { date: fmtDate(inv.expiresAt) })}
                  </div>
                </div>
                <button type="button" className="button button-secondary small" onClick={() => void revoke(inv)}>
                  {t('invite.revoke')}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
