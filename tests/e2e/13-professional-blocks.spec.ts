import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clearAuth, loginProfessional, expectOnPath } from './helpers';
import { psql, psqlSafe } from './db';

/**
 * HU-05 — Bloqueos de agenda del profesional.
 *
 * El bloqueo vive como componente embebido dentro de `/professional/schedule`
 * (`src/lib/components/AgendaBlocks.svelte`), que trabaja con el id del
 * usuario autenticado (`$auth.user.id`), el mismo `id` de `app_user`,
 * `profesionales` y `bloqueo_agenda.profesional_id`.
 *
 * Cada test usa un rango propio en 2027 (muy lejos de los datos del seed y
 * de las reservas sembradas) y un `afterEach` que borra cualquier bloqueo
 * que haya quedado en ese rango: así la base de datos queda como estaba y
 * los tests no se pisan entre sí.
 */

/** Id del profesional de la spec (prof.cristian@bookly.local). */
async function professionalId(): Promise<string> {
  const out = await psqlSafe(
    `SELECT id FROM app_user WHERE email='prof.cristian@bookly.local';`,
    '-tAc'
  );
  const id = out.trim();
  if (!id) throw new Error('No se encontró el usuario prof.cristian@bookly.local');
  return id;
}

/** Id del profesional que la propia app usa (el del token en localStorage). */
async function appProfessionalId(page: Page): Promise<string> {
  const id = await page.evaluate(() => {
    const raw = localStorage.getItem('bookly.user');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { id?: string };
      return parsed.id ?? null;
    } catch {
      return null;
    }
  });
  if (!id) throw new Error('La sesión del profesional no tiene id en localStorage');
  return id;
}

/**
 * Espera a que el bloque de bloqueos termine de cargar.
 * El componente se pinta dentro de `/professional/schedule`.
 */
async function gotoBlocks(page: Page) {
  await page.goto('/professional/schedule');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('[data-od-id="agenda-blocks"]')).toBeVisible({ timeout: 15_000 });
  // El skeleton de carga ya no debe estar.
  await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 15_000 });
}

/** Borra los bloqueos del profesional que empiecen en la fecha dada. */
async function borrarBloqueosDe(fecha: string): Promise<void> {
  const id = await professionalId();
  await psql(
    `DELETE FROM bloqueo_agenda WHERE profesional_id='${id}' AND inicio::date='${fecha}';`
  );
}

/** Rango de pruebas: 2027-03-10, muy lejos de los datos del seed. */
const FECHA = '2027-03-10';
const START = `${FECHA}T09:00`;
const END = `${FECHA}T13:00`;

