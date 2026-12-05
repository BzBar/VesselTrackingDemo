import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Power, Trash2, UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, call, queryClient, readableError } from '../../../api/client.ts';
import type { components } from '../../../api/schema';

type User = components['schemas']['UserOut'];
type Role = components['schemas']['RolesBody']['roles'][number];
const ROLES: Role[] = ['viewer', 'dispatcher', 'gis_admin', 'system_admin'];
const USERS_KEY = ['users'];

const INPUT =
  'w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:focus:ring-cyan-500';
const SMALL_BTN =
  'inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors';

// System Admin user management (users:manage). Server enforces the last-admin and self rules.
export function UsersPanel({ currentUserId }: { currentUserId: string }) {
  const { t } = useTranslation('admin');
  const message = readableError;
  const users = useQuery({
    queryKey: USERS_KEY,
    // shortcut: first 200 users only, add paging when an org has more.
    queryFn: () => call(api.GET('/api/v1/users', { params: { query: { limit: 200 } } })),
  });
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [draft, setDraft] = useState({ email: '', display_name: '', password: '' });
  const [draftRoles, setDraftRoles] = useState<Role[]>(['viewer']);

  const refresh = () => queryClient.invalidateQueries({ queryKey: USERS_KEY });
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => setFeedback(null),
    onError: (err) => setFeedback({ type: 'err', msg: message(err) }),
    onSettled: refresh,
  });

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    action.mutate(
      () => call(api.POST('/api/v1/users', { body: { ...draft, roles: draftRoles } })),
      {
        onSuccess: () => {
          setFeedback({ type: 'ok', msg: t('users.created', { email: draft.email }) });
          setDraft({ email: '', display_name: '', password: '' });
        },
      },
    );
  };
  const path = (user: User) => ({ params: { path: { user_id: user.id } } });
  const setStatus = (user: User, status: 'active' | 'disabled') => {
    if (status === 'disabled' && !window.confirm(t('users.confirmDisable', { email: user.email })))
      return;
    action.mutate(() =>
      call(api.PATCH('/api/v1/users/{user_id}', { ...path(user), body: { status } })),
    );
  };
  const toggleRole = (user: User, role: Role) => {
    const roles = (user.roles as Role[]).includes(role)
      ? (user.roles as Role[]).filter((r) => r !== role)
      : [...(user.roles as Role[]), role];
    action.mutate(() =>
      call(api.PUT('/api/v1/users/{user_id}/roles', { ...path(user), body: { roles } })),
    );
  };
  const erase = (user: User) => {
    if (!window.confirm(t('users.confirmErase', { email: user.email }))) return;
    action.mutate(() => call(api.POST('/api/v1/users/{user_id}/erase', path(user))));
  };

  return (
    <aside className="w-full md:w-[360px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col h-full overflow-hidden">
      <form
        onSubmit={create}
        className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2"
      >
        <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          {t('users.new')}
        </h2>
        <input
          aria-label={t('users.email')}
          type="email"
          required
          placeholder={t('users.email')}
          value={draft.email}
          onChange={(e) => setDraft({ ...draft, email: e.target.value })}
          className={INPUT}
        />
        <input
          aria-label={t('users.displayName')}
          required
          placeholder={t('users.displayName')}
          value={draft.display_name}
          onChange={(e) => setDraft({ ...draft, display_name: e.target.value })}
          className={INPUT}
        />
        <input
          aria-label={t('users.password')}
          type="password"
          required
          autoComplete="new-password"
          placeholder={t('users.password')}
          value={draft.password}
          onChange={(e) => setDraft({ ...draft, password: e.target.value })}
          className={INPUT}
        />
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300">
          {ROLES.map((role) => (
            <label key={role} className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={draftRoles.includes(role)}
                onChange={() =>
                  setDraftRoles((rs) =>
                    rs.includes(role) ? rs.filter((r) => r !== role) : [...rs, role],
                  )
                }
              />
              {t(`roles.${role}`)}
            </label>
          ))}
        </div>
        <button
          type="submit"
          disabled={action.isPending}
          className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 transition-colors"
        >
          <UserPlus aria-hidden className="w-3.5 h-3.5" />
          {t('users.create')}
        </button>
        {feedback && (
          <div
            role={feedback.type === 'err' ? 'alert' : 'status'}
            className={`p-2.5 rounded-md text-xs border ${
              feedback.type === 'err'
                ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {feedback.msg}
          </div>
        )}
      </form>

      <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
        {users.isError && (
          <div className="p-4 text-xs text-rose-700 dark:text-rose-300">{message(users.error)}</div>
        )}
        {users.data?.items.map((user) => (
          <div key={user.id} className="p-3.5 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                {user.display_name || t('users.erased')}
              </span>
              <span
                className={
                  user.status === 'active'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                {t(`userStatus.${user.status}`, { defaultValue: user.status })}
              </span>
            </div>
            <div className="text-slate-600 dark:text-slate-400 truncate">{user.email}</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300">
              {ROLES.map((role) => (
                <label key={role} className="inline-flex items-center gap-1">
                  {/* Own system_admin stays: no one-click self-lockout (server also keeps one admin). */}
                  <input
                    type="checkbox"
                    checked={user.roles.includes(role)}
                    disabled={
                      action.isPending || (user.id === currentUserId && role === 'system_admin')
                    }
                    onChange={() => toggleRole(user, role)}
                  />
                  {t(`roles.${role}`)}
                </label>
              ))}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                className={SMALL_BTN}
                disabled={action.isPending || user.id === currentUserId}
                onClick={() => setStatus(user, user.status === 'active' ? 'disabled' : 'active')}
              >
                <Power aria-hidden className="w-3 h-3" />
                {user.status === 'active' ? t('users.disable') : t('users.enable')}
              </button>
              <button
                type="button"
                className={SMALL_BTN}
                disabled={action.isPending || user.id === currentUserId}
                onClick={() => erase(user)}
              >
                <Trash2 aria-hidden className="w-3 h-3" />
                {t('users.erase')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
