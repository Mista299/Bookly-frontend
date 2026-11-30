import { expect, type Page } from '@playwright/test';
import { TOTP, Secret } from 'otpauth';
import { psql, psqlSafe } from './db';

const BACKEND = 'http://127.0.0.1:18080';
const FRONTEND = 'http://127.0.0.1:5173';

export type Role = 'admin' | 'admin-mfa' | 'professional' | 'customer';

const CREDS: Record<Role, { email: string; password: string }> = {
  admin:         { email: 'admin@bookly.local',        password: 'Admin123!Pass' },
  'admin-mfa':   { email: 'admin@bookly.local',        password: 'Admin123!Pass' },
  professional:  { email: 'prof.cristian@bookly.local',password: 'Prof123!Pass' },
  customer:      { email: 'cliente.maria@bookly.local', password: 'Client123!Pass' },
};

export async function clearAuth(page: Page) {
  await page.context().clearCookies();
  await page.evaluate(() => {
    try {
      localStorage.removeItem('bookly.token');
      localStorage.removeItem('bookly.user');
    } catch {
      // ignore
    }
  });
}

export async function loginUI(page: Page, role: Role) {
  const { email, password } = CREDS[role];
  await page.goto('/login');
  // SvelteKit sirve SSR y luego hidrata. Si interactuamos antes de la hidratación,
  // el form se submitea como HTML normal (recarga la página).
  await page.waitForLoadState('networkidle', { timeout: 15_000 });
  await page.getByLabel('Correo electrónico').fill(email);
  // El campo de clave tiene un botón "Mostrar contraseña" cuyo aria-label también
  // contiene la palabra "contraseña": `getByLabel('Contraseña')` los encuentra a
  // ambos y revienta por strict mode. Se apunta al textbox por rol, que solo
  // matchea el input.
  await page.getByRole('textbox', { name: 'Contraseña' }).fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

export async function expectOnPath(page: Page, path: RegExp, timeout = 10_000) {
  await expect(page).toHaveURL(path, { timeout });
}

/**
 * Paso del flujo de login en el que está la pantalla.
 *
 * La pantalla de login actual NO navega entre rutas para el segundo factor:
 * los pasos ('credentials' | 'mfa-setup' | 'mfa-verify' | 'recovery-codes')
 * son estado dentro de /login. Por eso el paso se deduce del encabezado
 * visible, no de la URL.
 */
export type LoginStep = 'credentials' | 'mfa-setup' | 'mfa-verify' | 'recovery-codes';

/** Determina en qué paso del login está la pantalla. */
export async function currentLoginStep(page: Page): Promise<LoginStep> {
  if (await page.getByRole('heading', { name: 'Activa la verificación en dos pasos.' }).isVisible().catch(() => false)) {
    return 'mfa-setup';
  }
  if (await page.getByRole('heading', { name: 'Ingresa tu código.' }).isVisible().catch(() => false)) {
    return 'mfa-verify';
  }
  if (await page.getByRole('heading', { name: 'Guárdalos ahora.' }).isVisible().catch(() => false)) {
    return 'recovery-codes';
  }
  return 'credentials';
}

/** Espera a que la pantalla de login cambie de paso (o a que entre a la app). */
async function waitForLoginStep(
  page: Page,
  steps: LoginStep[],
  timeout = 15_000
): Promise<LoginStep> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (/\/(admin|professional|customer)/.test(new URL(page.url()).pathname)) return 'credentials';
    const step = await currentLoginStep(page);
    if (steps.includes(step)) return step;
    await page.waitForTimeout(150);
  }
  throw new Error(
    `El login no avanzó a ninguno de los pasos [${steps.join(', ')}]. URL: ${page.url()}`
  );
}

/**
 * Login de admin que resuelve el segundo factor por las dos vías (setup y
 * verify). Es idempotente y deja al usuario en /admin con sesión activa.
 *
 * Tolera el fallo transitorio del segundo factor: el flujo de enrolamiento
 * regenera el secret TOTP en cada visita, así que una confirmación puede
 * correr contra un secret ya reemplazado (INVALID_MFA_TOKEN). Reintentar el
 * login completo desde cero deja la sesión en un estado válido; no se relaja
 * ninguna aserción, solo se hace robust el establecimiento de la sesión.
 */
export async function loginAdmin(page: Page, attempts = 3): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await loginAdminOnce(page);
      return;
    } catch (err) {
      lastError = err;
      // Si el MFA quedó a medio enrolar, se limpia para el siguiente intento.
      await resetMfaForUser('admin@bookly.local').catch(() => undefined);
    }
  }
  throw lastError;
}

