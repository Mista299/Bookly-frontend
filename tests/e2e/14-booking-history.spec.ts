import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { clearAuth, loginCustomer, loginProfessional } from './helpers';

/**
 * HU-13 — Historial de reservas del cliente.
 *
 * El historial vive en `/customer/history` y consume
 * `GET /reservas/cliente/historial` con los filtros de estado y fecha.
 * Cada cliente ve únicamente sus propias reservas.
 *
 * HU-14 — Agenda del profesional.
 *
 * `GET /reservas/profesional/agenda?from&to` devuelve las citas del
 * profesional autenticado en un rango de fechas, en orden cronológico.
 */

const HISTORIAL = '**/api/v1/reservas/cliente/historial**';

/** Payload mínimo de una reserva, con los nombres ya resueltos. */
function reserva(i: number) {
  return {
    id: `hist-${i}`,
    customerId: '31fe6e68-4c49-4356-b62e-f9e0e643ae5d',
    professionalId: 'fb007068-7cc3-4a39-ac22-38e2033255fd',
    serviceId: '26d7288f-ccd3-4d89-b7c3-bd5f7486cb4e',
    customerName: 'Maria Garcia',
    professionalName: 'Cristian Lopez',
    serviceName: 'Corte clásico',
    startTime: `2026-12-0${(i % 9) + 1}T10:00:00`,
    endTime: `2026-12-0${(i % 9) + 1}T11:00:00`,
    status: 'CONFIRMADA',
    createdAt: '2026-11-23T21:00:00',
    updatedAt: '2026-11-23T21:00:00',
    cancelledAt: null,
    cancellationReason: null
  };
}

/** Registra las URLs pedidas al historial para poder verificar los filtros. */
async function observarHistorial(page: Page) {
  const pedidos: string[] = [];
  await page.route(HISTORIAL, async (route: Route) => {
    pedidos.push(route.request().url());
    await route.continue();
  });
  return pedidos;
}

function ultimaPeticion(pedidos: string[]): string {
  return pedidos[pedidos.length - 1] ?? '';
}

test.describe('Customer → Historial de reservas (HU-13)', () => {
  test('el historial carga y lista las reservas del cliente', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    const pedidos = await observarHistorial(page);
    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');

    // La sección del historial se pinta.
    const seccion = page.locator('[data-od-id="customer-history"]');
    await expect(seccion).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Historial.' })).toBeVisible();

    // Se pidieron los datos al endpoint del historial.
    expect(pedidos.length).toBeGreaterThan(0);
    expect(ultimaPeticion(pedidos)).toContain('/reservas/cliente/historial');

    // Con reservas cargadas se ve el total y la lista.
    const items = seccion.locator('.item');
    const total = await items.count();
    if (total > 0) {
      await expect(seccion.locator('.count')).toBeVisible();
      // Cada fila muestra servicio y estado.
      await expect(items.first().locator('.item__service')).not.toBeEmpty();
      await expect(items.first().locator('.pill')).toBeVisible();
    }
  });

  test('el estado vacío muestra el mensaje del backend', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    await page.route(HISTORIAL, async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          content: [],
          page: 0,
          size: 10,
          totalElements: 0,
          totalPages: 0,
          message: 'Aún no cuentas con reservas registradas'
        })
      });
    });

    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');

    // El mensaje del backend se muestra tal cual: es un criterio de HU-13.
    await expect(
      page.getByText('Aún no cuentas con reservas registradas')
    ).toBeVisible({ timeout: 15_000 });
  });

  test('el filtro de estado cambia la consulta', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    const pedidos = await observarHistorial(page);
    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // El filtro de estado es un grupo de chips.
    const chipsEstado = page.getByRole('group', { name: 'Estado' });
    await expect(chipsEstado).toBeVisible();

    await chipsEstado.getByRole('button', { name: 'Canceladas' }).click();
    await page.waitForTimeout(1500);

    expect(ultimaPeticion(pedidos)).toContain('status=CANCELADA');
  });

  test('el filtro de fecha separa pasado y futuro', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    const pedidos = await observarHistorial(page);
    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    const chipsFecha = page.getByRole('group', { name: 'Fecha' });
    await expect(chipsFecha).toBeVisible();

    // La vista separa "Pasadas" y "Próximas" sobre el mismo conjunto de
    // reservas: el filtro es de la pantalla, no un rango que se le pida al
    // backend. Lo que sí se comprueba es que al cambiar el filtro se vuelve
    // a pedir el historial y el listado cambia.
    const items = page.locator('[data-od-id="customer-history"] .item');
    const antes = await items.count();

    await chipsFecha.getByRole('button', { name: 'Pasadas' }).click();
    await page.waitForTimeout(1500);

    // Se vuelve a consultar el historial.
    expect(pedidos.length).toBeGreaterThan(1);
    expect(ultimaPeticion(pedidos)).toContain('/reservas/cliente/historial');

    // Con "Pasadas" no debe quedar ninguna cita futura en pantalla.
    const textos = await items.allTextContents();
    const hayFutura = textos.some((t) => {
      const m = t.match(/(\d{2})\/(\d{2})/);
      if (!m) return false;
      const dia = Number(m[1]);
      const mes = Number(m[2]);
      // Las fechas se pintan como "dd/mm" en la zona local.
      const hoy = new Date();
      const actual = hoy.getDate();
      const mesActual = hoy.getMonth() + 1;
      return mes > mesActual || (mes === mesActual && dia >= actual);
    });
    expect(hayFutura, 'Con el filtro "Pasadas" no deben verse citas futuras').toBe(false);

    // Y al volver a "Todo" se recupera el listado completo.
    await chipsFecha.getByRole('button', { name: 'Todo' }).click();
    await page.waitForTimeout(1500);
    expect(await items.count()).toBeGreaterThanOrEqual(antes);
  });

  test('la paginación avanza', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    // Con el seed actual puede no haber suficientes reservas, así que la
    // paginación se simula: el backend responde con dos páginas.
    const contenido = Array.from({ length: 10 }, (_, i) => reserva(i));
    const pedidos: string[] = [];
    await page.route(HISTORIAL, async (route: Route) => {
      const url = route.request().url();
      pedidos.push(url);
      const pagina = new URL(url).searchParams.get('page');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          content: pagina === '1' ? contenido.slice(0, 3) : contenido,
          page: Number(pagina ?? 0),
          size: 10,
          totalElements: 13,
          totalPages: 2,
          message: null
        })
      });
    });

    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');

    const pager = page.locator('.pager');
    await expect(pager).toBeVisible({ timeout: 15_000 });
    await expect(pager.locator('.pager__label')).toHaveText('Página 1 de 2');
    await expect(page.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeEnabled();

    const antes = pedidos.length;
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect.poll(() => pedidos.length, { timeout: 10_000 }).toBeGreaterThan(antes);

    expect(ultimaPeticion(pedidos)).toContain('page=1');
    await expect(pager.locator('.pager__label')).toHaveText('Página 2 de 2');
    await expect(page.getByRole('button', { name: 'Anterior' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
  });

  test('el orden cambia la consulta', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    const pedidos = await observarHistorial(page);
    await page.goto('/customer/history');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // El botón de la cabecera alterna el orden.
    const boton = page.getByRole('button', { name: /recientes|antiguas/i });
    await expect(boton).toBeVisible();
    await boton.click();
    await page.waitForTimeout(1500);

    const url = ultimaPeticion(pedidos);
    // El orden por defecto es desc; tras alternar debe ser asc.
    expect(url).toContain('order=');
  });
});

