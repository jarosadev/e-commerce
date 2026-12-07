import { expect, test } from '@playwright/test';
import { SEED_TENANTS, SEED_USERS } from '../../src/config/env';
import { attachBrowserGuard, buildFrontendUrl } from '../../src/helpers/browser-helpers';
import { loginPlatform } from '../../src/helpers/workflows';

test.describe('Phase 6 — Full Commercial & Pro Dashboard Playwright E2E', () => {
  test('T4.P6 Storefront B2C/B2B renders dynamic theme, adds to Smart Cart Drawer, navigates to Dual Checkout & Buyer Account', async ({
    page,
  }) => {
    const guard = attachBrowserGuard(page);
    const slug = SEED_TENANTS.modaMayorista.slug;

    // 1. Open Storefront directly
    const storeRes = await page.goto(buildFrontendUrl(`/store/${slug}`), {
      waitUntil: 'networkidle',
    });
    expect(storeRes?.status()).toBe(200);
    await expect(page.locator('body')).toContainText('Hoodie Boxy');

    // 2. Add item to Smart Cart Drawer
    const addBtn = page.getByRole('button', { name: /Agregar/i }).first();
    await addBtn.click();
    await expect(page.locator('body')).toContainText('Total estimado');

    // 3. Navigate to Dual Checkout page
    await page.getByRole('link', { name: /Finalizar Compra/i }).click();
    await page.waitForURL(`**/store/${slug}/checkout`);
    await expect(page.locator('body')).toContainText('Pago Manual');
    await expect(page.locator('body')).toContainText('WhatsApp');

    // 4. Open Buyer Account Portal
    const accountRes = await page.goto(buildFrontendUrl(`/store/${slug}/account`), {
      waitUntil: 'networkidle',
    });
    expect(accountRes?.status()).toBe(200);
    await expect(page.locator('body')).toContainText('Continuar con Google');

    // 5. Verify Backend Pro Growth, Custom Domains & Staff APIs respond cleanly for Pro Owner
    const { client } = await loginPlatform(SEED_USERS.owner1.email, SEED_USERS.owner1.password);
    const domainsRes = await client.get('/domains', { tenantSlug: slug });
    expect(domainsRes.status).toBe(200);

    const growthRes = await client.get('/abandoned-carts/analytics', { tenantSlug: slug });
    expect(growthRes.status).toBe(200);

    const teamRes = await client.get('/tenants/current/members', { tenantSlug: slug });
    expect(teamRes.status).toBe(200);

    guard.assertClean();
  });
});
