import { test, expect } from '@playwright/test';
import { clearAuth } from './helpers';

test.describe('Páginas públicas (sin auth)', () => {
  test('/login muestra el enlace a /register', async ({ page }) => {
    await clearAuth(page);
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'Regístrate' })).toBeVisible();
    // La configuración de plataforma (/setup) se eliminó de la app: la
    // plataforma ya no se configura desde el frontend.
    await expect(page.getByRole('link', { name: /Configurar plataforma/i })).toHaveCount(0);
  });

  test('/register muestra el formulario completo', async ({ page }) => {
    await clearAuth(page);
    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'Crea tu cuenta.' })).toBeVisible();
    await expect(page.getByLabel('Nombre completo')).toBeVisible();
    await expect(page.getByLabel('Correo electrónico')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Contraseña' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeVisible();
  });

  test('/register valida email y contraseña antes de enviar', async ({ page }) => {
    await clearAuth(page);
    await page.goto('/register');
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    // La app renderiza en el cliente: se espera al formulario antes de
    // escribir para no perder los eventos del `bind:value`.
    const enviar = page.getByRole('button', { name: 'Crear cuenta' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Nombre completo').fill('Test User');
    await page.getByLabel('Correo electrónico').fill('correo-malo');
    await page.getByRole('textbox', { name: 'Contraseña' }).fill('Admin123!Pass'); // contraseña fuerte
    await enviar.click();
    // El email inválido dispara error inline
    await expect(page.getByText('Introduce un correo válido.')).toBeVisible({ timeout: 5_000 });
  });

  test('/register valida contraseña débil', async ({ page }) => {
    await clearAuth(page);
    await page.goto('/register');
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    const enviar = page.getByRole('button', { name: 'Crear cuenta' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Nombre completo').fill('Test User');
    await page.getByLabel('Correo electrónico').fill('user@bookly.test');
    await page.getByRole('textbox', { name: 'Contraseña' }).fill('123');
    await enviar.click();
    // Email válido + contraseña débil → error inline con la regla de la app.
    await expect(
      page.getByText(/Debe tener entre 8 y 64 caracteres, con mayúscula, minúscula, número y carácter especial/i)
    ).toBeVisible({ timeout: 5_000 });
    // Y no se navega a /login (la cuenta no se creó).
    await expect(page).toHaveURL(/\/register/, { timeout: 5_000 });
  });

  test('/register crea un CUSTOMER nuevo y redirige a /login', async ({ page }) => {
    await clearAuth(page);
    // El global-setup borra los usuarios "e2e+%@bookly.local" antes de cada
    // ejecución de la suite.
    const email = `e2e+${Date.now()}@bookly.local`;
    await page.goto('/register');
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    const enviar = page.getByRole('button', { name: 'Crear cuenta' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Nombre completo').fill('E2E User');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByRole('textbox', { name: 'Contraseña' }).fill('Admin123!Pass');
    await enviar.click();
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
  });

  test('una ruta inexistente responde 404 con la página de error de SvelteKit', async ({ page }) => {
    await clearAuth(page);
    const response = await page.goto('/this-does-not-exist-404');
    expect(response?.status()).toBe(404);
    // La app no define +error.svelte, así que se muestra la pantalla de
    // error por defecto de SvelteKit.
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible({ timeout: 8_000 });
  });
});