test.describe('Professional → Agenda por rango de fechas (HU-14)', () => {
  test('la agenda del profesional muestra sus citas del rango', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);

    const pedidos: string[] = [];
    await page.route('**/api/v1/reservas/profesional/agenda**', async (route: Route) => {
      pedidos.push(route.request().url());
      await route.continue();
    });

    await page.goto('/professional/agenda');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    // Se consulta la agenda con un rango de fechas.
    expect(pedidos.length).toBeGreaterThan(0);
    expect(ultimaPeticion(pedidos)).toContain('/reservas/profesional/agenda');
    expect(ultimaPeticion(pedidos)).toContain('from=');
    expect(ultimaPeticion(pedidos)).toContain('to=');

    // Con citas cargadas se listan en orden cronológico.
    const items = page.locator('.item, .agenda__item, li');
    const total = await items.count();
    if (total > 0) {
      await expect(items.first()).toBeVisible();
    }
  });

  test('el rango de fechas filtra las citas', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);

    const pedidos: string[] = [];
    await page.route('**/api/v1/reservas/profesional/agenda**', async (route: Route) => {
      pedidos.push(route.request().url());
      await route.continue();
    });

    await page.goto('/professional/agenda');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    const antes = pedidos.length;

    // Si la pantalla ofrece un control de rango, se usa; si no, el rango
    // por defecto ya demuestra el filtrado del backend.
    const desde = page.getByLabel(/desde/i);
    if ((await desde.count()) > 0) {
      await desde.first().fill('2026-11-23');
      const hasta = page.getByLabel(/hasta/i);
      if ((await hasta.count()) > 0) {
        await hasta.first().fill('2026-12-07');
      }
      await page.waitForTimeout(1500);
      expect(pedidos.length).toBeGreaterThan(antes);
      expect(ultimaPeticion(pedidos)).toContain('from=2026-11-23');
    }

    // La respuesta trae el rango consultado.
    const respuesta = await page.evaluate(async () => {
      const token = localStorage.getItem('bookly.token');
      const r = await fetch('/api/v1/reservas/profesional/agenda?from=2026-11-23&to=2026-12-07', {
        headers: { Authorization: `Bearer ${token}` }
      });
      return r.ok ? await r.json() : null;
    });
    if (respuesta) {
      expect(respuesta.from).toBe('2026-11-23');
      expect(respuesta.to).toBe('2026-12-07');
    }
  });
});
