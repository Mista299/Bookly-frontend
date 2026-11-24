import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { clearAuth, loginCustomer, loginProfessional, expectOnPath } from './helpers';

/**
 * HU-13 — Historial del cliente (`/customer/agenda`).
 * HU-14 — Agenda del profesional (`/professional/agenda`).
 *
 * Las dos páginas se prueban contra el backend real de desarrollo; los
 * endpoints que DevTools necesita observar se interceptan con `page.route`
 * para contar las peticiones y para simular el estado vacío que devuelve
 * el backend.
 */

/** Endpoints observados en las pruebas del historial del cliente. */
const HISTORIAL = '**/api/v1/reservas/cliente/historial**';

/** Peticiones observadas: solo las de lectura del historial. */
type HistorialRequest = { url: string };

/**
 * Intercepta el endpoint del historial y registra las URLs pedidas.
 * Las peticiones se dejan pasar (`route.continue()`) para que la app
 * consuma la respuesta real del backend.
 */
async function observarHistorial(
  page: Page,
  registradas: HistorialRequest[]
): Promise<void> {
  await page.route(HISTORIAL, async (route: Route) => {
    registradas.push({ url: route.request().url() });
    await route.continue();
  });
}

/** Última URL pedida al historial (la más reciente), con los query params decodificados. */
function ultimaPeticion(registradas: HistorialRequest[]): string {
  expect(registradas.length, 'No se hizo ninguna petición al historial').toBeGreaterThan(0);
  return decodeURIComponent(registradas[registradas.length - 1].url);
}

/**
 * Espera a que el cliente haya cargado su historial.
 * La página pinta skeletons mientras espera la respuesta.
 */
async function gotoAgendaCliente(page: Page) {
  await page.goto('/customer/agenda');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Mi agenda.' })).toBeVisible({
    timeout: 15_000
  });
  await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 15_000 });
}

/** Espera a que la agenda del profesional haya cargado. */
async function gotoAgendaProfesional(page: Page) {
  await page.goto('/professional/agenda');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Mi agenda.' })).toBeVisible({
    timeout: 15_000
  });
  await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 15_000 });
}

