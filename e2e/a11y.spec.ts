import { expect, test } from '@playwright/test';
import { chooseLanguage, expectNoSeriousA11yIssues, login, strings, type Lang } from './support.ts';

// T-307: no serious/critical axe findings on the main screens, in both languages and themes.
// Needs an account with every tab (system_admin): E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD.
for (const lang of ['th', 'en'] as Lang[]) {
  test(`main screens are accessible (${lang})`, async ({ page }) => {
    const t = strings(lang);
    const map = strings(lang, 'map');
    await page.goto('/');
    await chooseLanguage(page, lang);
    await expectNoSeriousA11yIssues(page, `login ${lang}`); // the login page is always dark

    await login(page, lang);
    for (const theme of ['dark', 'light']) {
      if (theme === 'light') {
        await page.getByRole('button', { name: t.theme.toLight }).click();
        await expect(page.locator('html')).not.toHaveClass(/dark/);
      }
      const where = `${lang} ${theme}`;
      // Live Operations: map, roster and the alert feed.
      await expectNoSeriousA11yIssues(page, `operations ${where}`);
      await page.getByRole('button', { name: map.layers.button, exact: true }).click();
      await expectNoSeriousA11yIssues(page, `layer menu ${where}`);
      await page.keyboard.press('Escape');
      for (const tab of ['geofences', 'gis', 'adapters', 'users']) {
        await page.getByRole('button', { name: t.tabs[tab], exact: true }).click();
        await expect(page.getByRole('button', { name: t.tabs[tab], exact: true })).toHaveAttribute(
          'aria-current',
          'page',
        );
        await expectNoSeriousA11yIssues(page, `${tab} ${where}`);
      }
      await page.getByRole('button', { name: t.tabs.operations, exact: true }).click();
    }
  });
}
