import { test, expect } from '@playwright/test';
import { clearAuth, loginAdmin } from './helpers';

test.describe('Admin → Agenda y Settings', () => {
  test('agenda admin carga sin error', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/agenda');
    // Calendar presente
    await expect(page.locator('.cal--day, .cal--week').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Vista de turnos.' })).toBeVisible();
  });

  test('la agenda admin permite cambiar de día y de profesional', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/agenda');
    const diaAntes = await page.locator('.toolbar__date-long').textContent();
    await page.getByRole('button', { name: 'Día siguiente' }).click();
    await expect(page.locator('.toolbar__date-long')).not.toHaveText(diaAntes ?? '', {
      timeout: 10_000
    });
    // Selector de profesional (el <select> no tiene label, se localiza por rol).
    const selector = page.getByRole('combobox');
    await expect(selector).toBeVisible();
    const opciones = await selector.locator('option').allTextContents();
    expect(opciones).toContain('Todos los profesionales');
    expect(opciones).toContain('Cristian López');
  });

  test('configuración ofrece los paneles de seguridad de la cuenta', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { name: 'Verificación en dos pasos' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cambiar contraseña' })).toBeVisible();
  });
});
