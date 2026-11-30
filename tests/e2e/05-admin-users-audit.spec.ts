import { test, expect } from '@playwright/test';
import { clearAuth, loginAdmin } from './helpers';
import { psql } from './db';

test.describe('Admin → Usuarios / Roles / Auditoría', () => {
  test('buscar usuarios lista los del seed', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    // La gestión de usuarios vive ahora en /admin/roles: se busca por correo
    // o nombre y se asigna el rol. (/admin/users ya no existe.)
    await page.goto('/admin/roles');

    // La búsqueda del backend ordena por nombre completo y limita a 10
    // resultados, así que cada usuario del seed se localiza por su nombre.
    const buscar = page.getByLabel('Buscar usuario');
    await expect(buscar).toBeVisible({ timeout: 15_000 });
    for (const nombre of ['María Restrepo', 'Juan Pérez', 'Ana Sánchez', 'Pedro Gómez']) {
      await buscar.fill(nombre);
      await expect
        .poll(async () => page.locator('.results .result__name').allTextContents(), {
          timeout: 15_000
        })
        .toContain(nombre);
    }
  });

  test('búsqueda sin coincidencias informa que no encontró usuarios', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/roles');
    await page.getByLabel('Buscar usuario').fill('zzzzzzz-no-existe');
    await expect(page.getByText(/No encontramos usuarios/i)).toBeVisible({ timeout: 8_000 });
  });

  test('seleccionar un usuario muestra el selector de nuevo rol', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/roles');
    // "Ana Sánchez" es CUSTOMER: puede recibir cualquiera de los tres roles.
    await page.getByLabel('Buscar usuario').fill('Ana Sánchez');
    await page.getByText('Ana Sánchez').first().click();
    // El select debe tener 3 opciones (texto en español)
    const select = page.getByLabel('Nuevo rol');
    await expect(select).toBeVisible({ timeout: 8_000 });
    const options = await select.locator('option').allTextContents();
    expect(options).toEqual(expect.arrayContaining(['Cliente', 'Profesional', 'Administrador']));
  });

  test('un profesional con perfil no puede recibir otro rol', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/roles');
    // "Juan Pérez" es PROFESSIONAL con perfil: la app solo le ofrece ese rol.
    await page.getByLabel('Buscar usuario').fill('juan');
    await page.getByText('Juan Pérez').first().click();
    const select = page.getByLabel('Nuevo rol');
    await expect(select).toBeVisible({ timeout: 8_000 });
    const options = await select.locator('option').allTextContents();
    expect(options).toEqual(['Profesional']);
    await expect(
      page.getByText(/no se puede cambiar a otro rol/i)
    ).toBeVisible({ timeout: 8_000 });
  });

  test('asignar un rol a un cliente informa el cambio', async ({ page }) => {
    await clearAuth(page);
    // Se crea una cuenta de cliente propia para esta prueba: cambiar el rol
    // de un usuario del seed es irreversible (el backend crea un perfil de
    // profesional y ya no deja cambiar el rol otra vez).
    const email = `e2e+rol+${Date.now()}@bookly.local`;
    try {
      await page.goto('/register');
      await page.waitForLoadState('networkidle', { timeout: 15_000 });
      const crear = page.getByRole('button', { name: 'Crear cuenta' });
      await expect(crear).toBeVisible({ timeout: 15_000 });
      await page.getByLabel('Nombre completo').fill('E2E Cambio de Rol');
      await page.getByLabel('Correo electrónico').fill(email);
      await page.getByRole('textbox', { name: 'Contraseña' }).fill('Admin123!Pass');
      await crear.click();
      await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });

      await loginAdmin(page);
      await page.goto('/admin/roles');
      await page.getByLabel('Buscar usuario').fill(email);
      await expect
        .poll(async () => page.locator('.results .result__name').allTextContents(), {
          timeout: 15_000
        })
        .toContain('E2E Cambio de Rol');
      await page.getByText('E2E Cambio de Rol').first().click();
      await page.getByLabel('Nuevo rol').selectOption('PROFESSIONAL');
      await page.getByLabel('Especialidad').fill('Peluquería');
      await page.getByRole('button', { name: 'Asignar rol' }).click();
      await expect(
        page.getByText(/E2E Cambio de Rol .* ahora tiene el rol/i)
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      // Se deshace el cambio: el perfil de profesional bloquea cualquier
      // reasignación de rol y dejaría la cuenta huérfana para el resto de la
      // suite (el global-setup no puede borrarla por la FK de `profesionales`).
      await psql(
        `DELETE FROM profesional_servicio WHERE profesional_id=(SELECT id FROM app_user WHERE email='${email}');` +
          ` DELETE FROM profesionales WHERE id=(SELECT id FROM app_user WHERE email='${email}');` +
          ` UPDATE app_user SET role='CUSTOMER' WHERE email='${email}';` +
          ` DELETE FROM app_user WHERE email='${email}';`
      ).catch(() => undefined);
    }
  });

  test('auditoría muestra las entradas del seed', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/audit');
    await page.waitForLoadState('networkidle');
    // Filtros visibles: la app usa chips de periodo y de tipo de acción.
    await expect(page.getByRole('group', { name: 'Periodo' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Tipo de acción' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Últimos 30 días' })).toBeVisible();
    await expect(page.locator('[data-od-id="admin-audit"] .entry').first()).toBeVisible({
      timeout: 15_000
    });

    // El filtro de tipo de acción es del lado del cliente y se aplica SOLO a
    // la página cargada (50 entradas): con "Todas" la primera página mezcla
    // tipos, y al elegir un tipo solo quedan las entradas de ese tipo.
    await filtrarPorAccion(page, 'BOOKING_CREATED');
    await filtrarPorAccion(page, 'ROLE_CHANGED');
  });

  test('el filtro de tipo de acción acota la página actual a ese tipo', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/audit');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-od-id="admin-audit"] .entry').first()).toBeVisible({
      timeout: 15_000
    });

    // Con "Todas" hay entradas de varios tipos.
    const tipos = await page.locator('.entry__badge').allTextContents();
    expect(new Set(tipos).size).toBeGreaterThan(1);

    // Al filtrar por "Reservas creadas", todas las entradas que quedan son de
    // ese tipo (o la página se queda vacía si ese tipo no cae en la página
    // actual: el filtro no consulta al backend).
    await page
      .getByRole('group', { name: 'Tipo de acción' })
      .getByRole('button', { name: 'Reservas creadas' })
      .click();
    await page.waitForTimeout(800);
    const visibles = await page.locator('.entry__badge').allTextContents();
    for (const badge of visibles) {
      expect(badge).toBe('Reserva creada');
    }
  });

  test('las reservas canceladas del seed se encuentran paginando el log', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/audit');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-od-id="admin-audit"] .entry').first()).toBeVisible({
      timeout: 15_000
    });

    // El rango por defecto son las últimas 24 h, y las reservas canceladas
    // del seed son más antiguas: se amplía a 30 días.
    await page.getByRole('group', { name: 'Periodo' })
      .getByRole('button', { name: 'Últimos 30 días' })
      .click();
    await page.waitForTimeout(3000);

    // Las cancelaciones son poco frecuentes frente a las consultas de
    // reportes, así que no necesariamente caen en la primera página: la
    // pantalla trae un filtro por tipo de acción, que es la forma de
    // encontrarlas.
    await page.getByRole('group', { name: 'Tipo de acción' })
      .getByRole('button', { name: 'Reservas canceladas' })
      .click();
    await page.waitForTimeout(3000);

    const badges = await page.locator('.entry__badge').allTextContents();
    expect(badges.length, 'El seed genera reservas canceladas en la bitácora').toBeGreaterThan(0);
    for (const badge of badges) {
      expect(badge).toBe('Reserva cancelada');
    }
  });

  test('auditoría paginación funciona', async ({ page }) => {
    await clearAuth(page);
    await loginAdmin(page);
    await page.goto('/admin/audit');
    await page.waitForLoadState('networkidle');
    // El log de auditoría tiene muchas entradas, así que hay más de una
    // página: el pager debe estar visible y paginationar de verdad.
    await expect(page.getByText(/Página \d+ de \d+/).first()).toBeVisible({ timeout: 15_000 });

    const paginaAntes = await leerPaginaActual(page);
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect
      .poll(() => leerPaginaActual(page), { timeout: 15_000 })
      .not.toBe(paginaAntes);
  });
});

