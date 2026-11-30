import { test, expect } from '@playwright/test';
import { clearAuth, loginAdmin } from './helpers';

/**
 * La ficha del administrador y sus ajustes de seguridad viven ahora en
 * /admin/settings (MFA + cambio de contraseña). La ruta /admin/profile ya no
 * existe.
 */
test.describe('Admin → Configuración (MFA, cambio contraseña)', () => {
  test('cambio de contraseña valida campos', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/settings');
    // La sección de cambio de contraseña está siempre visible (no es un modal).
    await expect(page.getByRole('heading', { name: 'Cambiar contraseña' })).toBeVisible();
    await page.getByLabel('Contraseña actual').fill('WrongPass1234!');
    // "Contraseña nueva" es prefijo de "Confirmar contraseña nueva": hace
    // falta la coincidencia exacta. Se usa getByRole porque el <label> lleva
    // el asterisco de campo obligatorio y getByLabel lo incluye en el texto.
    await page.getByRole('textbox', { name: 'Contraseña nueva', exact: true }).fill('Admin123!Pass');
    await page.getByRole('textbox', { name: 'Confirmar contraseña nueva' }).fill('Admin123!Pass');
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    // El backend rechaza la contraseña actual y la app lo muestra inline bajo
    // el campo "Contraseña nueva" (y también en un toast).
    await expect(
      page.getByText(/el correo o la contraseña son incorrectos/i).first()
    ).toBeVisible({ timeout: 10_000 });
  });

  test('contraseñas nuevas distintas se rechazan sin llamar al backend', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/settings');
    await page.getByLabel('Contraseña actual').fill('Admin123!Pass');
    await page.getByRole('textbox', { name: 'Contraseña nueva', exact: true }).fill('Admin123!Pass');
    await page.getByRole('textbox', { name: 'Confirmar contraseña nueva' }).fill('OtraClave123!');
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(page.getByText('Las contraseñas nuevas no coinciden.')).toBeVisible({
      timeout: 8_000
    });
  });

  test('la configuración muestra el estado del segundo factor', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { name: 'Verificación en dos pasos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Regenerar códigos de recuperación' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Desactivar segundo factor' })).toBeVisible();
  });

  test('el nav muestra el email y nombre del admin', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/settings');
    await expect(page.getByText('admin@bookly.local').first()).toBeVisible();
    await expect(page.getByText('QA Admin').first()).toBeVisible();
  });
});