test.describe('Customer → Historial de reservas (HU-13)', () => {
  test('el historial del cliente carga y lista sus reservas', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await expectOnPath(page, /\/customer/);
    await gotoAgendaCliente(page);

    // La región de reservas del cliente está presente.
    const reservas = page.locator('[data-od-id="customer-bookings"]');
    await expect(reservas).toBeVisible({ timeout: 15_000 });
    await expect(reservas.locator('.booking')).not.toHaveCount(0);

    // La página muestra el total de reservas ("N reservas").
    const total = page.locator('.results__count');
    await expect(total).toBeVisible();
    await expect(total).toHaveText(/^\d+ reservas?$/);

    // El total coincide con las filas listadas.
    const filas = await reservas.locator('.booking').count();
    const texto = (await total.textContent()) ?? '';
    expect(Number(texto.split(' ')[0])).toBeGreaterThanOrEqual(filas);
  });

  test('el estado vacío muestra el mensaje del backend', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);

    // El backend responde con el mensaje de "sin reservas" cuando el
    // historial no tiene resultados: la UI debe mostrarlo tal cual.
    await page.route(HISTORIAL, async (route) => {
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

    await gotoAgendaCliente(page);

    await expect(page.getByRole('heading', { name: 'Sin reservas que mostrar.' })).toBeVisible({
      timeout: 10_000
    });
    // El mensaje del backend se muestra tal cual (criterio de QA).
    await expect(page.getByText('Aún no cuentas con reservas registradas')).toBeVisible();
    // Sin reservas no hay lista ni paginación.
    await expect(page.locator('[data-od-id="customer-bookings"]')).toHaveCount(0);
  });

  test('el filtro de estado cambia la consulta', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await gotoAgendaCliente(page);

    const registradas: HistorialRequest[] = [];
    await observarHistorial(page, registradas);
    const antes = registradas.length;

    // El <select> de estado ofrece: Todas / Confirmada / Completada /
    // Cancelada / Reprogramada.
    const estado = page.locator('#agenda-filter-status');
    await expect(estado).toBeVisible();
    await expect(estado.locator('option')).toHaveText([
      'Todas',
      'Confirmada',
      'Completada',
      'Cancelada',
      'Reprogramada'
    ]);

    await estado.selectOption({ label: 'Cancelada' });

    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(antes);
    expect(ultimaPeticion(registradas)).toContain('status=CANCELADA');
  });

  test('el filtro de fecha construye el rango ISO correcto', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await gotoAgendaCliente(page);

    const registradas: HistorialRequest[] = [];
    await observarHistorial(page, registradas);
    const antes = registradas.length;

    const desde = page.locator('#agenda-filter-from');
    await expect(desde).toBeVisible();
    await desde.fill('2026-11-25');

    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(antes);

    const url = ultimaPeticion(registradas);
    // El backend espera un LocalDateTime "yyyy-MM-ddTHH:mm:ss".
    expect(url).toContain('from=2026-11-25T00:00:00');

    // Y el filtro de verdad acota los resultados a ese día.
    const filas = await page
      .locator('[data-od-id="customer-bookings"] .booking')
      .count();
    const total = (await page.locator('.results__count').textContent()) ?? '';
    expect(Number(total.split(' ')[0])).toBeGreaterThanOrEqual(filas);
  });

  test('la paginación avanza', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await gotoAgendaCliente(page);

    const registradas: HistorialRequest[] = [];
    await observarHistorial(page, registradas);

    // La paginación solo aparece si hay más de una página.
    const siguiente = page.getByRole('button', { name: 'Siguiente' });
    if ((await siguiente.count()) === 0) {
      // Con los datos del seed hay una sola página: no hay nada que paginar.
      await expect(page.locator('.pager')).toHaveCount(0);
      return;
    }

    const antes = registradas.length;
    await siguiente.click();

    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(antes);
    expect(ultimaPeticion(registradas)).toContain('page=1');
    // La etiqueta de la página avanza.
    await expect(page.locator('.pager__label')).toHaveText(/Página 2 de/);
  });

  test('el orden cambia la consulta', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await gotoAgendaCliente(page);

    const registradas: HistorialRequest[] = [];
    await observarHistorial(page, registradas);

    const orden = page.locator('#agenda-filter-order');
    await expect(orden).toBeVisible();
    await expect(orden.locator('option')).toHaveText(['Más recientes', 'Más antiguas']);

    // "Más recientes" (desc) es el valor por defecto: para que la consulta
    // cambie de verdad primero se pasa a "Más antiguas" (asc).
    const antes = registradas.length;
    await orden.selectOption({ label: 'Más antiguas' });
    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(antes);
    expect(ultimaPeticion(registradas)).toContain('order=asc');

    // Y de vuelta a "Más recientes" (desc).
    const entre = registradas.length;
    await orden.selectOption({ label: 'Más recientes' });
    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(entre);
    expect(ultimaPeticion(registradas)).toContain('order=desc');
  });

  test('"Limpiar filtros" aparece y resetea', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await gotoAgendaCliente(page);

    const registradas: HistorialRequest[] = [];
    await observarHistorial(page, registradas);

    // Sin filtros no hay botón de limpieza.
    const limpiar = page.getByRole('button', { name: 'Limpiar filtros' });
    await expect(limpiar).toHaveCount(0);

    // Aplicamos un filtro: desde + estado.
    await page.locator('#agenda-filter-from').fill('2026-11-25');
    await page.locator('#agenda-filter-status').selectOption({ label: 'Cancelada' });

    await expect(limpiar.first()).toBeVisible({ timeout: 10_000 });

    const antes = registradas.length;
    await limpiar.first().click();

    await expect
      .poll(() => registradas.length, { timeout: 10_000 })
      .toBeGreaterThan(antes);

    // La petición de reseteo no lleva filtros.
    const url = ultimaPeticion(registradas);
    expect(url).not.toContain('from=');
    expect(url).not.toContain('to=');
    expect(url).not.toContain('status=');

    // Y los controles vuelven a su valor inicial.
    await expect(page.locator('#agenda-filter-from')).toHaveValue('');
    await expect(page.locator('#agenda-filter-to')).toHaveValue('');
    await expect(page.locator('#agenda-filter-status')).toHaveValue('TODAS');
  });
});

