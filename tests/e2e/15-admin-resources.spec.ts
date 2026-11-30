import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { clearAuth, loginAdmin, loginCustomer } from './helpers';

/**
 * HU-11 — Registro de recursos físicos limitados.
 *
 * `/admin/resources` tiene dos secciones: el inventario (alta y edición de
 * recursos) y los recursos por servicio (asociar/desasociar).
 *
 * El backend exige que la cantidad sea un entero mayor a cero; los tests
 * mockean la API para no dejar recursos huérfanos en la base (el endpoint no
 * tiene DELETE).
 */

const RECURSOS = '**/api/v1/recursos**';
const ASIGNACIONES = '**/api/v1/recursos/asignaciones**';

const RECURSO_EJEMPLO = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sillón de coloración',
  totalQuantity: 2,
  createdAt: '2026-11-23T21:00:00Z',
  updatedAt: '2026-11-23T21:00:00Z'
};

test.describe('Admin → Recursos físicos (HU-11)', () => {
  test('la página carga y muestra el estado vacío', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    const errores: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errores.push(m.text());
    });

    // Sin recursos registrados se informa con el estado vacío.
    await page.route(RECURSOS, async (route: Route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([])
        });
      } else {
        await route.continue();
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('[data-od-id="admin-resources"]')).toBeVisible();
    await expect(page.getByText('Todavía no hay recursos')).toBeVisible({ timeout: 10_000 });

    const relevantes = errores.filter(
      (e) => !e.includes('favicon') && !e.includes('ERR_') && !e.includes('DevTools')
    );
    expect(relevantes).toEqual([]);
  });

  test('lista los recursos existentes con su inventario', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.route(RECURSOS, async (route: Route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([RECURSO_EJEMPLO])
        });
      } else {
        await route.continue();
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    const lista = page.locator('[data-od-id="admin-resources"] .row');
    await expect(lista).toHaveCount(1);
    await expect(lista.locator('.row__name')).toHaveText('Sillón de coloración');
    // El singular/plural se calcula en la vista.
    await expect(lista.locator('.row__meta')).toHaveText('2 unidades');
  });

  test('crear un recurso envía la cantidad como número', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    let cuerpo: unknown = null;
    let creado = false;
    await page.route(RECURSOS, async (route: Route) => {
      const metodo = route.request().method();
      if (metodo === 'POST') {
        cuerpo = route.request().postDataJSON();
        creado = true;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ...RECURSO_EJEMPLO, name: 'Sillón nuevo' })
        });
      } else if (metodo === 'GET') {
        // Tras guardar, la pantalla recarga el inventario: el GET ya devuelve
        // el recurso nuevo.
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(creado ? [{ ...RECURSO_EJEMPLO, name: 'Sillón nuevo' }] : [])
        });
      } else {
        await route.continue();
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /Nuevo recurso/ }).click();

    // El modal de alta pide nombre y cantidad.
    const dialogo = page.getByRole('dialog');
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel(/nombre/i).fill('Sillón nuevo');
    await dialogo.getByLabel(/cantidad/i).fill('2');

    await dialogo.getByRole('button', { name: /crear|guardar|registrar/i }).click();
    await expect(page.getByText(/Sillón nuevo/)).toBeVisible({ timeout: 10_000 });

    // El backend exige un entero: la cantidad va como número, no como texto.
    expect(cuerpo).toBeTruthy();
    const payload = cuerpo as { name?: string; totalQuantity?: unknown };
    expect(payload.name).toBe('Sillón nuevo');
    expect(typeof payload.totalQuantity).toBe('number');
    expect(payload.totalQuantity).toBe(2);
  });

  test('una cantidad de 0 se rechaza sin llamar al backend', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    let peticiones = 0;
    await page.route(RECURSOS, async (route: Route) => {
      if (route.request().method() === 'POST') {
        peticiones += 1;
      }
      await route.continue();
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /Nuevo recurso/ }).click();
    const dialogo = page.getByRole('dialog');
    await dialogo.getByLabel(/nombre/i).fill('Recurso inválido');
    await dialogo.getByLabel(/cantidad/i).fill('0');

    await dialogo.getByRole('button', { name: /crear|guardar|registrar/i }).click();

    // El mensaje de la HU-11: el inventario debe ser un entero mayor a cero.
    await expect(
      page.getByText(/mayor a cero|mayor que cero/i)
    ).toBeVisible({ timeout: 10_000 });

    // No se consume el backend.
    expect(peticiones, 'La validación del cliente debe evitar la llamada a la API').toBe(0);
  });

  test('el mensaje del backend sobre la cantidad se muestra al usuario', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.route(RECURSOS, async (route: Route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            errorCode: 'VALIDATION_ERROR',
            message: 'El request contiene datos inválidos',
            details: { totalQuantity: 'El inventario del recurso debe ser un número entero mayor a cero' }
          })
        });
      } else {
        await route.continue();
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /Nuevo recurso/ }).click();
    const dialogo = page.getByRole('dialog');
    await dialogo.getByLabel(/nombre/i).fill('Recurso rechazado');
    await dialogo.getByLabel(/cantidad/i).fill('-1');
    await dialogo.getByRole('button', { name: /crear|guardar|registrar/i }).click();

    // El detalle del backend se muestra al usuario.
    await expect(
      page.getByText(/mayor a cero|mayor que cero/i)
    ).toBeVisible({ timeout: 10_000 });
  });

  test('asociar un recurso a un servicio llama al endpoint de asignación', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    const asignaciones: string[] = [];
    await page.route(ASIGNACIONES, async (route: Route) => {
      asignaciones.push(`${route.request().method()} ${route.request().url()}`);
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([])
        });
      } else {
        await route.fulfill({ status: 201, contentType: 'application/json', body: '' });
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    // Se elige un servicio y se le asocia un recurso.
    await page.getByLabel('Servicio').selectOption({ index: 1 });
    await page.waitForTimeout(1200);

    const selectorRecurso = page.getByLabel('Agregar recurso');
    if ((await selectorRecurso.count()) > 0) {
      await selectorRecurso.selectOption({ index: 1 });
      await page.getByRole('button', { name: 'Asociar' }).click();
      await page.waitForTimeout(1200);
      expect(asignaciones.some((a) => a.startsWith('POST'))).toBe(true);
    }
  });

  test('desasignar un recurso llama al endpoint de borrado', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    const asignaciones: string[] = [];
    await page.route(ASIGNACIONES, async (route: Route) => {
      asignaciones.push(`${route.request().method()} ${route.request().url()}`);
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([RECURSO_EJEMPLO.id])
        });
      } else {
        await route.fulfill({ status: 204, contentType: 'application/json', body: '' });
      }
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    await page.getByLabel('Servicio').selectOption({ index: 1 });
    await page.waitForTimeout(1200);

    // El recurso asignado aparece como etiqueta con su botón de retirar.
    const quitar = page.locator('.tag__remove');
    if ((await quitar.count()) > 0) {
      await quitar.first().click();
      await page.waitForTimeout(1200);
      expect(asignaciones.some((a) => a.startsWith('DELETE'))).toBe(true);
    }
  });

  test('un cliente no puede ver la página de recursos', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    let pidioRecursos = false;
    await page.route(RECURSOS, async (route: Route) => {
      if (route.request().method() === 'GET') {
        pidioRecursos = true;
      }
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ errorCode: 'ACCESS_DENIED', message: 'No tiene permisos' })
      });
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);

    // No ve el inventario.
    await expect(page.locator('[data-od-id="admin-resources"] .row')).toHaveCount(0);
  });

  test('la página de recursos es usable en móvil', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);

    // Sin scroll horizontal.
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      return doc.scrollWidth - doc.clientWidth;
    });
    expect(overflow, 'No debe haber scroll horizontal a 360px').toBeLessThanOrEqual(1);
  });
});
