import { test, expect } from '@playwright/test';
import { clearAuth, loginCustomer, loginProfessional, expectOnPath } from './helpers';

test.describe('Professional → Schedule / Agenda / Turns', () => {
  test('home del profesional muestra turnos de hoy', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await expectOnPath(page, /\/professional$/);
    // El label del counter o el heading "Turnos del día" deben estar
    await expect(page.locator('.counter__label').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: 'Turnos del día' })).toBeVisible();
  });

  test('schedule editor muestra las 10 franjas precargadas', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await page.goto('/professional/schedule');
    await expect(page.getByRole('heading', { name: /Mi horario/ })).toBeVisible();
    // Cada día (L-V) tiene 2 franjas = 10 inputs time total
    const timeInputs = page.locator('input[type="time"]');
    await expect(timeInputs).toHaveCount(20, { timeout: 15_000 }); // 5 días × 2 franjas × 2 (inicio+fin)
  });

  test('agenda del profesional se ve', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await page.goto('/professional/agenda');
    await expect(page.getByRole('heading', { name: /Mi agenda|Disponibilidad/ })).toBeVisible();
    // El calendario se dibuja en modo semana.
    await expect(page.locator('.cal--week, .cal--day').first()).toBeVisible({ timeout: 15_000 });
  });

  test('turnos lista agrupada con filtros', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await page.goto('/professional/turns');
    // El listado de turnos carga. Sin customerName del backend,
    // se muestra "Cliente" como placeholder. Verificamos que la página
    // carga con al menos un día o un turno (o empty state).
    await expect(page.getByRole('heading', { name: 'Turnos.' })).toBeVisible();
    // Filtros (chips de estado)
    await expect(page.getByRole('button', { name: 'Todos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirmados' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancelados' })).toBeVisible();
  });

  test('profile del profesional muestra sus datos y el botón de logout', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await page.goto('/professional/profile');
    // El nombre aparece en el nav y en la card. Usar el heading.
    await expect(page.getByRole('heading', { name: 'Perfil.' })).toBeVisible();
    await expect(page.locator('[data-od-id="professional-profile"]')).toBeVisible();
    await expect(page.locator('[data-od-id="professional-profile"]')).toContainText(
      'prof.cristian@bookly.local'
    );
    // El logout está en el nav y en la card: usar el primero.
    await expect(page.getByRole('button', { name: 'Cerrar sesión' }).first()).toBeVisible();
  });
});
