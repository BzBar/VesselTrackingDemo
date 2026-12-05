import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

export type Lang = 'th' | 'en';

// UI text from the app's own resources, so tests find controls in either language.
export function strings(lang: Lang, ns = 'common'): Record<string, Record<string, string>> {
  const file = new URL(`../apps/web/src/i18n/${lang}/${ns}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function credentials(role = 'ADMIN'): { email: string; password: string } {
  const email = process.env[`E2E_${role}_EMAIL`];
  const password = process.env[`E2E_${role}_PASSWORD`];
  if (!email || !password) throw new Error(`Set E2E_${role}_EMAIL and E2E_${role}_PASSWORD`);
  return { email, password };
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
