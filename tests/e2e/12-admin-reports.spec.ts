import { test, expect, type Page } from '@playwright/test';
import { expectNoConsoleErrors } from './assertions';
import { clearAuth, expectOnPath, loginAdmin } from './helpers';

/**
 * Suite de la pantalla admin de reportes (HU-15 ocupación + HU-16 auditoría).
 *
 * La página tiene tres secciones apiladas:
 *   A) "Ocupación de agendas" → consume GET /api/v1/reportes/ocupacion (HU-15)
 *   B) "Uso de la plataforma" → consume GET /api/v1/reportes/general (HU-16)
 *   C) "Actividad registrada" → consume GET /api/v1/auditoria
 *
 * Los casos que necesitan un payload concreto (sin datos / error 500) mockean
 * la API con `page.route()` para no depender del estado de la base de datos.
 */

const REPORTE_URL = '**/api/v1/reportes/ocupacion**';

/** Reporte general de uso de la plataforma (HU-16). */
const GENERAL_URL = '**/api/v1/reportes/general**';

/** Rango de 30 días que la pantalla usa para el resumen de auditoría. */
const AUDITORIA_URL = '**/api/v1/auditoria**';

/**
 * Login de admin tolerante a fallos transitorios del segundo factor.
 *
 * `loginAdmin` (helpers.ts) es idempotente en teoría, pero el flujo de
 * enrolamiento del backend regenera el secret TOTP en cada visita a
 * `/login/mfa-setup`. Si la confirmación del código corre contra un secret
 * ya reemplazado, el backend responde INVALID_MFA_TOKEN y el login queda
 * colgado en `/login/mfa` — un fallo transitorio del entorno, no de la
 * pantalla bajo prueba.
 *
 * Reintentar el login completo desde cero deja la sesión en un estado
 * válido. No se relaja ninguna de las aserciones de los casos: esto solo
 * hace robust el establecimiento de la sesión.
 */
async function loginAdminResilient(page: Page, attempts = 3): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await clearAuth(page);
      await loginAdmin(page);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

