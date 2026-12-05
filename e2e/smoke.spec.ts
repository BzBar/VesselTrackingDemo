import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chooseLanguage, fill, login, runPrefix, strings } from './support.ts';

// T-308 critical paths, in English. Role users and the seed-fleet simulator come from
// global-setup.ts; everything made here is named with runPrefix() and removed by teardown.
const t = strings('en');
const ops = strings('en', 'ops');
const map = strings('en', 'map');
const admin = strings('en', 'admin');
const SEED_VESSEL = 'MV Siam Supply I'; // apps/worker/src/vtc_worker/seed_fleet.json

async function signIn(page: Page, role: string): Promise<void> {
  await page.goto('/');
  await chooseLanguage(page, 'en');
  await login(page, 'en', role);
}

// A click on a drawn track selects it instead of reaching the map tool: step past live tracks
// (the canvas marks a hit with .track-hover on the map container).
async function clickOffTracks(page: Page, x: number, y: number): Promise<void> {
  const container = page.locator('.leaflet-container');
  for (let dy = 0; dy <= 200; dy += 20) {
    await page.mouse.move(x, y + dy);
    if (!(await container.evaluate((el) => el.classList.contains('track-hover'))))
      return page.mouse.click(x, y + dy);
  }
  throw new Error(`no free map spot below ${x},${y}`);
}

const openTab = (page: Page, tab: string) =>
  page.getByRole('button', { name: t.tabs[tab], exact: true }).click();

const TABS: Record<string, string[]> = {
  VIEWER: ['operations'],
  DISPATCHER: ['operations'],
  GIS_ADMIN: ['operations', 'geofences', 'gis'],
  ADMIN: ['operations', 'geofences', 'gis', 'adapters', 'users'],
};

for (const [role, tabs] of Object.entries(TABS)) {
  test(`${role} sees only the tabs and tools of the role`, async ({ page }) => {
    await signIn(page, role);
    const nav = page.getByRole('navigation', { name: t.mainNav });
    await expect(nav.getByRole('button')).toHaveText(tabs.map((tab) => t.tabs[tab]));
    const circle = page
      .getByRole('toolbar', { name: map.tools.label })
      .getByRole('button', { name: map.tools.draw_circle });
    const canDraw = tabs.includes('geofences');
    await expect(circle).toHaveAttribute(
      'title',
      canDraw ? map.tools.title.draw_circle : map.tools.noDraw,
    );
  });
}

test('live seed-fleet tracks appear in Live Operations', async ({ page }) => {
  await signIn(page, 'VIEWER');
  const track = page.getByRole('button', { name: SEED_VESSEL, exact: true });
  await expect(track).toBeVisible({ timeout: 45_000 });
  await track.click();
  await expect(page.getByLabel(fill(map.inspector.label, { name: SEED_VESSEL }))).toBeVisible();
});

test.describe.serial('geofence alert', () => {
  const zone = () => `${runPrefix()} zone`;

  test('GIS admin draws an exclusion zone over the seed-fleet routes', async ({ page }) => {
    await signIn(page, 'GIS_ADMIN');
    await page.getByRole('button', { name: map.tools.reset }).click();
    await openTab(page, 'geofences');
    await page.getByRole('button', { name: ops.geofences.circle }).click();
    // Centre of the Gulf view, edge ~250 px out (~160 NM at zoom 7): covers most seed routes.
    const box = await page.getByRole('region', { name: map.map.label }).boundingBox();
    if (!box) throw new Error('map not visible');
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await clickOffTracks(page, x, y);
    await clickOffTracks(page, x + 250, y);

    const dialog = page.getByRole('dialog', { name: ops.rule.newTitle });
    await dialog.getByLabel(ops.rule.name).fill(zone());
    await dialog.getByLabel(ops.rule.trigger).selectOption('exclusion_breach');
    await dialog.getByRole('button', { name: ops.targetMode.all }).click();
    await dialog.getByRole('button', { name: ops.rule.save }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: zone() })).toBeVisible();
  });

  test('dispatcher acknowledges the alert', async ({ page }) => {
    await signIn(page, 'DISPATCHER');
    // Rows show the track id until the roster loads, then its name: wait so the title is stable.
    await expect(page.getByRole('button', { name: SEED_VESSEL, exact: true })).toBeVisible();
    const rows = page.getByRole('listitem').filter({ hasText: zone() });
    const open = rows.filter({ has: page.getByRole('button', { name: ops.acknowledge }) });
    await expect(open.first()).toBeVisible({ timeout: 60_000 });
    const title = (await open.first().getByText(zone()).textContent()) ?? '';
    await open.first().getByRole('button', { name: ops.acknowledge }).click();
    const row = rows.filter({ hasText: title });
    await expect(row).toContainText(ops.alertStatus.acknowledged);
    await expect(row.getByRole('button', { name: ops.acknowledge })).toHaveCount(0);
  });

  test('viewer sees the alerts without actions', async ({ page }) => {
    await signIn(page, 'VIEWER');
    await expect(page.getByRole('listitem').filter({ hasText: zone() }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: ops.acknowledge })).toHaveCount(0);
    await expect(page.getByRole('button', { name: ops.resolve })).toHaveCount(0);
  });
});

