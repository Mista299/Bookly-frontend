import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clearAuth, loginProfessional, expectOnPath } from './helpers';
import { psql, psqlSafe } from './db';

/**
 * HU-05 — Bloqueos de agenda del profesional.
 *
 * La página vive en `/professional/blocks` y trabaja con el id del usuario
 * autenticado (`$auth.user.id`), que es el mismo `id` de `app_user`,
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
 * Espera a que el listado de bloqueos termine de cargar.
 * La página pinta skeletons mientras pide los datos al backend.
 */
async function gotoBlocks(page: Page) {
  await page.goto('/professional/blocks');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Bloqueos de agenda.' })).toBeVisible({
    timeout: 15_000
  });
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

  test('la página de bloqueos carga y muestra el estado vacío', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await expectOnPath(page, /\/professional/);

    const id = await professionalId();
    await gotoBlocks(page);

    // El id que usa la app para pedir los bloqueos es el del usuario
    // autenticado: debe coincidir con el de la base de datos.
    expect(await appProfessionalId(page)).toBe(id);

    // Si el profesional no tiene bloqueos, la página muestra el estado vacío
    // con el texto exacto de la vista.
    const lista = page.locator('[data-od-id="professional-blocks-list"]');
    if ((await lista.count()) === 0) {
      await expect(
        page.getByRole('heading', { name: 'No tienes bloques programados.' })
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByText(
          'Cuando vacationes o cierres tu salon, bloquea esa franja para que deje de ofrecerse a tus clientes.'
        )
      ).toBeVisible();
      // Con el estado vacío no hay botón de eliminar.
      await expect(page.getByRole('button', { name: 'Eliminar' })).toHaveCount(0);
      return;
    }

    // Si ya hay bloqueos (otro estado del seed), la lista los muestra.
    await expect(lista).toBeVisible();
    await expect(lista.locator('.block')).not.toHaveCount(0);
  });

  test('crear un bloqueo lo agrega a la lista', async ({ page }) => {
    await clearAuth(page);
    await loginProfessional(page);
    await gotoBlocks(page);

    const bloqueados = page.locator('[data-od-id="professional-blocks-list"] .block');
    // Contamos los bloques previos para poder borrar solo el nuestro.
    const previos = await bloqueados.count();

    // --- Creación por la UI -------------------------------------------
    await page.getByRole('button', { name: 'Nuevo bloqueo' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Nuevo bloqueo' })).toBeVisible();

    await page.locator('#block-start').fill(START);
    await page.locator('#block-end').fill(END);
    await page.locator('#block-reason').fill('Vacaciones E2E');

    await page.getByRole('button', { name: 'Bloquear rango' }).click();

    // Toast de éxito.
    await expect(page.getByText('Bloqueo creado.')).toBeVisible({ timeout: 10_000 });

    // El bloqueo aparece en la lista con su rango y su motivo.
    const lista = page.locator('[data-od-id="professional-blocks-list"]');
    await expect(lista).toBeVisible({ timeout: 10_000 });
    await expect(bloqueados).toHaveCount(previos + 1, { timeout: 10_000 });

    const nuevo = bloqueados.nth(previos);
    // La etiqueta es "miércoles, 10 de marzo · 09:00–13:00".
    const rango = nuevo.locator('.block__range');
    await expect(rango).toContainText('10 de marzo', { timeout: 10_000 });
    await expect(rango).toContainText('09:00');
    await expect(rango).toContainText('13:00');
    await expect(nuevo.locator('.block__reason')).toHaveText('Vacaciones E2E');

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

    const bloqueados = page.locator('[data-od-id="professional-blocks-list"] .block');
    const previos = await bloqueados.count();

    // --- Creación (para tener algo que borrar) -------------------------
    await page.getByRole('button', { name: 'Nuevo bloqueo' }).click();
    await page.locator('#block-start').fill(START);
    await page.locator('#block-end').fill(END);
    await page.locator('#block-reason').fill('Bloqueo para eliminar E2E');
    await page.getByRole('button', { name: 'Bloquear rango' }).click();
    await expect(page.getByText('Bloqueo creado.')).toBeVisible({ timeout: 10_000 });
    await expect(bloqueados).toHaveCount(previos + 1, { timeout: 10_000 });

    // --- Borrado por la UI ---------------------------------------------
    const nuevo = bloqueados.nth(previos);
    await nuevo.getByRole('button', { name: 'Eliminar' }).click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Eliminar bloqueo' })).toBeVisible();
    await expect(page.getByText(/Se eliminará el bloqueo del/)).toBeVisible();

    await page.getByRole('button', { name: 'Sí, eliminar' }).click();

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

    // Contamos las peticiones al endpoint de bloqueos para comprobar que
    // el formulario inválido NO consume el backend.
    let peticiones = 0;
    await page.route('**/api/v1/horarios/*/bloqueos**', async (route) => {
      peticiones += 1;
      await route.continue();
    });

    await page.getByRole('button', { name: 'Nuevo bloqueo' }).click();
    await page.locator('#block-start').fill(END); // 13:00
    await page.locator('#block-end').fill(START); // 09:00 → invertido

    await page.getByRole('button', { name: 'Bloquear rango' }).click();

    // Mensaje de validación en línea junto al campo "Fin del bloqueo".
    await expect(page.getByText('El final debe ser posterior al inicio.')).toBeVisible({
      timeout: 10_000
    });
    // El modal sigue abierto: no se creó nada.
    await expect(page.getByRole('heading', { name: 'Nuevo bloqueo' })).toBeVisible();

    // Y no se hizo ninguna petición a la API de bloqueos.
    expect(peticiones, 'La validación del cliente debe evitar la llamada a la API').toBe(0);

    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
