import { test, expect, type Page } from '@playwright/test';
import {
  expectNoConsoleErrors,
  expectNoHorizontalOverflow,
  expectTouchTargets
} from './assertions';
import { clearAuth, expectOnPath, loginAdmin, loginCustomer } from './helpers';

/**
 * Suite de la pantalla admin de recursos físicos (HU-11).
 *
 * La página `/admin/resources` tiene tres bloques:
 *   A) LISTADO de los recursos: nombre + inventario ("N unidades") y los
 *      servicios con los que está asociado. Consume GET /api/v1/recursos.
 *   B) ALTA / EDICIÓN en un modal (nombre + cantidad). Valida en el cliente
 *      antes de llamar al backend y mapea los mensajes del backend al campo.
 *   C) ASOCIACIÓN servicio <-> recurso: un <Select> de servicios + una lista
 *      de checkboxes; al guardar llama a los endpoints de asignación.
 *
 * Todos los casos que necesitan un payload concreto mockean la API con
 * `page.route()`: así los tests son deterministas y no dejan datos en la
 * base de datos.
 */

/** Listado de recursos (HU-11). */
const RECURSOS_URL = '**/api/v1/recursos';

/** Listado de servicios (público, lo usa la página para asociar). */
const SERVICIOS_URL = '**/api/v1/servicios';

/** Asignaciones de recursos de un servicio. */
const ASIGNACIONES_URL = '**/api/v1/recursos/asignaciones/servicios/**';

/**
 * Mensaje que HU-11 exige para un inventario inválido. Es el que devuelve
 * el backend en `details.totalQuantity` y el que la pantalla valida en el
 * cliente antes de llamar a la API.
 */
const QUANTITY_ERROR = 'El inventario del recurso debe ser un número entero mayor a cero';

/** Recurso de ejemplo usado en los mocks del listado. */
const RECURSO_SILLON = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sillón de coloración',
  totalQuantity: 2,
  createdAt: '2026-11-01T10:00:00Z',
  updatedAt: '2026-11-01T10:00:00Z'
};

/** Segundo recurso de ejemplo (inventario 1 → "1 unidad"). */
const RECURSO_CABINA = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Cabina de uñas',
  totalQuantity: 1,
  createdAt: '2026-11-02T10:00:00Z',
  updatedAt: '2026-11-02T10:00:00Z'
};

/** Servicio de ejemplo para el bloque de asociación. */
const SERVICIO = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Manicura completa',
  description: 'Uñas, cutícula, esmaltado y reparación',
  category: 'Manos y Pies',
  durationMinutes: 60,
  price: 45,
  status: 'ACTIVO'
};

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

/** Mock del listado de servicios (la pantalla lo pide para el bloque C). */
async function mockServicios(page: Page, servicios: unknown[] = [SERVICIO]): Promise<void> {
  await page.route(SERVICIOS_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(servicios)
    })
  );
}

/**
 * Mock del listado de asignaciones de un servicio.
 *
 * El patrón solo cubre el listado
 * (`/recursos/asignaciones/servicios/{serviceId}`) y no la
 * asignación/desasignación
 * (`/recursos/asignaciones/servicios/{serviceId}/recursos/{resourceId}`),
 * que se mockea aparte en cada test que la exercise.
 */
async function mockAsignaciones(page: Page, resourceIds: string[] = []): Promise<void> {
  await page.route(ASIGNACIONES_URL, (route) => {
    const url = route.request().url();
    // Si es una asignación/desasignación, no la interceptamos aquí.
    if (/\/recursos\/[0-9a-f-]+$/i.test(url)) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(resourceIds)
    });
  });
}

/** Espera a que el listado de recursos termine de cargar. */
async function gotoResources(page: Page): Promise<void> {
  await page.goto('/admin/resources');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1, name: 'Recursos físicos.' })).toBeVisible({
    timeout: 15_000
  });
  // El skeleton de carga ya no debe estar.
  await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 15_000 });
}