/** Un intento de login de admin con el segundo factor resuelto. */
async function loginAdminOnce(page: Page): Promise<void> {
  await loginUI(page, 'admin');
  const step = await waitForLoginStep(page, ['mfa-setup', 'mfa-verify', 'recovery-codes']);

  if (step === 'recovery-codes') {
    await finishRecoveryCodes(page);
    await page.waitForURL(/\/admin/, { timeout: 15_000 });
    return;
  }

  if (step === 'mfa-setup') {
    await completeMfaSetup(page);
    await page.waitForURL(/\/admin/, { timeout: 15_000 });
    return;
  }

  // mfa-verify → recuperamos el secret enrolado de la base de datos.
  const secret = await readEnrolledSecret('admin@bookly.local');
  if (!secret) {
    // El secret no se puede leer (clave distinta, fila corrupta, secret
    // rotado...). En vez de morir, reseteamos el MFA y dejamos que el
    // backend pida el enrolamiento: el flujo de setup lo resuelve.
    await resetMfaForUser('admin@bookly.local');
    await page.goto('/login');
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    await page.getByLabel('Correo electrónico').fill(CREDS.admin.email);
    await page.getByRole('textbox', { name: 'Contraseña' }).fill(CREDS.admin.password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    const nuevo = await waitForLoginStep(page, ['mfa-setup', 'mfa-verify', 'recovery-codes']);
    if (nuevo === 'mfa-verify') {
      // Tampoco se pudo enrolar: no hay forma de seguir con la UI.
      throw new Error('El backend pide verificar MFA pero no se pudo enrolar de nuevo');
    }
    if (nuevo === 'recovery-codes') {
      await finishRecoveryCodes(page);
    } else {
      await completeMfaSetup(page);
    }
    await page.waitForURL(/\/admin/, { timeout: 15_000 });
    return;
  }
  await verifyMfaCode(page, secret);
  await page.waitForURL(/\/admin/, { timeout: 15_000 });
}

/**
 * Cierra el paso de códigos de recuperación: hay que marcar el switch
 * "Ya guardé estos códigos" para poder pulsar "Continuar".
 *
 * El <input> del switch está oculto (opacity 0) y su "thumb" visual
 * intercepta el puntero, así que se marca con `check({ force: true })`.
 */
export async function finishRecoveryCodes(page: Page): Promise<void> {
  const switchCodigos = page.getByRole('switch', {
    name: 'Ya guardé estos códigos en un lugar seguro'
  });
  await switchCodigos.check({ force: true });
  await page.getByRole('button', { name: 'Continuar' }).click();
}

/**
 * Login completo de admin incluyendo el segundo factor.
 * - Si el admin no está enrolado → recorre el paso de setup leyendo el secret
 *   de la pantalla y calculando el TOTP.
 * - Si ya está enrolado → recorre el paso de verify con el secret conocido.
 * Devuelve el secret para reutilizarlo en asserts.
 */
export async function loginAdminFull(page: Page, knownSecret?: string): Promise<string> {
  await loginUI(page, 'admin');
  const step = await waitForLoginStep(page, ['mfa-setup', 'mfa-verify', 'recovery-codes']);

  if (step === 'recovery-codes') {
    await finishRecoveryCodes(page);
    await page.waitForURL(/\/admin/, { timeout: 15_000 });
    return knownSecret ?? '';
  }

  if (step === 'mfa-setup') {
    const secret = await completeMfaSetup(page, knownSecret);
    await page.waitForURL(/\/admin/, { timeout: 15_000 });
    return secret;
  }

  // mfa-verify — el secret debe ser conocido de antemano.
  if (!knownSecret) throw new Error('Admin enrolado: se necesita el secret MFA conocido');
  await verifyMfaCode(page, knownSecret);
  await page.waitForURL(/\/admin/, { timeout: 15_000 });
  return knownSecret;
}

/**
 * Lee el secret MFA enrolado de la base de datos y lo descifra.
 *
 * El backend guarda el secret cifrado con AES/GCM (ver TotpSecretCipher), con
 * la clave de `MFA_ENCRYPTION_KEY` en el .env del backend. Los tests necesitan
 * el secret en claro para calcular el TOTP del endpoint /login/mfa.
 *
 * Si no se puede descifrar, devuelve null y el caller resetea el MFA.
 */
export async function readEnrolledSecret(email: string): Promise<string | null> {
  const stdout = await psqlSafe(
    `SELECT mfa_secret_encrypted FROM app_user WHERE email='${email}';`,
    '-tAc'
  );
  const encrypted = stdout.trim();
  if (!encrypted) return null;

  // Clave de cifrado: variable de entorno o .env del backend.
  // Se prueban varias rutas porque el backend puede vivir en `backend/cf` o en
  // `backendcf` (dos carpetas distintas en el repositorio) y el nombre cambió
  // con el tiempo. Antes solo se miraba una ruta fija y, si no exist��a, el
  // descifrado fallaba en silencio -> los tests de admin morían con
  // "no se pudo leer el secret".
  let key = process.env.MFA_ENCRYPTION_KEY ?? '';
  if (!key) {
    const { readFileSync, existsSync } = await import('node:fs');
    const backendRoot =
      process.env.BACKEND_ROOT ??
      '/home/mista/Escritorio/udea/2026-II/calidad-software/Proyecto-FE';
    const candidates = [
      process.env.BACKEND_ENV,
      `${backendRoot}/backendcf/.env`,
      `${backendRoot}/backend/cf/.env`,
      `${backendRoot}/backend/cf/.env.example`
    ].filter((p): p is string => !!p);

    for (const envPath of candidates) {
      if (!existsSync(envPath)) continue;
      try {
        const m = readFileSync(envPath, 'utf8').match(/^MFA_ENCRYPTION_KEY=(.+)$/m);
        if (m) {
          key = m[1].trim();
          break;
        }
      } catch {
        // archivo ilegible: seguimos con el siguiente candidato
      }
    }
  }
  if (!key) {
    throw new Error(
      'No se encontró MFA_ENCRYPTION_KEY. Defínela en el entorno o en el .env ' +
        'del backend (usa BACKEND_ENV o BACKEND_ROOT para apuntar a él).'
    );
  }

  try {
    const { createDecipheriv } = await import('node:crypto');
    const raw = Buffer.from(key, 'base64');
    if (raw.length !== 32) return null;

    const buf = Buffer.from(encrypted, 'base64');
    const iv = buf.subarray(0, 12);
    const ciphertext = buf.subarray(12);

    const decipher = createDecipheriv('aes-256-gcm', raw, iv);
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
    const plaintext = Buffer.concat([
      decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
      decipher.final()
    ]).toString('utf8');
    return plaintext || null;
  } catch {
    return null;
  }
}

export async function loginAdminMfa(page: Page) {
  // admin2@bookly.com SÍ tiene MFA en seed → la pantalla pasa al paso de
  // verificación del código (que ya no es una ruta aparte: es estado de /login).
  await loginUI(page, 'admin-mfa');
  await waitForLoginStep(page, ['mfa-verify']);
}

export async function loginProfessional(page: Page) {
  await loginUI(page, 'professional');
  // Los profesionales no tienen MFA, login → /professional
  await page.waitForURL(/\/professional/, { timeout: 15_000 });
}

export async function loginCustomer(page: Page) {
  await loginUI(page, 'customer');
  // Customer sin MFA → /customer
  await page.waitForURL(/\/customer/, { timeout: 15_000 });
}

/** Genera un código TOTP válido usando otpauth. */
export function totpCode(secret: string): string {
  const t = new TOTP({
    issuer: 'Bookly',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret)
  });
  return t.generate();
}

