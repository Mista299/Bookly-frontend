import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { clearAuth, loginAdmin } from './helpers';
import { psql } from './db';

/**
 * Escribe en un buscador y espera a que la app reaccione.
 *
 * La app renderiza en el cliente (ssr = false) y el buscador usa
 * `bind:value`: si el `fill()` programático ocurre justo antes de que
 * Svelte conecte el listener, el valor queda en el DOM pero el estado no
 * cambia y la lista no se filtra. Para que el test no dependa de esa
 * carrera, se escribe con teclas reales (que Svelte no puede ignorar) y, si
 * aun así no hay reacción, se reintenta.
 */
async function escribirEnBuscador(
  page: Page,
  buscador: Locator,
  texto: string,
  reacted: () => Promise<boolean>
): Promise<void> {
  for (let intento = 0; intento < 3; intento++) {
    await buscador.click();
    await buscador.press('ControlOrMeta+a');
    await buscador.press('Backspace');
    await buscador.pressSequentially(texto, { delay: 30 });
    try {
      await expect.poll(reacted, { timeout: 10_000 }).toBe(true);
      return;
    } catch {
      // La app todavía no reaccionó: se reintenta.
    }
  }
  throw new Error(`El buscador no reaccionó a "${texto}"`);
}

test.describe('Admin → Servicios', () => {
  test('admin entra vía MFA setup y llega a /admin', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await expect(page).toHaveURL(/\/admin/, { timeout: 15_000 });
  });

  test('overview de admin muestra conteos de servicios', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await expect(page.getByText('Servicios publicados')).toBeVisible();
    await expect(page.getByText('En pausa')).toBeVisible();
  });

  test('lista de servicios con filtros y búsqueda', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/services');
    // La app renderiza en el cliente: se espera al catálogo antes de filtrar.
    await expect(page.locator('[data-od-id="services-list"] .row').first()).toBeVisible({
      timeout: 15_000
    });
    await expect(page.getByText('Corte clásico')).toBeVisible();
    await expect(page.getByText('Tinte y color')).toBeVisible();
    // Filtrar por inactivos: el seed deja varios servicios en INACTIVO
    // (Tinte y color, Masaje relajante, Keratinoplastia antigua, Tinte fantasy)
    // y ninguno de los activos puede aparecer en la lista.
    await page.getByRole('button', { name: 'Inactivos' }).click();
    await expect
      .poll(async () => page.locator('[data-od-id="services-list"] .row__name').allTextContents(), {
        timeout: 10_000
      })
      .toContain('Tinte y color');
    const inactivos = await page.locator('[data-od-id="services-list"] .row__name').allTextContents();
    expect(inactivos).not.toContain('Corte clásico');
    expect(inactivos).not.toContain('Manicura completa');
    await expect(page.getByText('Corte clásico')).not.toBeVisible();
  });

  test('la búsqueda del catálogo filtra por nombre', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/services');
    // La app renderiza en el cliente: se espera al catálogo antes de escribir.
    await expect(page.locator('[data-od-id="services-list"] .row').first()).toBeVisible({
      timeout: 15_000
    });
    const buscar = page.getByRole('searchbox', { name: 'Buscar servicios' });
    await expect(buscar).toBeVisible();
    const nombres = () => page.locator('[data-od-id="services-list"] .row__name').allTextContents();
    // La búsqueda mira nombre, categoría y descripción: "corte clásico" es
    // único en el catálogo.
    await escribirEnBuscador(page, buscar, 'corte clásico', async () => {
      const lista = await nombres();
      return lista.length === 1 && lista[0] === 'Corte clásico';
    });
    await expect.poll(nombres).toEqual(['Corte clásico']);
    // Sin coincidencias aparece el estado vacío.
    await escribirEnBuscador(page, buscar, 'zzzz-no-existe', async () => {
      const lista = await nombres();
      return lista.length === 0;
    });
    await expect(page.getByText('Sin resultados')).toBeVisible({ timeout: 10_000 });
  });

  test('crear servicio con validaciones', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/services/new');
    const enviar = page.getByRole('button', { name: 'Crear servicio' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    // Validación 1-480 y precio > 0
    await page.getByLabel('Nombre').fill('E2E Servicio');
    await page.getByLabel('Categoría').selectOption({ label: 'Barbería' });
    await page.getByLabel('Duración (minutos)').fill('0');
    await page.getByLabel('Precio (COP)').fill('0');
    await enviar.click();
    await expect(page.getByText(/La duración debe estar entre 1 y 480/i)).toBeVisible();
    await expect(page.getByText(/El precio debe ser mayor a 0/i)).toBeVisible();
    // No se navega al detalle porque la validación bloquea el envío.
    await expect(page).toHaveURL(/\/admin\/services\/new$/);
  });

  test('crear servicio válido redirige al detalle', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/services/new');
    const enviar = page.getByRole('button', { name: 'Crear servicio' });
    await expect(enviar).toBeVisible({ timeout: 15_000 });
    const uniqueName = `E2E Test Service ${Date.now()}`;
    try {
      await page.getByLabel('Nombre').fill(uniqueName);
      await page.getByLabel('Categoría').selectOption({ label: 'Barbería' });
      await page.getByLabel('Duración (minutos)').fill('45');
      await page.getByLabel('Precio (COP)').fill('30000');
      await enviar.click();
      await expect(page).toHaveURL(/\/admin\/services\/[^/]+$/, { timeout: 10_000 });
      await expect(page.getByRole('heading', { name: uniqueName })).toBeVisible();
    } finally {
      // El servicio se crea de verdad en la base de datos. Sin esta limpieza
      // el catálogo de desarrollo se llena de servicios "E2E Test Service" y el
      // conteo de servicios le cambia al usuario del bot mientras conversa.
      await psql(
        `DELETE FROM servicio_recurso WHERE servicio_id=(SELECT id FROM servicios WHERE nombre='${uniqueName}');` +
          ` DELETE FROM profesional_servicio WHERE servicio_id=(SELECT id FROM servicios WHERE nombre='${uniqueName}');` +
          ` DELETE FROM servicios WHERE nombre='${uniqueName}';`
      ).catch(() => undefined);
    }
  });

  test('detalle de servicio muestra los datos cargados del catálogo', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    // Buscar el link al servicio "Corte clásico"
    await page.goto('/admin/services');
    await page.getByRole('link', { name: 'Corte clásico' }).first().click();
    await expect(page).toHaveURL(/\/admin\/services\/[^/]+$/);
    // El formulario de edición viene precargado con el servicio.
    await expect(page.getByLabel('Nombre')).toHaveValue('Corte clásico');
    await expect(page.getByLabel('Duración (minutos)')).toHaveValue('45');
    await expect(page.getByLabel('Precio (COP)')).not.toHaveValue('');
  });

  test('la asignación de profesionales a un servicio vive en /admin/professionals', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/professionals');
    // La asignación se hace desde la ficha del profesional (modal "Servicios"),
    // no desde el detalle del servicio.
    const card = page.locator('[data-od-id="professionals-list"] li', { hasText: 'Cristian López' }).first();
    await card.getByRole('button', { name: 'Servicios' }).click();
    const dialogo = page.getByRole('dialog');
    await expect(dialogo).toBeVisible({ timeout: 10_000 });
    await expect(dialogo.getByRole('heading', { name: /Servicios de Cristian López/i })).toBeVisible();
    // Los servicios del catálogo se pueden marcar.
    await expect(dialogo.getByText('Corte clásico')).toBeVisible();
  });
});