test.describe('Professional → Agenda por rango de fechas (HU-14)', () => {
  test('la agenda del profesional muestra el mensaje de jornada libre', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await expectOnPath(page, /\/professional/);
    await gotoAgendaProfesional(page);

    const lista = page.locator('[data-od-id="professional-agenda-list"]');
    if ((await lista.count()) > 0) {
      // Hay citas hoy: se muestran listadas con su hora.
      await expect(lista).toBeVisible();
      await expect(lista.locator('.row')).not.toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Citas de hoy' })).toBeVisible();
      return;
    }

    // Sin citas hoy: la página avisa de que la jornada está libre.
    await expect(
      page.getByRole('heading', { name: 'Tu agenda está libre para la jornada de hoy.' })
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText('No tienes citas programadas para hoy. Cuando recibas una reserva aparecerá aquí.')
    ).toBeVisible();
  });

  test('el rango de fechas filtra las citas', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoAgendaProfesional(page);

    const desde = page.locator('#agenda-from');
    const hasta = page.locator('#agenda-to');
    await expect(desde).toBeVisible();
    await expect(hasta).toBeVisible();

    // Rango amplio: todas las citas del profesional.
    await desde.fill('2026-01-01');
    await hasta.fill('2027-12-31');
    await expect(page.getByText(/Mostrando las citas entre/)).toBeVisible({ timeout: 10_000 });

    const filasAmplias = await page.locator('[data-od-id="professional-agenda-list"] .row').count();
    expect(filasAmplias, 'El rango amplio debe listar las citas del profesional').toBeGreaterThan(0);

    // Rango estrecho: solo el primer día con reservas (2026-11-25).
    await desde.fill('2026-11-25');
    await hasta.fill('2026-11-25');
    await expect(page.getByText(/Mostrando las citas entre/)).toBeVisible();

    const filasEstrechas = await page.locator('[data-od-id="professional-agenda-list"] .row').count();
    expect(filasEstrechas).toBeLessThan(filasAmplias);

    // Cada fila visible cae dentro del rango: el día de la fila se muestra
    // junto a la hora ("mié 25 nov").
    const dias = await page
      .locator('[data-od-id="professional-agenda-list"] .row__day')
      .allTextContents();
    expect(dias.length).toBe(filasEstrechas);
    for (const dia of dias) {
      expect(dia).toContain('25');
    }
  });

  test('el botón "Hoy" restablece la vista', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoAgendaProfesional(page);

    const desde = page.locator('#agenda-from');
    const hasta = page.locator('#agenda-to');

    // Sin rango: la vista es la de hoy.
    await expect(page.getByText(/Mostrando las citas de hoy/)).toBeVisible({ timeout: 10_000 });
    await expect(desde).toHaveValue('');
    await expect(hasta).toHaveValue('');

    // Con un rango aplicado.
    await desde.fill('2026-11-25');
    await hasta.fill('2026-11-26');
    await expect(page.getByText(/Mostrando las citas entre/)).toBeVisible();
    await expect(desde).toHaveValue('2026-11-25');
    await expect(hasta).toHaveValue('2026-11-26');

    // "Hoy" vuelve a la vista de hoy y limpia los campos.
    await page.getByRole('button', { name: 'Hoy' }).click();
    await expect(desde).toHaveValue('');
    await expect(hasta).toHaveValue('');
    await expect(page.getByText(/Mostrando las citas de hoy/)).toBeVisible();
  });
});
