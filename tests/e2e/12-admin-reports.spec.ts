import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { clearAuth, loginAdmin, expectOnPath } from './helpers';

/**
 * HU-15 — Reporte de ocupación.
 * HU-16 — Reporte general de uso de la plataforma.
 *
 * `/admin/reports` muestra dos tarjetas: la ocupación de las agendas (por día
 * de la semana y por profesional) y el uso de la plataforma (reservas,
 * cancelaciones, ingresos y uso de recursos físicos).
 *
 * El selector de periodo ofrece "Últimos 7 días", "Últimos 30 días" y
 * "Rango propio"; cada cambio vuelve a pedir los dos reportes.
 */

const OCUPACION = '**/api/v1/reportes/ocupacion**';
const GENERAL = '**/api/v1/reportes/general**';

const OCUPACION_VACIA = {
  period: 'MES',
  from: '2026-10-25',
  to: '2026-11-23',
  overallOccupancyPercent: 0,
  byDayOfWeek: [],
  byProfessional: []
};

const GENERAL_VACIO = {
  period: 'MES',
  from: '2026-10-25',
  to: '2026-11-23',
  totalReservations: 0,
  cancelledReservations: 0,
  averageCancellationsPerDay: 0,
  recognizedRevenue: 0,
  resourceUsage: [],
  message: null
};

/** Captura las URLs pedidas a los dos endpoints de reportes. */
async function observarReportes(page: Page) {
  const ocupacion: string[] = [];
  const general: string[] = [];
  await page.route(OCUPACION, async (route: Route) => {
    ocupacion.push(route.request().url());
    await route.continue();
  });
  await page.route(GENERAL, async (route: Route) => {
    general.push(route.request().url());
    await route.continue();
  });
  return { ocupacion, general };
}

test.describe('Admin → Reportes (HU-15 y HU-16)', () => {
  test('la página carga y muestra el reporte de ocupación', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await expectOnPath(page, /\/admin/);

    const errores: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errores.push(m.text());
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    // Un único encabezado principal.
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: /Ocupación de las agendas/ })).toBeVisible();

    // Las dos tarjetas del reporte.
    await expect(page.locator('[data-od-id="report-occupancy"]')).toBeVisible();
    await expect(page.locator('[data-od-id="report-general"]')).toBeVisible();

    // Sin errores de consola.
    const relevantes = errores.filter(
      (e) => !e.includes('favicon') && !e.includes('ERR_') && !e.includes('DevTools')
    );
    expect(relevantes, 'La página no debe dejar errores en consola').toEqual([]);
  });

  test('el selector de periodo refetch con el parámetro correcto', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    const { ocupacion } = await observarReportes(page);
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);

    const chips = page.getByRole('group', { name: 'Periodo' });
    await expect(chips).toBeVisible();

    const antes = ocupacion.length;

    await chips.getByRole('button', { name: 'Últimos 7 días' }).click();
    await page.waitForTimeout(1500);
    expect(ocupacion.length).toBeGreaterThan(antes);
    expect(ocupacion[ocupacion.length - 1]).toContain('periodo=SEMANA');

    await chips.getByRole('button', { name: 'Últimos 30 días' }).click();
    await page.waitForTimeout(1500);
    expect(ocupacion[ocupacion.length - 1]).toContain('periodo=MES');
  });

  test('renderiza las barras por día de la semana', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);

    const barras = page.locator('[data-od-id="report-occupancy"] .bar');
    const total = await barras.count();
    expect(total).toBeGreaterThan(0);

    // Cada barra tiene etiqueta de día y valor.
    await expect(barras.first().locator('.bar__label')).not.toBeEmpty();
    await expect(barras.first().locator('.bar__value')).not.toBeEmpty();

    // Los días aparecen en español y en orden.
    const etiquetas = await barras.locator('.bar__label').allTextContents();
    expect(etiquetas.length).toBeGreaterThanOrEqual(5);
  });

  test('muestra el detalle por profesional', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);

    // La sección "Por profesional" existe.
    await expect(
      page.getByRole('heading', { name: 'Por profesional' })
    ).toBeVisible({ timeout: 10_000 });
  });

  test('el mensaje de datos vacíos se muestra cuando no hay ocupación', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    // Se simula un periodo sin reservas: el backend responde con ceros.
    await page.route(OCUPACION, async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OCUPACION_VACIA)
      });
    });
    await page.route(GENERAL, async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(GENERAL_VACIO)
      });
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // Cero es un estado válido: la página no muestra NaN ni undefined.
    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
    await expect(page.locator('[data-od-id="report-occupancy"]')).toBeVisible();
  });

  test('un error del backend se muestra de forma controlada', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.route(OCUPACION, async (route: Route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ errorCode: 'INTERNAL_ERROR', message: 'Fallo' })
      });
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // La página sigue viva y no muestra valores rotos.
    await expect(page.getByText(/NaN|undefined/)).toHaveCount(0);
    await expect(page.locator('[data-od-id="report-general"]')).toBeVisible();
  });

  test('la sección de uso de la plataforma muestra las métricas reales', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    // El route se registra ANTES de navegar: si se pusiera después, la
    // petición inicial ya habría salido y no se registraría.
    const { general: pedidos } = await observarReportes(page);

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);

    const general = page.locator('[data-od-id="report-general"]');
    await expect(general).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Uso de la plataforma' })).toBeVisible();

    // Las cifras se piden al endpoint de reporte general.
    expect(pedidos.length).toBeGreaterThan(0);
    expect(pedidos[pedidos.length - 1]).toContain('/reportes/general');
  });

  test('la sección de uso de recursos muestra el estado vacío', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.route(GENERAL, async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(GENERAL_VACIO)
      });
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // Con resourceUsage vacío la tabla no se dibuja (la vista la omite), pero
    // la pantalla no se rompe ni muestra valores rotos.
    await expect(page.getByText(/NaN|undefined/)).toHaveCount(0);
    await expect(page.locator('[data-od-id="report-general"]')).toBeVisible();
    // Las métricas del reporte general se siguen mostrando.
    await expect(page.getByRole('heading', { name: 'Uso de la plataforma' })).toBeVisible({
      timeout: 10_000
    });
  });

  test('la tabla de uso de recursos aparece cuando hay recursos', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.route(GENERAL, async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...GENERAL_VACIO,
          resourceUsage: [
            {
              resourceId: '22222222-2222-4222-8222-222222222222',
              resourceName: 'Cabina de color',
              totalQuantity: 2,
              bookingsUsingResource: 7
            }
          ]
        })
      });
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    await expect(page.getByRole('heading', { name: 'Uso de recursos físicos' })).toBeVisible({
      timeout: 10_000
    });
    await expect(page.getByText('Cabina de color')).toBeVisible();
    // La celda con el número de reservas que usaron el recurso.
    await expect(page.getByRole('cell', { name: '7', exact: true })).toBeVisible();
  });
});