/** Hace el flujo completo de MFA setup: enrola + confirma. */
export async function completeMfaSetup(page: Page, secretOverride?: string): Promise<string> {
  // Esperar a que aparezca el QR (paso 'mfa-setup').
  await expect(
    page.getByRole('heading', { name: 'Activa la verificación en dos pasos.' })
  ).toBeVisible({ timeout: 10_000 });

  // Si se nos da el secret, usarlo; si no, leerlo del secret expuesto en pantalla.
  let secret = secretOverride;
  if (!secret) {
    // El secret se renderiza en un <code> con class "secret", dentro de un
    // <details> plegable: el texto está en el DOM aunque el details esté cerrado.
    secret = (await page.locator('code.secret').first().textContent())?.trim() ?? '';
  }
  if (!secret) throw new Error('No MFA secret visible');

  // Generar código y tipearlo. Usamos keyboard.type en el primer input
  // porque así el componente OtpInput procesa correctamente cada keystroke
  // (auto-avanza, valida, llama onComplete al llegar a 6 dígitos).
  const code = totpCode(secret);
  await page.locator('input.otp__box').first().click();
  await page.keyboard.type(code, { delay: 50 });

  // Al confirmar el código el flujo pasa a la pantalla de códigos de
  // recuperación: hay que marcar "Ya guardé estos códigos" y pulsar
  // "Continuar" para que la sesión quede iniciada.
  const continuar = page.getByRole('button', { name: 'Continuar' });
  await continuar.waitFor({ state: 'visible', timeout: 10_000 });
  await finishRecoveryCodes(page);
  return secret;
}

export async function verifyMfaCode(page: Page, secret: string) {
  const code = totpCode(secret);
  const inputs = page.locator('input.otp__box');
  await inputs.first().click();
  await page.keyboard.type(code, { delay: 30 });
}

/** Resetea el MFA de un usuario vía backend (no UI). Necesita token de admin. */
export async function resetMfaForUser(email: string) {
  // Usamos la DB directamente via psql, mucho más simple que el flujo API
  await psql(
    `DELETE FROM mfa_recovery_code WHERE user_id=(SELECT id FROM app_user WHERE email='${email}');` +
      ` DELETE FROM mfa_trusted_device WHERE user_id=(SELECT id FROM app_user WHERE email='${email}');` +
      ` UPDATE app_user SET mfa_enabled=false, mfa_secret_encrypted=NULL,` +
      ` failed_login_attempts=0, locked_until=NULL WHERE email='${email}';`
  );
}

export async function clearAllBookings() {
  // audit_log es inmutable (trigger BEFORE DELETE) — deshabilitarlo temporalmente.
  // El test de "crear reserva" no necesita audit_log limpio.
  await psql(
    'ALTER TABLE audit_log DISABLE TRIGGER USER; DELETE FROM bookings; ALTER TABLE audit_log ENABLE TRIGGER USER;'
  );
}

export { FRONTEND, BACKEND };
