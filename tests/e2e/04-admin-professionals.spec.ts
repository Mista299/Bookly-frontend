import { test, expect } from '@playwright/test';
import { clearAuth, loginAdmin } from './helpers';
import { psql } from './db';

test.describe('Admin → Profesionales', () => {
  test('lista muestra los profesionales del seed', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    await expect(page.getByText('Cristian López')).toBeVisible();
    await expect(page.getByText('Laura Martínez')).toBeVisible();
    await expect(page.getByText('Andrés Castaño')).toBeVisible();
  });

  test('cada profesional muestra su especialidad y sus servicios', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    // Cristian: Peluquería y barbería → servicios Corte, Peinado, Tinte
    const card = page.locator('[data-od-id="professionals-list"] li', { hasText: 'Cristian López' }).first();
    await expect(card).toBeVisible();
    await expect(card.getByText('Peluquería')).toBeVisible();
    // El botón de servicios abre la asignación de servicios del profesional.
    await expect(card.getByRole('button', { name: 'Servicios' })).toBeVisible();
  });

  test('el modal de servicios lista el catálogo con los asignados marcados', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    const card = page.locator('[data-od-id="professionals-list"] li', { hasText: 'Cristian López' }).first();
    await card.getByRole('button', { name: 'Servicios' }).click();
    const dialogo = page.getByRole('dialog');
    await expect(dialogo).toBeVisible({ timeout: 10_000 });
    // Cristian tiene 3 servicios asignados por el seed.
    const marcados = dialogo.locator('input[type="checkbox"]:checked');
    await expect(marcados).toHaveCount(3, { timeout: 10_000 });
  });

  test('alta de profesional valida email y password', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    await page.getByRole('button', { name: /Añadir profesional/ }).first().click();
    // Form visible
    const enviar = page.getByRole('button', { name: 'Añadir al equipo' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel('Nombre completo')).toBeVisible();
    // Llenar con password débil
    await page.getByLabel('Nombre completo').fill('Pro E2E');
    await page.getByLabel('Correo').fill('e2e-pro@bookly.com');
    await page.getByRole('textbox', { name: 'Contraseña inicial' }).fill('123');
    await page.getByLabel('Especialidad').fill('Test');
    await enviar.click();
    await expect(page.getByText(/al menos 8 caracteres/i)).toBeVisible();
  });

  test('alta de profesional válida lo agrega a la lista', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    const email = `pro+e2e+${Date.now()}@bookly.test`;
    try {
      await page.getByRole('button', { name: /Añadir profesional/ }).first().click();
      const enviar = page.getByRole('button', { name: 'Añadir al equipo' });
      await expect(enviar).toBeVisible({ timeout: 15_000 });
      await page.getByLabel('Nombre completo').fill('Pro E2E New');
      await page.getByLabel('Correo').fill(email);
      await page.getByRole('textbox', { name: 'Contraseña inicial' }).fill('Admin123!Pass');
      await page.getByLabel('Especialidad').fill('Peluquería');
      await enviar.click();
      // La app confirma con un toast de éxito.
      await expect(page.getByText('Profesional añadido.')).toBeVisible({ timeout: 8_000 });
      await expect(page.getByText('Pro E2E New').first()).toBeVisible();
    } finally {
      // El alta crea un perfil de profesional y el backend no permite
      // borrarlo: sin esta limpieza el usuario queda huérfano y el
      // global-setup no puede borrarlo (FK de `profesionales`).
      await psql(
        `DELETE FROM profesional_servicio WHERE profesional_id=(SELECT id FROM app_user WHERE email='${email}');` +
          ` DELETE FROM profesionales WHERE id=(SELECT id FROM app_user WHERE email='${email}');` +
          ` DELETE FROM app_user WHERE email='${email}';`
      ).catch(() => undefined);
    }
  });
});