/** Lee el número de página que muestra el pager. */
async function leerPaginaActual(page: import('@playwright/test').Page): Promise<string> {
  const etiqueta = await page.getByText(/Página \d+ de \d+/).first().textContent();
  return (etiqueta ?? '').trim();
}

/**
 * Aplica el filtro de tipo de acción y comprueba que queda al menos una
 * entrada de ese tipo. El filtro es del lado del cliente (el backend solo
 * pagina), por eso la pantalla recarga el log completo al cambiarlo.
 */
async function filtrarPorAccion(page: import('@playwright/test').Page, accion: string) {
  await page
    .getByRole('group', { name: 'Tipo de acción' })
    .getByRole('button', { name: etiquetaDeFiltro(accion) })
    .click();
  await expect(
    page.locator('.entry__badge', { hasText: etiquetaDeBadge(accion) }).first()
  ).toBeVisible({ timeout: 15_000 });
}

/** Etiqueta del chip de filtro (plurales). */
function etiquetaDeFiltro(accion: string): string {
  if (accion === 'BOOKING_CREATED') return 'Reservas creadas';
  if (accion === 'BOOKING_CANCELLED') return 'Reservas canceladas';
  if (accion === 'ROLE_CHANGED') return 'Cambios de rol';
  if (accion === 'REPORT_VIEWED') return 'Consultas de reportes';
  return accion;
}

/** Etiqueta de la insignia de cada entrada (singulares). */
function etiquetaDeBadge(accion: string): string {
  if (accion === 'BOOKING_CREATED') return 'Reserva creada';
  if (accion === 'BOOKING_CANCELLED') return 'Reserva cancelada';
  if (accion === 'ROLE_CHANGED') return 'Cambio de rol';
  if (accion === 'REPORT_VIEWED') return 'Consulta de reporte';
  return accion;
}