test.describe('Admin → Recursos físicos (HU-11)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdminResilient(page);
  });

  test('la página carga y muestra el estado vacío', async ({ page }) => {
    // Listado vacío determinista: la base de datos puede tener recursos del
    // seed, así que se mockea el endpoint.
    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([])
      })
    );
    await mockServicios(page, []);

    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await gotoResources(page);

    // Encabezado de la pantalla.
    await expect(page.getByRole('heading', { level: 1, name: 'Recursos físicos.' })).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);

    // Bloque de listado.
    await expect(
      page.getByRole('heading', { name: 'Recursos registrados', exact: true })
    ).toBeVisible();

    // Estado vacío: título + explicación + llamada a la acción.
    await expect(page.getByRole('heading', { name: 'Aún no hay recursos' })).toBeVisible();
    await expect(
      page.getByText(
        'Un recurso es un elemento físico con capacidad limitada —por ejemplo, 1 equipo portátil o 2 cabinas de color— que se asigna a uno o varios servicios para que las reservas no se solapen.'
      )
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Crear recurso' })).toBeVisible();

    // Sin lista (el estado vacío reemplaza al <ul>).
    await expect(page.locator('[data-od-id="resources-list"]')).toHaveCount(0);

    // El bloque de asociación sigue visible.
    await expect(
      page.getByRole('heading', { name: 'Asociar recursos a un servicio', exact: true })
    ).toBeVisible();

    // Sin errores de consola.
    await page.waitForTimeout(500);
    expectNoConsoleErrors(errors);
  });

  test('lista los recursos existentes con su inventario', async ({ page }) => {
    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([RECURSO_SILLON, RECURSO_CABINA])
      })
    );
    await mockServicios(page, []);
    await mockAsignaciones(page);

    await gotoResources(page);

    // Ambos recursos aparecen con su nombre y su cantidad.
    const sillon = page.locator('[data-od-id="resources-list"] li.row');
    await expect(sillon).toHaveCount(2);

    const filaSillon = page.locator(`[data-od-id="resource-row-${RECURSO_SILLON.id}"]`);
    await expect(filaSillon).toBeVisible();
    await expect(filaSillon.locator('.row__name')).toHaveText('Sillón de coloración');
    await expect(filaSillon.locator('.row__meta')).toHaveText('2 unidades');

    const filaCabina = page.locator(`[data-od-id="resource-row-${RECURSO_CABINA.id}"]`);
    await expect(filaCabina).toBeVisible();
    await expect(filaCabina.locator('.row__name')).toHaveText('Cabina de uñas');
    // Inventario 1 → singular.
    await expect(filaCabina.locator('.row__meta')).toHaveText('1 unidad');

    // Sin servicios asociados, la fila lo dice explícitamente.
    await expect(filaSillon.locator('.row__services-empty')).toHaveText('Sin servicios asociados');

    // No hay estado vacío con recursos cargados.
    await expect(page.getByRole('heading', { name: 'Aún no hay recursos' })).toHaveCount(0);

    // Cada fila tiene su botón de edición.
    await expect(
      filaSillon.getByRole('button', { name: 'Editar Sillón de coloración' })
    ).toBeVisible();
  });

  test('crear un recurso lo agrega al listado con la cantidad en número', async ({ page }) => {
    // Un único handler para GET y POST: Playwright usa el último handler
    // registrado para una misma URL, así que registrarlos por separado
    // haría que el POST se comiera el GET.
    const cuerpoPost: { name?: unknown; totalQuantity?: unknown }[] = [];
    await page.route(RECURSOS_URL, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([RECURSO_SILLON])
        });
        return;
      }
      const raw = route.request().postData();
      cuerpoPost.push(raw ? (JSON.parse(raw) as { name?: unknown; totalQuantity?: unknown }) : {});
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Sillón de coloración',
          totalQuantity: 3,
          createdAt: '2026-11-20T10:00:00Z',
          updatedAt: '2026-11-20T10:00:00Z'
        })
      });
    });

    await mockServicios(page, []);
    await mockAsignaciones(page);

    await gotoResources(page);
    await expect(page.locator('[data-od-id="resources-list"] li.row')).toHaveCount(1);

    // Abrir el modal de alta.
    await page.getByRole('button', { name: 'Nuevo recurso' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('heading', { name: 'Nuevo recurso' })).toBeVisible();

    // Nombre y cantidad.
    await page.getByLabel('Nombre').fill('Sillón de coloración');
    await page.getByLabel('Cantidad disponible').fill('3');

    await page.getByRole('button', { name: 'Crear recurso' }).last().click();

    // El modal se cierra y el recurso nuevo aparece en la lista.
    await expect(modal).toHaveCount(0);
    await expect(page.locator('[data-od-id="resources-list"] li.row')).toHaveCount(2);
    await expect(page.getByText('3 unidades')).toBeVisible();

    // Toast de éxito.
    await expect(page.locator('.toast--success').first()).toBeVisible();

    // --- Regresión: el body enviado es { name, totalQuantity } y la
    // cantidad viaja como NÚMERO, no como cadena.
    expect(cuerpoPost.length).toBe(1);
    const enviado = cuerpoPost[0];
    expect(enviado.name).toBe('Sillón de coloración');
    expect(typeof enviado.totalQuantity).toBe('number');
    expect(enviado.totalQuantity).toBe(3);
  });

  test('una cantidad de 0 se rechaza en el cliente sin llamar al backend', async ({ page }) => {
    // Un único handler: registramos el listado y el conteo de peticiones
    // juntos para que el GET no se escape al backend real.
    const peticiones: { method: string; url: string }[] = [];
    await page.route('**/api/v1/recursos**', async (route) => {
      peticiones.push({
        method: route.request().method(),
        url: route.request().url()
      });
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([RECURSO_SILLON])
        });
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Recurso inválido',
          totalQuantity: 0
        })
      });
    });
    await mockServicios(page, []);
    await mockAsignaciones(page);

    await gotoResources(page);
    await expect(page.locator('[data-od-id="resources-list"] li.row')).toHaveCount(1);

    const antesDeGuardar = peticiones.length;

    await page.getByRole('button', { name: 'Nuevo recurso' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await page.getByLabel('Nombre').fill('Recurso inválido');
    await page.getByLabel('Cantidad disponible').fill('0');

    await page.getByRole('button', { name: 'Crear recurso' }).last().click();

    // El mensaje de validación exacto de la pantalla.
    await expect(
      page.getByText('El inventario del recurso debe ser un número entero mayor a cero')
    ).toBeVisible();

    // El campo queda marcado como inválido y el modal sigue abierto.
    await expect(page.getByLabel('Cantidad disponible')).toHaveAttribute('aria-invalid', 'true');
    await expect(modal).toBeVisible();

    // Ninguna petición nueva: la validación cortó antes del backend.
    expect(peticiones.length).toBe(antesDeGuardar);
    expect(peticiones.some((p) => p.method === 'POST')).toBe(false);
  });

  test('una cantidad vacía también se rechaza en el cliente', async ({ page }) => {
    const peticiones: { method: string }[] = [];
    await page.route('**/api/v1/recursos**', async (route) => {
      peticiones.push({ method: route.request().method() });
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([])
        });
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Recurso sin cantidad',
          totalQuantity: 1
        })
      });
    });
    await mockServicios(page, []);
    await mockAsignaciones(page);

    await gotoResources(page);

    await page.getByRole('button', { name: 'Nuevo recurso' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await page.getByLabel('Nombre').fill('Recurso sin cantidad');
    await page.getByLabel('Cantidad disponible').fill('');

    await page.getByRole('button', { name: 'Crear recurso' }).last().click();

    // El mensaje para cantidad vacía (distinto del de cantidad inválida).
    await expect(page.getByText('La cantidad disponible es obligatoria.')).toBeVisible();
    await expect(modal).toBeVisible();

    expect(peticiones.some((p) => p.method === 'POST')).toBe(false);
  });

  test('el mensaje del backend sobre la cantidad se muestra al usuario', async ({ page }) => {
    await page.route(RECURSOS_URL, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([])
        });
        return;
      }
      // El backend rechaza la cantidad con 400 y el mensaje de HU-11.
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          errorCode: 'VALIDATION_ERROR',
          message: 'El request contiene datos inválidos',
          details: { totalQuantity: QUANTITY_ERROR },
          status: 400
        })
      });
    });

    await mockServicios(page, []);
    await mockAsignaciones(page);

    await gotoResources(page);

    await page.getByRole('button', { name: 'Nuevo recurso' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await page.getByLabel('Nombre').fill('Sillón de coloración');
    await page.getByLabel('Cantidad disponible').fill('2');

    await page.getByRole('button', { name: 'Crear recurso' }).last().click();

    // El mensaje exacto de HU-11 aparece en el campo de la cantidad.
    await expect(
      page.getByText('El inventario del recurso debe ser un número entero mayor a cero')
    ).toBeVisible();

    // El modal sigue abierto para corregir el valor.
    await expect(modal).toBeVisible();

    // Y el usuario también recibe un aviso (toast) del error del backend.
    await expect(page.locator('.toast--danger').first()).toBeVisible();

    // No se creó ningún recurso.
    await expect(page.locator('[data-od-id="resources-list"]')).toHaveCount(0);
  });

  test('asignar un recurso a un servicio llama al endpoint de asignación', async ({ page }) => {
    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([RECURSO_SILLON, RECURSO_CABINA])
      })
    );
    await mockServicios(page, [SERVICIO]);
    // El servicio aún no tiene recursos asignados.
    await mockAsignaciones(page, []);

    const asignacionesPeticiones: { method: string; url: string }[] = [];
    await page.route(
      '**/api/v1/recursos/asignaciones/servicios/**/recursos/**',
      async (route) => {
        asignacionesPeticiones.push({
          method: route.request().method(),
          url: route.request().url()
        });
        await route.fulfill({ status: 201, contentType: 'application/json', body: '' });
      }
    );

    await gotoResources(page);

    // Bloque de asociación.
    await expect(
      page.getByRole('heading', { name: 'Asociar recursos a un servicio', exact: true })
    ).toBeVisible();

    // Sin servicio elegido, la pantalla lo dice.
    await expect(page.getByText('Selecciona un servicio para ver sus recursos.')).toBeVisible();

    // Elegir el servicio.
    await page.getByLabel('Servicio', { exact: true }).selectOption(SERVICIO.id);

    // Aparecen los checkboxes de los recursos.
    const checkboxes = page.locator('.link__list input.check__input');
    await expect(checkboxes).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Recursos del servicio' })).toBeVisible();

    // Ninguno marcado todavía.
    await expect(checkboxes.nth(0)).not.toBeChecked();
    await expect(checkboxes.nth(1)).not.toBeChecked();

    // Marcar "Sillón de coloración".
    await page.locator('.link__list .check', { hasText: 'Sillón de coloración' }).click();
    await expect(checkboxes.nth(0)).toBeChecked();

    // Guardar.
    await page.getByRole('button', { name: 'Guardar asociación' }).click();

    // La petición va a la URL correcta.
    await expect.poll(() => asignacionesPeticiones.length, { timeout: 10_000 }).toBe(1);
    const peticion = asignacionesPeticiones[0];
    expect(peticion.method).toBe('POST');
    expect(peticion.url).toContain(
      `/api/v1/recursos/asignaciones/servicios/${SERVICIO.id}/recursos/${RECURSO_SILLON.id}`
    );

    // Confirmación al usuario.
    await expect(page.locator('.toast--success').first()).toBeVisible();
  });

  test('desasignar un recurso llama al endpoint de borrado', async ({ page }) => {
    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([RECURSO_SILLON])
      })
    );
    await mockServicios(page, [SERVICIO]);
    // El servicio ya tiene el sillón asignado.
    await mockAsignaciones(page, [RECURSO_SILLON.id]);

    const asignacionesPeticiones: { method: string; url: string }[] = [];
    await page.route(
      '**/api/v1/recursos/asignaciones/servicios/**/recursos/**',
      async (route) => {
        asignacionesPeticiones.push({
          method: route.request().method(),
          url: route.request().url()
        });
        await route.fulfill({ status: 204, contentType: 'application/json', body: '' });
      }
    );

    await gotoResources(page);

    await page.getByLabel('Servicio', { exact: true }).selectOption(SERVICIO.id);

    const checkbox = page.locator('.link__list input.check__input').first();
    await expect(checkbox).toBeChecked();

    // Desmarcar.
    await page.locator('.link__list .check', { hasText: 'Sillón de coloración' }).click();
    await expect(checkbox).not.toBeChecked();

    await page.getByRole('button', { name: 'Guardar asociación' }).click();

    await expect.poll(() => asignacionesPeticiones.length, { timeout: 10_000 }).toBe(1);
    const peticion = asignacionesPeticiones[0];
    expect(peticion.method).toBe('DELETE');
    expect(peticion.url).toContain(
      `/api/v1/recursos/asignaciones/servicios/${SERVICIO.id}/recursos/${RECURSO_SILLON.id}`
    );
  });

  test('un cliente no puede ver la página de recursos', async ({ page }) => {
    await clearAuth(page);
    await loginCustomer(page);
    await expectOnPath(page, /\/customer/);

    // Contamos las peticiones al listado de recursos: un cliente no debe
    // llegar a pedirlos con una sesión sin permisos.
    const peticiones: string[] = [];
    await page.route('**/api/v1/recursos**', async (route) => {
      peticiones.push(`${route.request().method()} ${route.request().url()}`);
      await route.continue();
    });

    await page.goto('/admin/resources');
    await page.waitForLoadState('networkidle');

    // El layout de admin expulsa al cliente a su propio panel.
    await expectOnPath(page, /\/customer/);

    // La lista de recursos NO se renderiza.
    await expect(page.locator('[data-od-id="resources-list"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Recursos físicos.' })).toHaveCount(0);
    await expect(page.getByText('Recursos registrados')).toHaveCount(0);

    // Tampoco se ven nombres de recursos: la pantalla no se montó.
    await expect(page.getByText('Sillón de coloración')).toHaveCount(0);
    await expect(page.getByText('Cabina de uñas')).toHaveCount(0);

    // Y no se pidió el listado de recursos al backend con el token del
    // cliente (el layout corta antes de montar la página).
    expect(peticiones.some((p) => p.startsWith('GET'))).toBe(false);
  });

  test('la página de recursos es usable en móvil', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });

    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([RECURSO_SILLON, RECURSO_CABINA])
      })
    );
    await mockServicios(page, [SERVICIO]);
    await mockAsignaciones(page);

    await gotoResources(page);

    // Sin scroll horizontal.
    await expectNoHorizontalOverflow(page);

    // Los controles interactivos respetan el objetivo táctil de 44px.
    await expectTouchTargets(page);

    // Los elementos clave siguen visibles y utilizables.
    await expect(page.getByRole('heading', { level: 1, name: 'Recursos físicos.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nuevo recurso' })).toBeVisible();
    await expect(page.getByLabel('Servicio', { exact: true })).toBeVisible();
  });

  test('sin errores de consola', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.route(RECURSOS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([RECURSO_SILLON])
      })
    );
    await mockServicios(page, [SERVICIO]);
    await mockAsignaciones(page);

    await gotoResources(page);
    await expect(page.locator('[data-od-id="resources-list"] li.row')).toHaveCount(1);

    // Abrir y cerrar el modal también debe estar limpio.
    await page.getByRole('button', { name: 'Nuevo recurso' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.waitForTimeout(800);
    expectNoConsoleErrors(errors);
  });
});
