import { useMutation, useQuery } from '@tanstack/react-query';
import type { Locale } from '../i18n/index.ts';
import { api, call, ME_KEY, queryClient, signOut } from './client.ts';
import type { components } from './schema';

export type Me = components['schemas']['MeOut'];

// null = signed out (401); the server decides, this only mirrors it.
export function useMe() {
  return useQuery({
    queryKey: ME_KEY,
    queryFn: async (): Promise<Me | null> => {
      const result = await api.GET('/api/v1/auth/me');
      return result.response.status === 401 ? null : call(Promise.resolve(result));
    },
    staleTime: Infinity,
  });
}

// UI hint only (SPEC §5.7): the API enforces every permission itself.
export const can = (me: Me | null | undefined, permission: string): boolean =>
  me?.permissions.includes(permission) ?? false;

export function useLogin() {
  return useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      call(api.POST('/api/v1/auth/login', { body })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ME_KEY }),
  });
}

// The signed-in user's UI language, kept on the server (FR-11) and mirrored into `me`.
export function useSaveLocale() {
  return useMutation({
    mutationFn: (locale: Locale) =>
      call(api.PATCH('/api/v1/auth/me/preferences', { body: { locale } })),
    onSuccess: ({ locale }) =>
      queryClient.setQueryData<Me | null>(ME_KEY, (me) => me && { ...me, locale }),
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: () => call(api.POST('/api/v1/auth/logout')),
    onSettled: signOut, // signed out locally even if the call fails
  });
}