test.describe('Admin → Reportes', () => {
  test.beforeEach(async ({ page }) => {
    await clearAuth(page);
    await loginAdminResilient(page);
  });

  test('la página carga y muestra el reporte de ocupación', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    // Único h1 de la pantalla (lo fija PageHead).
    await expect(page.getByRole('heading', { level: 1, name: 'Reportes.' })).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);

    // Sección A: reporte de ocupación.
    await expect(
      page.getByRole('heading', { name: 'Ocupación de agendas', exact: true })
    ).toBeVisible();

    // Cifra principal de ocupación.
    const overall = page.locator('[data-od-id="reports-overall"]');
    await expect(overall).toBeVisible();
    await expect(overall).toHaveText(/^\d+(\.\d+)?\s*%$/);

    // Rango consultado visible.
    await expect(page.getByText('Ocupación total del periodo')).toBeVisible();

    // Sin errores de consola.
    await page.waitForTimeout(500);
    expectNoConsoleErrors(errors);
  });

  test('el selector de periodo refetch con el parámetro correcto', async ({ page }) => {
    const urls: string[] = [];
    await page.route(REPORTE_URL, async (route) => {
      urls.push(route.request().url());
      await route.continue();
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-od-id="reports-overall"]')).toBeVisible();

    const periodo = page.getByRole('group', { name: 'Periodo de los reportes' });
    const semana = periodo.getByRole('button', { name: 'Semana', exact: true });
    const mes = periodo.getByRole('button', { name: 'Mes', exact: true });

    // Periodo inicial: MES.
    await expect(mes).toHaveAttribute('aria-pressed', 'true');
    await expect(semana).toHaveAttribute('aria-pressed', 'false');
    expect(urls.some((u) => u.includes('periodo=MES'))).toBe(true);

    // Cambiar a "Semana" vuelve a pedir el reporte con periodo=SEMANA.
    urls.length = 0;
    await semana.click();
    await expect(semana).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => urls.filter((u) => u.includes('periodo=SEMANA')).length, {
        timeout: 10_000
      })
      .toBeGreaterThan(0);
    expect(urls.some((u) => u.includes('periodo=SEMANA'))).toBe(true);
    expect(urls.some((u) => u.includes('periodo=MES'))).toBe(false);

    // Volver a "Mes" refetch con periodo=MES.
    urls.length = 0;
    await mes.click();
    await expect(mes).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => urls.filter((u) => u.includes('periodo=MES')).length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    expect(urls.some((u) => u.includes('periodo=MES'))).toBe(true);
    expect(urls.some((u) => u.includes('periodo=SEMANA'))).toBe(false);
  });

  test('renderiza las barras por día de la semana', async ({ page }) => {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Por día de la semana', exact: true })
    ).toBeVisible();

    const rows = page.locator('.bars > li.bar-row');
    await expect(rows).toHaveCount(7);

    // Cada fila expone su etiqueta (día de la semana) y una barra.
    const labels = await rows.locator('.bar-row__label').allTextContents();
    expect(labels).toEqual(['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']);

    // Cada barra tiene un ancho válido (número finito entre 0 y 100).
    const widths = await rows.locator('.bar-row__fill').evaluateAll((els) =>
      els.map((el) => {
        const raw = (el as HTMLElement).style.width;
        return { raw, parsed: Number.parseFloat(raw) };
      })
    );
    expect(widths).toHaveLength(7);
    for (const w of widths) {
      expect(w.raw).toMatch(/^\d+(\.\d+)?%$/);
      expect(Number.isFinite(w.parsed)).toBe(true);
      expect(w.parsed).toBeGreaterThanOrEqual(0);
      expect(w.parsed).toBeLessThanOrEqual(100);
    }

    // Los días con agenda publicada (capacidad > 0) tienen barra con ancho
    // estrictamente positivo: el valor visible ("Sin agenda" = 0 %).
    const values = await rows.locator('.bar-row__value').allTextContents();
    const withCapacity = values.filter((v) => /%/.test(v));
    expect(withCapacity.length).toBeGreaterThan(0);
    for (const value of withCapacity) {
      const percent = Number.parseFloat(value.replace('%', '').trim());
      expect(Number.isFinite(percent)).toBe(true);
      expect(percent).toBeGreaterThan(0);
    }

    // Los días sin agenda publicada se muestran explícitamente como tal.
    const sinAgenda = values.filter((v) => v.trim() === 'Sin agenda');
    for (const value of sinAgenda) {
      expect(value).toBe('Sin agenda');
    }
  });

  test('muestra el detalle por profesional', async ({ page }) => {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Por profesional', exact: true })
    ).toBeVisible();

    const rows = page.locator('.pros > li.pro-row');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(0);

    // Cada fila tiene un nombre (o el id de respaldo) y un porcentaje.
    const names = await rows.locator('.pro-row__name').allTextContents();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name.trim().length).toBeGreaterThan(0);
    }

    const percents = await rows.locator('.pro-row__percent').allTextContents();
    expect(percents).toHaveLength(names.length);
    for (const percent of percents) {
      expect(percent).toMatch(/^(\d+(\.\d+)?\s*%|Sin agenda)$/);
    }

    // El profesional del seed (prof.cristian@bookly.local) aparece por nombre.
    await expect(page.locator('.pro-row__name', { hasText: 'Cristian López' })).toBeVisible();

    // La sección indica cuántos profesionales con agenda hay.
    await expect(page.getByText('Profesionales con agenda')).toBeVisible();
  });

  test('el mensaje de datos vacíos se muestra cuando no hay ocupación', async ({ page }) => {
    await page.route(REPORTE_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          period: 'MES',
          from: '2026-10-24',
          to: '2026-11-22',
          overallOccupancyPercent: 0,
          byDayOfWeek: [],
          byProfessional: []
        })
      })
    );

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    // La pantalla no se rompe: el bloque principal sigue visible.
    await expect(page.locator('[data-od-id="reports-overall"]')).toBeVisible();
    await expect(page.locator('[data-od-id="reports-overall"]')).toHaveText(/^0\.0\s*%$/);

    // Aviso de "no hay reservas registradas".
    const notice = page.locator('[data-od-id="reports-no-data"]');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(/no hay reservas registradas/i);

    // Sin profesionales: estado vacío, no una lista vacía sin explicación.
    await expect(page.getByText('Sin profesionales en el reporte.')).toBeVisible();

    // Sin días: el backend no devolvió días para este periodo.
    await expect(page.getByText('El backend no devolvió días para este periodo.')).toBeVisible();

    // Cero valores inválidos en pantalla.
    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test('un error del backend se muestra de forma controlada', async ({ page }) => {
    await page.route(REPORTE_URL, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          errorCode: 'INTERNAL_ERROR',
          message: 'Error interno del servidor',
          status: 500
        })
      })
    );

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    // Estado de error explícito en la sección de ocupación.
    const panel = page.locator('.panel--error');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('No se pudo cargar el reporte de ocupación.');
    await expect(panel.getByRole('button', { name: /Reintentar/i })).toBeVisible();

    // No es una pantalla en blanco: el resto de la página sigue presente.
    await expect(page.getByRole('heading', { level: 1, name: 'Reportes.' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Uso de la plataforma', exact: true })
    ).toBeVisible();

    // El toast de error se muestra al usuario.
    await expect(page.locator('.toast--danger').first()).toBeVisible();

    // Sin valores corruptos.
    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test('la sección de auditoría enlaza a la página completa', async ({ page }) => {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Actividad registrada', exact: true })
    ).toBeVisible();

    const link = page.getByRole('link', { name: /Ver auditoría completa/i });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/admin/audit');

    await link.click();
    await expectOnPath(page, /\/admin\/audit$/);
    await expect(page.getByRole('heading', { level: 1, name: /Auditor/i })).toBeVisible();
  });

  test('la sección de auditoría muestra los eventos registrados', async ({ page }) => {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Actividad registrada', exact: true })
    ).toBeVisible();

    // La pantalla no inventa cifras: el resumen de auditoría sí trae datos del API.
    await expect(page.getByText('Eventos registrados')).toBeVisible();
    const eventos = page.locator('.usage__value').first();
    await expect(eventos).toHaveText(/^\d+$/);
  });

  test('la sección de uso de la plataforma muestra los agregados de HU-16', async ({ page }) => {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Uso de la plataforma', exact: true })
    ).toBeVisible();

    // Las cuatro métricas del reporte general (etiquetas exactas de cada bloque).
    await expect(page.getByText('Reservas totales', { exact: true })).toBeVisible();
    await expect(page.getByText('Cancelaciones promedio', { exact: true })).toBeVisible();
    await expect(page.getByText('Uso de recursos', { exact: true })).toBeVisible();
    await expect(page.getByText('Ingresos reconocidos', { exact: true })).toBeVisible();

    // El texto obsoleto que decía que el API no exponía los agregados ya no existe.
    await expect(
      page.getByText(/El API todavía no expone reservas totales/i)
    ).toHaveCount(0);

    // Valores numéricos sin NaN ni undefined.
    const total = page.locator('[data-od-id="reports-total-reservations"]');
    await expect(total).toBeVisible();
    await expect(total).toHaveText(/^\d+$/);

    const average = page.locator('[data-od-id="reports-average-cancellations"]');
    await expect(average).toBeVisible();
    // El float del backend (0.06666666666666667) se muestra redondeado a 2 decimales.
    await expect(average).toHaveText(/^\d+(,\d{2})?\s*\/día$/);

    const revenue = page.locator('[data-od-id="reports-recognized-revenue"]');
    await expect(revenue).toBeVisible();
    await expect(revenue).toHaveText(/^\$\s[\d.,]+$/);

    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test('el reporte general se pide con el periodo compartido', async ({ page }) => {
    const urls: string[] = [];
    await page.route(GENERAL_URL, async (route) => {
      urls.push(route.request().url());
      await route.continue();
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-od-id="reports-total-reservations"]')).toBeVisible();

    expect(urls.some((u) => u.includes('periodo=MES'))).toBe(true);

    // Cambiar el periodo refetch también el reporte general.
    urls.length = 0;
    const periodo = page.getByRole('group', { name: 'Periodo de los reportes' });
    await periodo.getByRole('button', { name: 'Semana', exact: true }).click();
    await expect
      .poll(() => urls.filter((u) => u.includes('periodo=SEMANA')).length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    expect(urls.some((u) => u.includes('periodo=MES'))).toBe(false);
  });

  test('el reporte general con todo en cero y sin recursos no rompe la pantalla', async ({ page }) => {
    await page.route(GENERAL_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          period: 'MES',
          from: '2026-10-25',
          to: '2026-11-23',
          totalReservations: 0,
          cancelledReservations: 0,
          averageCancellationsPerDay: 0,
          recognizedRevenue: 0,
          resourceUsage: [],
          message: 'No hay reservas registradas en el periodo consultado'
        })
      })
    );

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-od-id="reports-total-reservations"]')).toHaveText('0');
    await expect(page.locator('[data-od-id="reports-resource-volume"]')).toHaveText('0');
    await expect(page.locator('[data-od-id="reports-recognized-revenue"]')).toContainText('0');
    await expect(page.locator('[data-od-id="reports-average-cancellations"]')).toContainText('0,00');

    // Sin recursos: estado vacío explícito, no una tabla rota.
    await expect(
      page.getByText('Aún no hay recursos físicos asociados a servicios.')
    ).toBeVisible();
    await expect(page.locator('.resources > li.resource')).toHaveCount(0);

    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test('un 403 por falta de MFA se explica con calma', async ({ page }) => {
    await page.route(GENERAL_URL, (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          errorCode: 'ACCESS_DENIED',
          message: 'No tiene permisos para este recurso',
          status: 403
        })
      })
    );

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    const mfa = page.locator('[data-od-id="reports-general-mfa"]');
    await expect(mfa).toBeVisible();
    await expect(mfa).toContainText('segundo factor de autenticación');

    // No es un error genérico ni un toast rojo.
    await expect(page.locator('[data-od-id="reports-general-error"]')).toHaveCount(0);
    await expect(page.locator('.toast--danger')).toHaveCount(0);

    // El resto de la página sigue viva.
    await expect(page.locator('[data-od-id="reports-overall"]')).toBeVisible();
    await expect(page.getByText('Eventos registrados')).toBeVisible();
    await expect(page.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test('la página de reportes consume el endpoint de auditoría', async ({ page }) => {
    const urls: string[] = [];
    await page.route(AUDITORIA_URL, async (route) => {
      urls.push(route.request().url());
      await route.continue();
    });

    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Eventos registrados')).toBeVisible();
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.some((u) => u.includes('from=') && u.includes('to='))).toBe(true);
  });
});