test('GIS admin imports a shapefile layer', async ({ page }) => {
  await signIn(page, 'GIS_ADMIN');
  await openTab(page, 'gis');
  await page.getByLabel(admin.import.select).setInputFiles({
    name: `${runPrefix()}.zip`,
    mimeType: 'application/zip',
    buffer: readFileSync(new URL('fixtures/zone.zip', import.meta.url)),
  });
  await expect(page.getByText(admin.import.done)).toBeVisible();
  const remove = page.getByRole('button', {
    name: fill(admin.overlays.remove, { name: runPrefix() }),
  });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test('bookmark: save the view, then recall it', async ({ page }) => {
  await signIn(page, 'GIS_ADMIN');
  await openTab(page, 'gis');
  const label = `${runPrefix()} view`;
  const view = page.getByText(/^Current View:/);
  await page.getByRole('button', { name: map.tools.reset }).click();
  await expect(view).toContainText('Z7.0');
  for (const zoom of ['Z8.0', 'Z9.0']) {
    await page.getByRole('button', { name: map.tools.zoomIn }).click();
    await expect(view).toContainText(zoom); // a click during the zoom animation is dropped
  }
  await page.getByLabel(admin.bookmarks.name).fill(label);
  await page.getByRole('button', { name: admin.bookmarks.saveView }).click();

  // Innermost element holding both the label and its Focus button: the bookmark row.
  const row = page
    .locator('div')
    .filter({ has: page.getByText(label, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: admin.bookmarks.focus }) })
    .last();
  await expect(row).toBeVisible();
  await page.getByRole('button', { name: map.tools.reset }).click();
  await expect(view).toContainText('Z7.0');
  await row.getByRole('button', { name: admin.bookmarks.focus }).click();
  await expect(view).toContainText('Z9.0');
  await row.getByRole('button', { name: admin.bookmarks.delete }).click();
  await expect(page.getByText(label, { exact: true })).toHaveCount(0);
});

test('GIS admin switches the basemap', async ({ page }) => {
  await signIn(page, 'GIS_ADMIN');
  await openTab(page, 'gis');
  const osmTiles = page.locator('img.leaflet-tile[src*="tile.openstreetmap.org"]');
  await expect(osmTiles).toHaveCount(0); // dark theme default is CARTO Dark
  await page
    .getByLabel(admin.basemaps.basemap, { exact: true })
    .selectOption({ label: 'OpenStreetMap' });
  await expect(osmTiles.first()).toBeAttached();
});

test('sign out ends the session and closes the live socket', async ({ page }) => {
  const socket = page.waitForEvent('websocket', (ws) => ws.url().includes('/api/v1/ws'));
  await signIn(page, 'VIEWER');
  const ws = await socket;
  await page.getByRole('button', { name: t.signOut }).click();
  await expect(page.getByRole('button', { name: t.login.submit })).toBeVisible();
  await expect.poll(() => ws.isClosed()).toBe(true);
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);
  await page.reload();
  await expect(page.getByRole('button', { name: t.login.submit })).toBeVisible();
});
