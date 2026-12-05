import AxeBuilder from '@axe-core/playwright';
import { expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

export type Lang = 'th' | 'en';

// UI text from the app's own resources, so tests find controls in either language.
// Nested JSON: every node reads as a string or as an object of more nodes.
export interface Strings {
  [key: string]: Strings & string;
}

export function strings(lang: Lang, ns = 'common'): Strings {
  const file = new URL(`../apps/web/src/i18n/${lang}/${ns}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function credentials(role = 'ADMIN'): { email: string; password: string } {
  const email = process.env[`E2E_${role}_EMAIL`];
  const password = process.env[`E2E_${role}_PASSWORD`];
  if (!email || !password) throw new Error(`Set E2E_${role}_EMAIL and E2E_${role}_PASSWORD`);
  return { email, password };
}

// Role users made by global-setup.ts: env prefix -> API role key.
export const ROLE_USERS = { VIEWER: 'viewer', DISPATCHER: 'dispatcher', GIS_ADMIN: 'gis_admin' };

// Run id from global-setup.ts: every object the suite creates starts with it (teardown sweeps them).
export const runPrefix = () => `e2e-${process.env.E2E_RUN}`;

// i18n text with {{vars}} filled in.
export const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');

export interface Api {
  call<T = unknown>(method: string, path: string, data?: unknown): Promise<T>;
  dispose(): Promise<void>;
}

// Signed-in API client (session cookie + double-submit CSRF, as the web app does).
export async function apiSession(
  baseURL: string,
  ignoreHTTPSErrors: boolean,
  email: string,
  password: string,
): Promise<Api> {
  const ctx: APIRequestContext = await request.newContext({ baseURL, ignoreHTTPSErrors });
  const csrf = async () =>
    (await ctx.storageState()).cookies.find((c) => c.name === 'vtc_csrf')?.value ?? '';
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const res = await ctx.fetch(path, { method, data, headers: { 'X-CSRF-Token': await csrf() } });
    // Status and path only: a 422 body can echo the request (passwords).
    if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()}`);
    return (res.status() === 204 ? undefined : await res.json()) as T;
  };
  await ctx.get('/api/v1/auth/csrf');
  await call('POST', '/api/v1/auth/login', { email, password });
  return { call, dispose: () => ctx.dispose() };
}

// Picks the language with the visible switcher (login page or header).
export async function chooseLanguage(page: Page, lang: Lang): Promise<void> {
  await page.getByRole('combobox', { name: /^(Language|ภาษา)$/ }).selectOption(lang);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

export async function login(page: Page, lang: Lang, role = 'ADMIN'): Promise<void> {
  const { email, password } = credentials(role);
  const t = strings(lang).login;
  await page.getByLabel(t.email).fill(email);
  await page.getByLabel(t.password).fill(password);
  await page.getByRole('button', { name: t.submit }).click();
  await expect(page.locator('.leaflet-container')).toBeVisible();
}

// WCAG 2.1 A/AA scan; fails on serious or critical findings with a readable summary.
export async function expectNoSeriousA11yIssues(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = serious.map(
    (v) => `${v.impact} ${v.id}: ${v.help} -> ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary, `axe on ${label}`).toEqual([]);
}