test.describe('Professional → Bloqueos de agenda (HU-05)', () => {
  // Cada test deja la tabla como la encontró, aunque falle a mitad.
  test.afterEach(async () => {
    await borrarBloqueosDe(FECHA);
  });

  test('los bloqueos cargan dentro del horario del profesional', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await expectOnPath(page, /\/professional/);

    const id = await professionalId();
    await gotoBlocks(page);

    // El id que usa la app para pedir los bloqueos es el del usuario
    // autenticado: debe coincidir con el de la base de datos.
    expect(await appProfessionalId(page)).toBe(id);

    // La sección de bloqueos está presente en la página de horario.
    await expect(page.getByRole('heading', { name: 'Bloqueos de agenda' })).toBeVisible();

    // Si el profesional no tiene bloqueos, se informa con el estado vacío.
    const bloques = page.locator('[data-od-id="agenda-blocks"] .block');
    if ((await bloques.count()) === 0) {
      await expect(page.getByText('No tienes bloqueos próximos.')).toBeVisible({ timeout: 10_000 });
      return;
    }

    // Si ya hay bloqueos (otro estado del seed), la lista los muestra.
    await expect(bloques.first()).toBeVisible();
  });

  test('crear un bloqueo lo agrega a la lista', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoBlocks(page);

    const bloqueados = page.locator('[data-od-id="agenda-blocks"] .block');
    // Contamos los bloques previos para poder borrar solo el nuestro.
    const previos = await bloqueados.count();

    // --- Creación por la UI -------------------------------------------
    const seccion = page.locator('[data-od-id="agenda-blocks"]');
    await seccion.getByLabel('Desde').fill(START);
    await seccion.getByLabel('Hasta').fill(END);
    await seccion.getByLabel('Motivo (opcional)').fill('Vacaciones E2E');

    await seccion.getByRole('button', { name: 'Bloquear' }).click();

    // Toast de éxito.
    await expect(page.getByText('Horario bloqueado.')).toBeVisible({ timeout: 10_000 });

    // El bloqueo aparece en la lista con su rango y su motivo.
    await expect(bloqueados).toHaveCount(previos + 1, { timeout: 10_000 });

    const nuevo = bloqueados.nth(previos);
    // La etiqueta es "mié, 10 mar · 09:00–13:00".
    await expect(nuevo.locator('strong')).toContainText('10', { timeout: 10_000 });
    await expect(nuevo.locator('strong')).toContainText('09:00');
    await expect(nuevo.locator('strong')).toContainText('13:00');
    await expect(nuevo.locator('.reason')).toHaveText('Vacaciones E2E');

    // Y quedó persistido en el backend con el rango que pide la API
    // (LocalDateTime "yyyy-MM-ddTHH:mm:ss").
    const id = await professionalId();
    const out = await psqlSafe(
      `SELECT inicio, fin, motivo FROM bloqueo_agenda WHERE profesional_id='${id}' AND inicio::date='${FECHA}';`,
      '-tAc'
    );
    expect(out).toContain('2027-03-10 09:00:00');
    expect(out).toContain('2027-03-10 13:00:00');
    expect(out).toContain('Vacaciones E2E');
  });

  test('se puede eliminar un bloqueo', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoBlocks(page);

    const bloqueados = page.locator('[data-od-id="agenda-blocks"] .block');
    const previos = await bloqueados.count();

    // --- Creación (para tener algo que borrar) -------------------------
    const seccion = page.locator('[data-od-id="agenda-blocks"]');
    await seccion.getByLabel('Desde').fill(START);
    await seccion.getByLabel('Hasta').fill(END);
    await seccion.getByLabel('Motivo (opcional)').fill('Bloqueo para eliminar E2E');
    await seccion.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByText('Horario bloqueado.')).toBeVisible({ timeout: 10_000 });
    await expect(bloqueados).toHaveCount(previos + 1, { timeout: 10_000 });

    // --- Borrado por la UI ---------------------------------------------
    const nuevo = bloqueados.nth(previos);
    await nuevo.getByRole('button', { name: /quitar|eliminar/i }).click();

    // Toast de éxito y el bloque desaparece de la lista.
    await expect(page.getByText('Bloqueo eliminado.')).toBeVisible({ timeout: 10_000 });
    await expect(bloqueados).toHaveCount(previos, { timeout: 10_000 });

    // Y no queda en el backend.
    const id = await professionalId();
    const out = await psqlSafe(
      `SELECT count(*) FROM bloqueo_agenda WHERE profesional_id='${id}' AND inicio::date='${FECHA}';`,
      '-tAc'
    );
    expect(out.trim()).toBe('0');
  });

  test('un rango invertido se rechaza en el cliente sin llamar a la API', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoBlocks(page);

    // Contamos las ESCRITURAS al endpoint de bloqueos para comprobar que
    // el formulario inválido NO consume el backend. El GET de carga inicial
    // no cuenta: no es una escritura.
    let escrituras = 0;
    await page.route('**/api/v1/horarios/*/bloqueos**', async (route) => {
      const metodo = route.request().method();
      if (metodo !== 'GET') escrituras += 1;
      await route.continue();
    });

    const seccion = page.locator('[data-od-id="agenda-blocks"]');
    const bloqueados = page.locator('[data-od-id="agenda-blocks"] .block');
    const previos = await bloqueados.count();

    await seccion.getByLabel('Desde').fill(END); // 13:00
    await seccion.getByLabel('Hasta').fill(START); // 09:00 → invertido

    await seccion.getByRole('button', { name: 'Bloquear' }).click();

    // El error se explica junto al formulario, no solo con un toast.
    await expect(page.getByText('El final debe ser posterior al inicio.')).toBeVisible({
      timeout: 10_000
    });

    // No se creó nada: la lista no crece.
    await page.waitForTimeout(800);
    expect(await bloqueados.count()).toBe(previos);

    // Y no se hizo ninguna escritura a la API de bloqueos.
    expect(escrituras, 'La validación del cliente debe evitar la llamada a la API').toBe(0);
  });
});
