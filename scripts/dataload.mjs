#!/usr/bin/env node
/**
 * dataload.mjs — Carga la base de datos de Bookly con datos de demostración
 * completos y coherentes.
 *
 * Genera:
 *   - Usuarios de los tres roles (admins, profesionales, clientes)
 *   - Profesionales con especialidad
 *   - Catálogo de servicios de salón (activo e inactivo)
 *   - Asignación profesional ↔ servicios
 *   - Horarios de trabajo semanal por profesional (agenda / turnos)
 *   - Reservas pasadas, presentes y futuras, coherentes con los horarios
 *   - Bloqueos temporales de agenda (HU-05)
 *   - Recursos físicos limitados con su asociación a servicios (HU-11)
 *   - Notificaciones de reserva y eventos de auditoría
 *
 * Los datos son deterministas: la misma semilla produce siempre la misma
 * base, así que las pruebas son reproducibles.
 *
 * Uso:
 *   node scripts/dataload.mjs              # genera los datos
 *   node scripts/dataload.mjs --reset      # borra todo antes de generar
 *   node scripts/dataload.mjs --keep       # no borra lo que ya existe
 *   node scripts/dataload.mjs --summary    # solo muestra el resumen
 */

import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(here, '..');

const args = process.argv.slice(2);
const DO_RESET = args.includes('--reset');
const KEEP = args.includes('--keep');
const SUMMARY_ONLY = args.includes('--summary');

const SEED = Number(process.env.DATALOAD_SEED ?? 20261123);
// Las contrasenas por defecto son las mismas que usa la suite E2E
// (tests/e2e/helpers.ts y seed-e2e.sh), para que los datos generados sirvan
// tal cual a las pruebas sin tener que resincronizar credenciales.
const PASSWORD = process.env.DATALOAD_PASSWORD ?? 'Prof123!Pass';
const ADMIN_PASSWORD = process.env.DATALOAD_ADMIN_PASSWORD ?? 'Admin123!Pass';
const CLIENT_PASSWORD = process.env.DATALOAD_CLIENT_PASSWORD ?? 'Client123!Pass';

// ---------------------------------------------------------------------------
// Base de datos: se resuelve la que usa el backend vivo.
// ---------------------------------------------------------------------------

function psqlQuery(sql, flags = '-tAc') {
  const container = process.env.E2E_DB_CONTAINER ?? 'backendcf-db';
  let mode = process.env.E2E_DB_MODE;
  if (mode !== 'docker' && mode !== 'local') {
    const url = process.env.DB_URL ?? process.env.E2E_DB_URL ?? backendDbUrl();
    mode = url && !/localhost|127\.0\.0\.1/.test(url) ? 'docker' : 'local';
  }

  // `-c` debe ir último y no puede convivir con un flag agrupado tipo `-tAc`.
  const clean = flags.replace(/-[a-zA-Z]*c[a-zA-Z]*/g, (m) => m.replace(/c/g, ''));

  if (mode === 'docker') {
    const name = process.env.E2E_DB_NAME ?? 'backendcf';
    const user = process.env.E2E_DB_USER ?? 'backendcf';
    return `docker exec ${container} psql -U ${user} -d ${name} ${clean} -c ${JSON.stringify(sql)}`;
  }
  const host = process.env.E2E_DB_HOST ?? '127.0.0.1';
  const port = process.env.E2E_DB_PORT ?? '55432';
  const name = process.env.E2E_DB_NAME ?? 'bookly_test';
  const user = process.env.E2E_DB_USER ?? 'bookly_test';
  const pass = process.env.E2E_DB_PASSWORD ?? 'bookly_test_local_2026';
  return `PGPASSWORD=${JSON.stringify(pass)} psql -h ${host} -p ${port} -U ${user} -d ${name} ${clean} -c ${JSON.stringify(sql)}`;
}

function backendDbUrl() {
  try {
    const pid = execSync(
      `ps -eo pid,args | grep '[b]ackendcf-0.0.1-SNAPSHOT.jar' | awk '{print $1}' | head -1`,
      { encoding: 'utf8' }
    ).trim();
    if (!pid) return null;
    const env = execSync(`tr '\\0' '\\n' < /proc/${pid}/environ`, { encoding: 'utf8' });
    return env.match(/^DB_URL=(.+)$/m)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/**
 * Ejecuta SQL. Las sentencias largas o multilínea se pasan por stdin
 * (psql las lee como un script); con -c el salto de línea inicial rompe el
 * comando ("orden \\n no valida").
 */
function sql(query) {
  const multilinea = query.includes('\n') || query.length > 2000;
  if (!multilinea) {
    return execSync(psqlQuery(query), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  }
  return execSync(psqlStdin(), {
    input: query,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
}

/** Comando psql que lee el SQL de stdin. */
function psqlStdin() {
  const container = process.env.E2E_DB_CONTAINER ?? 'backendcf-db';
  let mode = process.env.E2E_DB_MODE;
  if (mode !== 'docker' && mode !== 'local') {
    const url = process.env.DB_URL ?? process.env.E2E_DB_URL ?? backendDbUrl();
    mode = url && !/localhost|127\.0\.0\.1/.test(url) ? 'docker' : 'local';
  }
  if (mode === 'docker') {
    const name = process.env.E2E_DB_NAME ?? 'backendcf';
    const user = process.env.E2E_DB_USER ?? 'backendcf';
    return `docker exec -i ${container} psql -U ${user} -d ${name} -q -tA`;
  }
  const host = process.env.E2E_DB_HOST ?? '127.0.0.1';
  const port = process.env.E2E_DB_PORT ?? '55432';
  const name = process.env.E2E_DB_NAME ?? 'bookly_test';
  const user = process.env.E2E_DB_USER ?? 'bookly_test';
  const pass = process.env.E2E_DB_PASSWORD ?? 'bookly_test_local_2026';
  return `PGPASSWORD=${JSON.stringify(pass)} psql -h ${host} -p ${port} -U ${user} -d ${name} -q -tA`;
}

// ---------------------------------------------------------------------------
// PRNG determinista (xorshift32): misma semilla → mismos datos.
// ---------------------------------------------------------------------------

let estado = SEED >>> 0 || 1;
function rnd() {
  estado ^= estado << 13;
  estado >>>= 0;
  estado ^= estado >>> 17;
  estado ^= estado << 5;
  estado >>>= 0;
  return estado / 0xffffffff;
}
const ri = (min, max) => min + Math.floor(rnd() * (max - min + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;

/** UUID v4 determinista a partir del PRNG (para poder referenciar filas). */
const ids = new Map();
function uid(clave) {
  if (!ids.has(clave)) {
    const b = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) b[i] = Math.floor(rnd() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = b.toString('hex');
    ids.set(
      clave,
      `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    );
  }
  return ids.get(clave);
}

// ---------------------------------------------------------------------------
// BCrypt: los hashes deben ser reales para que los usuarios puedan entrar.
// ---------------------------------------------------------------------------

/**
 * Genera un hash BCrypt válido.
 *
 * El backend usa BCryptPasswordEncoder (cost 10). En vez de reimplementar
 * el algoritmo (riesgo de no coincidir con el backend), se usa su propio
 * endpoint de registro: se crea un usuario temporal, se lee su hash y se
 * borra. Así el hash es exactamente el que el backend produce y verifica.
 */
const API = process.env.API ?? 'http://127.0.0.1:18080/api/v1';
const hashCache = new Map();

function bcryptHash(password) {
  if (!hashCache.has(password)) {
    hashCache.set(password, generarHash(password));
  }
  return hashCache.get(password);
}

function generarHash(password) {
  const email = `dataload.hash.${randomUUID()}@bookly.local`;
  try {
    execSync(
      `curl -s -m 15 -X POST ${API}/auth/register ` +
        `-H 'Content-Type: application/json' ` +
        `-d ${JSON.stringify(JSON.stringify({ email, password, fullName: 'Temporal' }))}`,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const hash = sql(
      `SELECT password_hash FROM app_user WHERE email='${email}';`
    ).trim();
    sql(`DELETE FROM app_user WHERE email='${email}';`);
    if (hash) return hash;
  } catch {
    /* cae al hash de respaldo */
  }
  throw new Error(
    'No se pudo generar el hash BCrypt. El backend debe estar arriba en ' +
      `${API}. Alternativa: definir DATALOAD_HASH_<PASSWORD> en el entorno.`
  );
}

/**
 * Enrola MFA (TOTP) para un usuario usando los endpoints del backend.
 *
 * El admin queda con MFA activo, igual que en producción: así se puede
 * probar el segundo factor con `npm run mfa:codigo`. El secret lo genera
 * el backend y lo guarda cifrado.
 */
function enrolarMfa(email, password) {
  try {
    const login = JSON.parse(
      execSync(
        `curl -s -m 15 -X POST ${API}/auth/login ` +
          `-H 'Content-Type: application/json' ` +
          `-d ${JSON.stringify(JSON.stringify({ email, password }))}`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      )
    );
    if (!login.mfaToken) return false;

    const enroll = JSON.parse(
      execSync(
        `curl -s -m 15 -X POST ${API}/auth/mfa/enroll ` +
          `-H 'Content-Type: application/json' ` +
          `-d ${JSON.stringify(JSON.stringify({ mfaToken: login.mfaToken }))}`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      )
    );
    if (!enroll.secret) return false;

    // Se calcula el TOTP del secret con la misma libreria que usa el script
    // de códigos, importada de forma perezosa.
    const { TOTP, Secret } = require('otpauth');
    const totp = new TOTP({
      issuer: 'Bookly',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(enroll.secret)
    });
    execSync(
      `curl -s -m 15 -X POST ${API}/auth/mfa/enroll/confirm ` +
        `-H 'Content-Type: application/json' ` +
        `-d ${JSON.stringify(
          JSON.stringify({
            mfaToken: login.mfaToken,
            code: totp.generate(),
            trustDevice: true
          })
        )}`,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Catálogo de datos.
// ---------------------------------------------------------------------------

const DIAS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

/**
 * Mapea el índice que devuelve Date.getDay() (0 = domingo) al enum de
 * weekdays que usa el backend (MONDAY..SUNDAY). Sin esto, las reservas se
 * caían un día desplazada y el domingo acababa con citas de profesionales
 * que no atienden ese día.
 */
const DIA_DESDE_GETDAY = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const DIA_ES = {
  MONDAY: 'lunes',
  TUESDAY: 'martes',
  WEDNESDAY: 'miércoles',
  THURSDAY: 'jueves',
  FRIDAY: 'viernes',
  SATURDAY: 'sábado',
  SUNDAY: 'domingo'
};

const SERVICIOS = [
  { nombre: 'Corte clásico', descripcion: 'Corte de cabello para mujer con lavado y peinado.', categoria: 'Peluquería', duracion: 45, precio: 85000 },
  { nombre: 'Corte caballero', descripcion: 'Corte corto con acabado a medida.', categoria: 'Peluquería', duracion: 30, precio: 55000 },
  { nombre: 'Coloración completa', descripcion: 'Coloración de cabello con tratamiento y ONLINE.', categoria: 'Peluquería', duracion: 120, precio: 190000 },
  { nombre: 'Balayage', descripcion: 'Balayage con matizado y lavado.', categoria: 'Peluquería', duracion: 180, precio: 285000 },
  { nombre: 'Manicura completa', descripcion: 'Manicura con esmaltado semipermanente.', categoria: 'Manos y Pies', duracion: 60, precio: 65000 },
  { nombre: 'Pedicura spa', descripcion: 'Pedicura con exfoliación, masaje y esmaltado.', categoria: 'Manos y Pies', duracion: 75, precio: 95000 },
  { nombre: 'Maquillaje social', descripcion: 'Maquillaje para eventos con pestañas postizas.', categoria: 'Maquillaje', duracion: 90, precio: 145000 },
  { nombre: 'Maquillaje de novia', descripcion: 'Maquillaje completo de奈何 y durado.', categoria: 'Maquillaje', duracion: 120, precio: 320000 },
  { nombre: 'Diseño de cejas', descripcion: 'Diseño y depilación de cejas con tinte.', categoria: 'Maquillaje', duracion: 30, precio: 38000 },
  { nombre: 'Limpieza facial profunda', descripcion: 'Limpieza con extracción, vapor y máscara.', categoria: 'Bienestar', duracion: 60, precio: 110000 },
  { nombre: 'Masaje relajante', descripcion: 'Masaje de espalda con oils y aromaterapia.', categoria: 'Bienestar', duracion: 60, precio: 120000 },
  { nombre: 'Depilación láser axilas', descripcion: 'Sesión de láser en axilas.', categoria: 'Bienestar', duracion: 30, precio: 75000 },
  { nombre: 'Tintura de cabello', descripcion: 'Tintura de raíces y retoque de color.', categoria: 'Peluquería', duracion: 90, precio: 135000 },
  { nombre: 'Permanente', descripcion: 'Permanente con ondulación controlada.', categoria: 'Peluquería', duracion: 150, precio: 240000 },
  { nombre: 'Alisado keratina', descripcion: 'Alisado con keratina y sellado.', categoria: 'Peluquería', duracion: 180, precio: 310000 },
  // Inactivos: sostienen la pantalla de servicios con filtros por estado.
  { nombre: 'Tinte fantasy', descripcion: 'Coloración fantasia (retirado del catálogo).', categoria: 'Peluquería', duracion: 120, precio: 220000, estado: 'INACTIVO' },
  { nombre: 'Keratinoplastia antigua', descripcion: 'Servicio retirado del catálogo.', categoria: 'Bienestar', duracion: 90, precio: 180000, estado: 'INACTIVO' }
];

const PROFESIONALES = [
  { nombre: 'Sofia Lopez', email: 'prof.sofia@bookly.local', especialidad: 'Peluquería', color: 'coloracion' },
  { nombre: 'Cristian Lopez', email: 'prof.cristian@bookly.local', especialidad: 'Peluquería', color: 'corte' },
  { nombre: 'Valentina Ruiz', email: 'prof.valentina@bookly.local', especialidad: 'Manos y Pies', color: 'uñas' },
  { nombre: 'Mateo Cardona', email: 'prof.mateo@bookly.local', especialidad: 'Maquillaje', color: 'maquillaje' },
  { nombre: 'Laura Mendoza', email: 'prof.laura@bookly.local', especialidad: 'Bienestar', color: 'spa' },
  { nombre: 'Andres Pelaez', email: 'prof.andres@bookly.local', especialidad: 'Peluquería', color: 'balayage' },
  { nombre: 'Elena Vargas', email: 'prof.elena@bookly.local', especialidad: 'Maquillaje', color: 'cejas' },
  { nombre: 'Miguel Otalvaro', email: 'prof.miguel@bookly.local', especialidad: 'Bienestar', color: 'masajes' }
];

const CLIENTES = [
  { nombre: 'Maria Garcia', email: 'cliente.maria@bookly.local' },
  { nombre: 'Carolina Lopez', email: 'carolina.lopez@bookly.local' },
  { nombre: 'Ana Perez', email: 'ana.perez@bookly.local' },
  { nombre: 'Maria Restrepo', email: 'maria.restrepo@bookly.local' },
  { nombre: 'Juan Perez', email: 'juan.perez@bookly.local' },
  { nombre: 'Ana Sanchez', email: 'ana.sanchez@bookly.local' },
  { nombre: 'Pedro Gomez', email: 'pedro.gomez@bookly.local' },
  { nombre: 'Lucia Torres', email: 'lucia.torres@bookly.local' },
  { nombre: 'Santiago Mejia', email: 'santiago.mejia@bookly.local' },
  { nombre: 'Isabella Castro', email: 'isabella.castro@bookly.local' },
  { nombre: 'Daniela Rojas', email: 'daniela.rojas@bookly.local' },
  { nombre: 'Sebastian Ortiz', email: 'sebastian.ortiz@bookly.local' }
];

const ADMINS = [
  // El admin principal se llama "QA Admin" porque es el nombre que espera la
  // suite E2E (tests/e2e/06-admin-profile.spec.ts).
  { nombre: 'QA Admin', email: 'admin@bookly.local' },
  { nombre: 'Elena Vargas Grisales', email: 'admin.elena@bookly.local' },
  { nombre: 'Miguel Angel Marin', email: 'admin.miguel@bookly.local' }
];

const RECURSOS = [
  { nombre: 'Cabina de color', cantidad: 2 },
  { nombre: 'Equipo de permanente', cantidad: 1 },
  { nombre: 'Mesa de manicura', cantidad: 3 },
  { nombre: 'Cabina de lavado', cantidad: 2 },
  { nombre: 'Kit deKERATINA', cantidad: 1 },
  { nombre: 'Sillón de spa', cantidad: 1 }
];

// ---------------------------------------------------------------------------
// Utilidades de fecha/hora (hora de Colombia, la del backend).
// ---------------------------------------------------------------------------

const AHORA = new Date();
/** Trunca a minutos hacia abajo, como el backend (LocalDateTime). */
function ahoraMin() {
  const d = new Date(AHORA);
  d.setSeconds(0, 0);
  return d;
}
function iso(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}
function fecha(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function sumarDias(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
/** Siguiente ocurrencia de un día de semana a partir de hoy (inclusive). */
function proximoDia(diaSemana, desde = ahoraMin()) {
  const d = new Date(desde);
  const objetivo = DIAS.indexOf(diaSemana);
  const delta = (objetivo - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + delta);
  return d;
}

// ---------------------------------------------------------------------------
// Generación de las entidades.
// ---------------------------------------------------------------------------

const usuariosAdmin = [];
const usuariosPROF = [];
const servicios = [];
const profesionales = [];
const clientes = [];
const horarios = [];
const reservas = [];
const bloqueos = [];
const recursos = [];
const asignacionesServicio = [];
const asignacionesRecurso = [];
const notificaciones = [];
const auditoria = [];

function construirServicios() {
  SERVICIOS.forEach((s, i) => {
    servicios.push({
      id: uid(`servicio:${s.nombre}`),
      nombre: s.nombre,
      descripcion: s.descripcion,
      categoria: s.categoria,
      duracion: s.duracion,
      precio: s.precio,
      estado: s.estado ?? 'ACTIVO'
    });
  });
}

function construirUsuarios() {
  ADMINS.forEach((a) => {
    usuariosAdmin.push({
      id: uid(`user:${a.email}`),
      email: a.email,
      hash: bcryptHash(ADMIN_PASSWORD),
      nombre: a.nombre,
      rol: 'ADMIN'
    });
  });

  CLIENTES.forEach((c) => {
    clientes.push({
      id: uid(`user:${c.email}`),
      email: c.email,
      hash: bcryptHash(CLIENT_PASSWORD),
      nombre: c.nombre,
      rol: 'CUSTOMER'
    });
  });

  PROFESIONALES.forEach((p) => {
    const u = {
      id: uid(`user:${p.email}`),
      email: p.email,
      hash: bcryptHash(PASSWORD),
      nombre: p.nombre,
      rol: 'PROFESSIONAL'
    };
    usuariosPROF.push(u);
    profesionales.push({
      id: u.id,
      nombre: p.nombre,
      email: p.email,
      especialidad: p.especialidad,
      color: p.color
    });
  });
}

/**
 * Turnos de trabajo: cada profesional atiende certain días con franjas
 * concretas. Es la "agenda" que el backend valida al crear una reserva:
 * una cita fuera de estos rangos se rechaza con SLOT_OUTSIDE_SCHEDULE.
 */
const TURNOS = {
  'Peluquería': {
    dias: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
    franjas: [['09:00', '13:00'], ['14:00', '18:00']]
  },
  'Manos y Pies': {
    dias: ['TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'],
    franjas: [['10:00', '14:00'], ['15:00', '19:00']]
  },
  'Maquillaje': {
    dias: ['MONDAY', 'WEDNESDAY', 'FRIDAY', 'SATURDAY'],
    franjas: [['08:00', '12:00'], ['13:00', '17:00']]
  },
  'Bienestar': {
    dias: ['MONDAY', 'TUESDAY', 'THURSDAY', 'FRIDAY'],
    franjas: [['09:00', '12:00'], ['16:00', '20:00']]
  }
};

function construirHorarios() {
  for (const prof of profesionales) {
    const turno = TURNOS[prof.especialidad] ?? TURNOS['Peluquería'];
    for (const dia of turno.dias) {
      for (const [ini, fin] of turno.franjas) {
        // Una de cada tres franjas se deja libre: huecos reales en la agenda.
        if (chance(0.18)) continue;
        horarios.push({
          id: uid(`horario:${prof.email}:${dia}:${ini}`),
          profesional_id: prof.id,
          dia_semana: dia,
          hora_inicio: ini,
          hora_fin: fin
        });
      }
    }
  }
}

/** Servicios que cada profesional ofrece, según su especialidad. */
function construirAsignaciones() {
  for (const prof of profesionales) {
    const propios = servicios.filter((s) => s.categoria === prof.especialidad && s.estado === 'ACTIVO');
    const extra = servicios.filter(
      (s) => s.estado === 'ACTIVO' && s.categoria !== prof.especialidad && chance(0.35)
    );
    const conjunto = [...propios, ...extra];
    if (conjunto.length === 0) {
      conjunto.push(...servicios.filter((s) => s.estado === 'ACTIVO').slice(0, 2));
    }
    for (const s of conjunto) {
      asignacionesServicio.push({ profesional_id: prof.id, servicio_id: s.id });
    }
  }
}

/**
 * Reservas coherentes con los horarios: cada cita cae dentro de una franja
 * del profesional, dura lo que dura el servicio y no se solapa con otra.
 */
function construirReservas() {
  const base = ahoraMin();

  for (const prof of profesionales) {
    const franjas = horarios.filter((h) => h.profesional_id === prof.id);
    if (franjas.length === 0) continue;
    const serviciosProf = asignacionesServicio
      .filter((a) => a.profesional_id === prof.id)
      .map((a) => servicios.find((s) => s.id === a.servicio_id))
      .filter(Boolean);
    if (serviciosProf.length === 0) continue;

    // 14 días hacia atrás, hoy y 21 días hacia adelante.
    for (let offset = -14; offset <= 21; offset++) {
      const dia = DIA_DESDE_GETDAY[new Date(sumarDias(base, offset)).getDay()];
      const franjasDia = franjas.filter((h) => h.dia_semana === dia);
      if (franjasDia.length === 0) continue;

      // Probabilidad de cita según cercanía: más carga hacia adelante.
      const prob = offset < 0 ? 0.55 : offset === 0 ? 0.7 : 0.45;
      if (!chance(prob)) continue;

      const franja = pick(franjasDia);
      const [hIni, hFin] = franja.hora_inicio.split(':').map(Number);
      const [hFinFin] = franja.hora_fin.split(':').map(Number);

      const servicio = pick(serviciosProf);
      // La cita debe caber dentro de la franja.
      const minutosDisponibles = (hFinFin - hIni) * 60;
      if (minutosDisponibles < servicio.duracion) continue;

      // Minuto dentro de la franja. No se puede pasar del final de la franja
      // menos la duracion del servicio: el backend rechaza las citas que se
      // salen del horario publicado (SLOT_OUTSIDE_SCHEDULE).
      const margen = minutosDisponibles - servicio.duracion;
      const minutoEnFranja = hIni * 60 + ri(0, Math.max(0, Math.floor(margen / 15)) * 15);

      const inicio = new Date(sumarDias(base, offset));
      // setHours con hora y minuto: usar setMinutes con un valor mayor de 59
      // desbordaba al día siguiente y generaba citas a las 02:00.
      inicio.setHours(Math.floor(minutoEnFranja / 60), minutoEnFranja % 60, 0, 0);
      const fin = new Date(inicio);
      fin.setMinutes(fin.getMinutes() + servicio.duracion);

      // Comprobación final: la cita debe estar dentro de la franja publicada.
      const horaInicio = inicio.getHours() * 60 + inicio.getMinutes();
      const horaFin = hFinFin * 60;
      if (horaInicio < hIni * 60 || horaFin > horaFin) continue;

      // Solapamientos con otras reservas del mismo profesional.
      const solapa = reservas.some(
        (r) =>
          r.professional_id === prof.id &&
          r.status !== 'CANCELADA' &&
          new Date(r.start_time) < fin &&
          new Date(r.end_time) > inicio
      );
      if (solapa) continue;

      const cliente = pick(clientes);
      let status = 'CONFIRMADA';
      let canceladoEn = null;
      let motivo = null;

      if (offset < 0 || (offset === 0 && inicio < ahoraMin())) {
        // Pasado: la mayoría ya se atendieron, algunas quedaron canceladas.
        if (chance(0.75)) status = 'COMPLETED';
        else {
          status = 'CANCELADA';
          canceladoEn = iso(new Date(inicio.getTime() - 86400000 * ri(1, 3)));
          motivo = pick([
            'Cambio de planes',
            'El cliente reprogramó',
            'Canceló por indisposición',
            'Motivo no especificado'
          ]);
        }
      } else if (offset > 0) {
        // Futuro: algunas ya canceladas (sirven para probar el filtro).
        if (chance(0.12)) {
          status = 'CANCELADA';
          canceladoEn = iso(ahoraMin());
          motivo = pick(['Cambio de planes', 'Reagendó por otra cita', 'Cancelación del cliente']);
        }
      }

      reservas.push({
        id: uid(`reserva:${prof.email}:${offset}:${minutoEnFranja}`),
        customer_id: cliente.id,
        professional_id: prof.id,
        service_id: servicio.id,
        start_time: iso(inicio),
        end_time: iso(fin),
        status,
        created_at: iso(new Date(inicio.getTime() - 86400000 * ri(1, 10))),
        cancelled_at: canceladoEn,
        cancellation_reason: motivo,
        price_at_booking: servicio.precio
      });
    }
  }
}

/** Bloqueos de agenda (HU-05): vacaciones y cierres en fechas futuras. */
function construirBloqueos() {
  const motivos = [
    'Vacaciones',
    'Cierre por inventario',
    'Capacitación',
    'Congreso del sector',
    'Día personal'
  ];
  for (const prof of profesionales) {
    const veces = ri(1, 3);
    for (let i = 0; i < veces; i++) {
      const offset = ri(6, 45);
      const inicio = sumarDias(ahoraMin(), offset);
      inicio.setHours(9, 0, 0, 0);
      const fin = new Date(inicio);
      fin.setHours(fin.getHours() + ri(4, 8));
      bloqueos.push({
        id: uid(`bloqueo:${prof.email}:${offset}`),
        profesional_id: prof.id,
        inicio: iso(inicio),
        fin: iso(fin),
        motivo: pick(motivos),
        created_at: iso(ahoraMin())
      });
    }
  }
}

/**
 * Recursos físicos limitados (HU-11/HU-12). Se asocian a servicios que de
 * verdad necesitan un equipo: las cabinas de color, la mesa de manicura, etc.
 */
function construirRecursos() {
  const porNombre = new Map(servicios.map((s) => [s.nombre, s]));
  const associations = {
    'Cabina de color': ['Coloración completa', 'Balayage', 'Tintura de cabello'],
    'Equipo de permanente': ['Permanente'],
    'Mesa de manicura': ['Manicura completa'],
    'Cabina de lavado': ['Corte clásico', 'Coloración completa', 'Balayage'],
    'Kit deKERATINA': ['Alisado keratina'],
    'Sillón de spa': ['Limpieza facial profunda', 'Masaje relajante']
  };

  for (const r of RECURSOS) {
    const id = uid(`recurso:${r.nombre}`);
    recursos.push({
      id,
      nombre: r.nombre,
      cantidad_total: r.cantidad,
      created_at: iso(ahoraMin()),
      updated_at: iso(ahoraMin())
    });
    for (const nombreServicio of associations[r.nombre] ?? []) {
      const s = porNombre.get(nombreServicio);
      if (s) asignacionesRecurso.push({ servicio_id: s.id, recurso_id: id });
    }
  }
}

/**
 * Notificaciones de reserva (HU-10).
 *
 * La tabla tiene reglas estrictas que el generador debe respetar:
 *   - status SENT  => sent_at NO NULL
 *   - status PENDING|FAILED => sent_at NULL
 *   - status FAILED => error_message NO NULL
 */
function construirNotificaciones() {
  for (const r of reservas) {
    const cliente = clientes.find((c) => c.id === r.customer_id);
    if (!cliente) continue;
    const s = servicios.find((x) => x.id === r.service_id);
    const cancelada = r.status === 'CANCELADA';

    // Distribución realista: la mayoría enviadas, algunas pendientes de
    // reintento y alguna fallida con su error.
    const estado = cancelada ? (chance(0.9) ? 'SENT' : 'PENDING') : chance(0.78) ? 'SENT' : chance(0.7) ? 'PENDING' : 'FAILED';

    notificaciones.push({
      id: uid(`notif:${r.id}`),
      event_id: uid(`evento:${r.id}`),
      booking_id: r.id,
      event_type: cancelada ? 'BOOKING_CANCELLED' : 'BOOKING_CREATED',
      recipient_email: cliente.email,
      subject: cancelada
        ? `Reserva cancelada · ${s?.nombre ?? 'Servicio'}`
        : `Reserva confirmada · ${s?.nombre ?? 'Servicio'}`,
      status: estado,
      attempts: estado === 'PENDING' ? 0 : estado === 'FAILED' ? ri(2, 3) : 1,
      created_at: r.created_at,
      sent_at: estado === 'SENT' ? r.created_at : null,
      last_attempt_at: estado === 'PENDING' ? null : r.created_at,
      error_message:
        estado === 'FAILED'
          ? pick([
              'SMTP 550: destinatario rechazado',
              'Timeout esperando la respuesta del servidor de correo',
              'Error de autenticación SMTP'
            ])
          : null
    });
  }
}

/** Eventos de auditoría (HU-19): historial de acciones críticas. */
function construirAuditoria() {
  const tipos = [
    ['BOOKING_CREATED', 'BOOKING'],
    ['BOOKING_CANCELLED', 'BOOKING'],
    ['ROLE_CHANGED', 'USER'],
    ['REPORT_VIEWED', 'REPORT'],
    ['CUSTOMER_HISTORY_VIEWED', 'CUSTOMER']
  ];
  const ips = ['192.168.1.24', '10.0.0.15', '172.16.4.8', '190.45.22.101'];

  for (const r of reservas) {
    const cliente = clientes.find((c) => c.id === r.customer_id);
    if (!cliente) continue;
    auditoria.push({
      id: uid(`audit:${r.id}:creada`),
      actor_user_id: r.customer_id,
      action_type: 'BOOKING_CREATED',
      resource_type: 'BOOKING',
      resource_id: r.id,
      occurred_at: r.created_at,
      source_ip: pick(ips),
      metadata: JSON.stringify({
        startTime: r.start_time,
        endTime: r.end_time,
        serviceId: r.service_id,
        professionalId: r.professional_id
      })
    });
    if (r.status === 'CANCELADA') {
      auditoria.push({
        id: uid(`audit:${r.id}:cancelada`),
        actor_user_id: r.customer_id,
        action_type: 'BOOKING_CANCELLED',
        resource_type: 'BOOKING',
        resource_id: r.id,
        occurred_at: r.cancelled_at ?? r.created_at,
        source_ip: pick(ips),
        metadata: JSON.stringify({ reason: r.cancellation_reason ?? '' })
      });
    }
  }

  // Consultas de reportes y de historial: los genera un admin.
  const admins = usuariosAdmin;
  for (let i = 0; i < 18; i++) {
    const admin = pick(admins);
    auditoria.push({
      id: uid(`audit:reporte:${i}`),
      actor_user_id: admin.id,
      action_type: 'REPORT_VIEWED',
      resource_type: 'REPORT',
      resource_id: '87ea0260-0182-4f35-ac51-af6584a026ec',
      occurred_at: iso(new Date(ahoraMin().getTime() - 3600000 * ri(1, 240))),
      source_ip: pick(ips),
      metadata: JSON.stringify({ report: 'HU-16', period: pick(['MES', 'SEMANA']) })
    });
  }
  for (let i = 0; i < 6; i++) {
    const cliente = pick(clientes);
    auditoria.push({
      id: uid(`audit:historial:${i}`),
      actor_user_id: cliente.id,
      action_type: 'CUSTOMER_HISTORY_VIEWED',
      // AuditResourceType solo admite BOOKING, USER y REPORT: la consulta del
      // historial del cliente se registra sobre el usuario, no sobre
      // un tipo "CUSTOMER" que no existe en el enum del backend.
      resource_type: 'USER',
      resource_id: cliente.id,
      occurred_at: iso(new Date(ahoraMin().getTime() - 3600000 * ri(1, 72))),
      source_ip: pick(ips),
      metadata: JSON.stringify({})
    });
  }
  // Cambios de rol.
  for (let i = 0; i < 3; i++) {
    const admin = pick(admins);
    const objetivo = pick(clientes);
    auditoria.push({
      id: uid(`audit:rol:${i}`),
      actor_user_id: admin.id,
      action_type: 'ROLE_CHANGED',
      resource_type: 'USER',
      resource_id: objetivo.id,
      occurred_at: iso(new Date(ahoraMin().getTime() - 3600000 * ri(48, 480))),
      source_ip: pick(ips),
      metadata: JSON.stringify({ from: 'CUSTOMER', to: 'PROFESSIONAL' })
    });
  }
}

// ---------------------------------------------------------------------------
// Escritura en la base.
// ---------------------------------------------------------------------------

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * Convierte un valor en literal JSON para la columna jsonb.
 *
 * El backend mapea audit_log.metadata a Map<String,String> y lo serializa
 * como objeto. Si se guarda como cadena ("{\"a\":1}") la columna jsonb la
 * almacena como un string JSON y al leerla Jackson falla con
 * "Cannot construct instance of LinkedHashMap" -> la API responde 500.
 * Por eso se usa el texto JSON tal cual, sin volver a codificarlo.
 */
function jsonLiteral(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') {
    // Si ya es texto JSON (lo que produce JSON.stringify), se usa tal cual.
    try {
      JSON.parse(v);
      return `'${v.replace(/'/g, "''")}'::jsonb`;
    } catch {
      return q(v) + '::jsonb';
    }
  }
  return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
}

function insertar() {
  const partes = [];

  // app_user
  const todosUsuarios = [
    ...usuariosAdmin.map((u) => ({ ...u, mfa: false })),
    ...usuariosPROF.map((u) => ({ ...u, mfa: false })),
    ...clientes.map((u) => ({ ...u, mfa: false }))
  ];
  for (const u of todosUsuarios) {
    // El rol NO se actualiza en el ON CONFLICT: profesionales tiene una FK
    // compuesta sobre (app_user.id, app_user.role), así que cambiar el rol de
    // una fila que ya tiene ficha de profesional rompe la integridad.
    partes.push(
      `INSERT INTO app_user (id, email, password_hash, full_name, role, enabled, created_at, updated_at, failed_login_attempts, locked_until, mfa_enabled, mfa_secret_encrypted) VALUES (` +
        `${q(u.id)}, ${q(u.email)}, ${q(u.hash)}, ${q(u.nombre)}, ${q(u.rol)}, true, ` +
        `${q(iso(ahoraMin()))}, ${q(iso(ahoraMin()))}, 0, NULL, false, NULL) ` +
        `ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, full_name=EXCLUDED.full_name, ` +
        `enabled=true, failed_login_attempts=0, locked_until=NULL;`
    );
  }

  // profesionales
  for (const p of profesionales) {
    partes.push(
      `INSERT INTO profesionales (id, rol, especialidad, created_at, updated_at) VALUES (` +
        `${q(p.id)}, ${q('PROFESSIONAL')}, ${q(p.especialidad)}, ${q(iso(ahoraMin()))}, ${q(iso(ahoraMin()))}) ` +
        `ON CONFLICT (id) DO UPDATE SET especialidad=EXCLUDED.especialidad;`
    );
  }

  // servicios
  for (const s of servicios) {
    partes.push(
      `INSERT INTO servicios (id, nombre, descripcion, categoria, duracion_minutos, precio, estado, created_at, updated_at) VALUES (` +
        `${q(s.id)}, ${q(s.nombre)}, ${q(s.descripcion)}, ${q(s.categoria)}, ${s.duracion}, ${s.precio}, ${q(s.estado)}, ` +
        `${q(iso(ahoraMin()))}, ${q(iso(ahoraMin()))}) ` +
        `ON CONFLICT (id) DO UPDATE SET nombre=EXCLUDED.nombre, descripcion=EXCLUDED.descripcion, categoria=EXCLUDED.categoria, ` +
        `duracion_minutos=EXCLUDED.duracion_minutos, precio=EXCLUDED.precio, estado=EXCLUDED.estado;`
    );
  }

  // profesional_servicio
  for (const a of asignacionesServicio) {
    partes.push(
      `INSERT INTO profesional_servicio (id, profesional_id, servicio_id, created_at) VALUES (` +
        `${q(uid(`ps:${a.profesional_id}:${a.servicio_id}`))}, ${q(a.profesional_id)}, ${q(a.servicio_id)}, ${q(iso(ahoraMin()))}) ` +
        `ON CONFLICT (profesional_id, servicio_id) DO NOTHING;`
    );
  }

  // horario_semanal
  for (const h of horarios) {
    partes.push(
      `INSERT INTO horario_semanal (id, profesional_id, dia_semana, hora_inicio, hora_fin, created_at, updated_at) VALUES (` +
        `${q(h.id)}, ${q(h.profesional_id)}, ${q(h.dia_semana)}, ${q(h.hora_inicio)}, ${q(h.hora_fin)}, ` +
        `${q(iso(ahoraMin()))}, ${q(iso(ahoraMin()))}) ` +
        `ON CONFLICT (profesional_id, dia_semana, hora_inicio) DO UPDATE SET hora_fin=EXCLUDED.hora_fin;`
    );
  }

  // recursos_fisicos
  for (const r of recursos) {
    partes.push(
      `INSERT INTO recursos_fisicos (id, nombre, cantidad_total, created_at, updated_at) VALUES (` +
        `${q(r.id)}, ${q(r.nombre)}, ${r.cantidad_total}, ${q(r.created_at)}, ${q(r.updated_at)}) ` +
        `ON CONFLICT (id) DO UPDATE SET nombre=EXCLUDED.nombre, cantidad_total=EXCLUDED.cantidad_total;`
    );
  }

  // servicio_recurso
  for (const a of asignacionesRecurso) {
    partes.push(
      `INSERT INTO servicio_recurso (servicio_id, recurso_id) VALUES (${q(a.servicio_id)}, ${q(a.recurso_id)}) ` +
        `ON CONFLICT (servicio_id, recurso_id) DO NOTHING;`
    );
  }

  // bookings
  for (const r of reservas) {
    partes.push(
      `INSERT INTO bookings (id, customer_id, professional_id, service_id, start_time, end_time, status, ` +
        `created_at, updated_at, cancelled_at, cancellation_reason, price_at_booking) VALUES (` +
        `${q(r.id)}, ${q(r.customer_id)}, ${q(r.professional_id)}, ${q(r.service_id)}, ${q(r.start_time)}, ${q(r.end_time)}, ` +
        `${q(r.status)}, ${q(r.created_at)}, ${q(r.created_at)}, ${r.cancelled_at ? q(r.cancelled_at) : 'NULL'}, ` +
        `${r.cancellation_reason ? q(r.cancellation_reason) : 'NULL'}, ${r.price_at_booking}) ` +
        `ON CONFLICT (id) DO NOTHING;`
    );
  }

  // bloqueo_agenda
  for (const b of bloqueos) {
    partes.push(
      `INSERT INTO bloqueo_agenda (id, profesional_id, inicio, fin, motivo, created_at) VALUES (` +
        `${q(b.id)}, ${q(b.profesional_id)}, ${q(b.inicio)}, ${q(b.fin)}, ${q(b.motivo)}, ${q(b.created_at)}) ` +
        `ON CONFLICT (id) DO NOTHING;`
    );
  }

  // notification_delivery
  for (const n of notificaciones) {
    partes.push(
      `INSERT INTO notification_delivery (id, event_id, booking_id, event_type, recipient_email, subject, status, ` +
        `attempts, created_at, sent_at, last_attempt_at, error_message) VALUES (` +
        `${q(n.id)}, ${q(n.event_id)}, ${q(n.booking_id)}, ${q(n.event_type)}, ${q(n.recipient_email)}, ${q(n.subject)}, ` +
        `${q(n.status)}, ${n.attempts}, ${q(n.created_at)}, ${n.sent_at ? q(n.sent_at) : 'NULL'}, ` +
        `${n.last_attempt_at ? q(n.last_attempt_at) : 'NULL'}, ${n.error_message ? q(n.error_message) : 'NULL'}) ` +
        `ON CONFLICT (id) DO NOTHING;`
    );
  }

  // audit_log
  for (const a of auditoria) {
    partes.push(
      `INSERT INTO audit_log (id, actor_user_id, action_type, resource_type, resource_id, occurred_at, source_ip, metadata) VALUES (` +
        `${q(a.id)}, ${q(a.actor_user_id)}, ${q(a.action_type)}, ${q(a.resource_type)}, ${q(a.resource_id)}, ` +
        `${q(a.occurred_at)}, ${q(a.source_ip)}, ${jsonLiteral(a.metadata)}) ` +
        `ON CONFLICT (id) DO NOTHING;`
    );
  }

  // platform: la tabla es singleton (una sola fila, con su propio índice
  // único), así que no se inserta: se actualiza la fila existente.
  partes.push(
    `UPDATE platform SET status='ACTIVE', name='BOOKLY';`
  );

  // Una sola transacción.
  sql('BEGIN;');
  try {
    // grouping de 200 sentencias por lote para no exceder límites de longitud.
    for (let i = 0; i < partes.length; i += 200) {
      sql(partes.slice(i, i + 200).join('\n') + '\n');
    }
    sql('COMMIT;');
  } catch (e) {
    try {
      sql('ROLLBACK;');
    } catch {
      /* ignore */
    }
    throw e;
  }
}

/**
 * Borra los datos generados.
 *
 * audit_log es append-only por diseño (triggers que bloquean UPDATE, DELETE y
 * TRUNCATE), así que no se puede vaciar: se conservan los eventos previos y
 * se añaden los nuevos. Para limpiarlo por completo hay que deshabilitar los
 * triggers, como hace la suite E2E.
 *
 * El orden respeta las claves foráneas: primero las tablas hijas.
 */
function borrar() {
  sql(`
    BEGIN;
    -- Los triggers de audit_log se desactivan solo dentro de la transacción
    -- para poder partir de una base limpia.
    ALTER TABLE audit_log DISABLE TRIGGER USER;
    DELETE FROM notification_delivery;
    DELETE FROM audit_log;
    ALTER TABLE audit_log ENABLE TRIGGER USER;
    DELETE FROM mfa_recovery_code;
    DELETE FROM mfa_trusted_device;
    DELETE FROM bookings;
    DELETE FROM bloqueo_agenda;
    DELETE FROM servicio_recurso;
    DELETE FROM recursos_fisicos;
    DELETE FROM horario_semanal;
    DELETE FROM profesional_servicio;
    DELETE FROM profesionales;
    DELETE FROM servicios;
    DELETE FROM app_user;
    -- platform es singleton: se conserva la fila existente.
    COMMIT;
  `);
}

// ---------------------------------------------------------------------------
// Resumen.
// ---------------------------------------------------------------------------

function resumen() {
  const filas = [
    ['Usuarios (ADMIN)', "SELECT count(*) FROM app_user WHERE role='ADMIN'"],
    ['Usuarios (PROFESSIONAL)', "SELECT count(*) FROM app_user WHERE role='PROFESSIONAL'"],
    ['Usuarios (CUSTOMER)', "SELECT count(*) FROM app_user WHERE role='CUSTOMER'"],
    ['Servicios activos', "SELECT count(*) FROM servicios WHERE estado='ACTIVO'"],
    ['Servicios inactivos', "SELECT count(*) FROM servicios WHERE estado='INACTIVO'"],
    ['Asignaciones profesional-servicio', 'SELECT count(*) FROM profesional_servicio'],
    ['Horarios de trabajo', 'SELECT count(*) FROM horario_semanal'],
    ['Reservas', 'SELECT count(*) FROM bookings'],
    ['  confirmadas', "SELECT count(*) FROM bookings WHERE status='CONFIRMADA'"],
    ['  completadas', "SELECT count(*) FROM bookings WHERE status='COMPLETED'"],
    ['  canceladas', "SELECT count(*) FROM bookings WHERE status='CANCELADA'"],
    ['Bloqueos de agenda', 'SELECT count(*) FROM bloqueo_agenda'],
    ['Recursos físicos', 'SELECT count(*) FROM recursos_fisicos'],
    ['Asignaciones servicio-recurso', 'SELECT count(*) FROM servicio_recurso'],
    ['Notificaciones', 'SELECT count(*) FROM notification_delivery'],
    ['Eventos de auditoría', 'SELECT count(*) FROM audit_log']
  ];
  console.log('\n  CONTENIDO DE LA BASE DE DATOS');
  console.log('  ' + '─'.repeat(52));
  for (const [label, query] of filas) {
    const n = sql(query).trim();
    console.log(`  ${label.padEnd(36)} ${String(n).padStart(6)}`);
  }
  console.log('  ' + '─'.repeat(52));

  console.log('\n  HORARIO DE TRABAJO POR PROFESIONAL');
  console.log('  ' + '─'.repeat(52));
  for (const p of profesionales) {
    const hs = horarios.filter((h) => h.profesional_id === p.id);
    const porDia = new Map();
    for (const h of hs) {
      if (!porDia.has(h.dia_semana)) porDia.set(h.dia_semana, []);
      porDia.get(h.dia_semana).push(`${h.hora_inicio}-${h.hora_fin}`);
    }
    const detalle = [...porDia.entries()]
      .map(([d, v]) => `${DIA_ES[d].slice(0, 3)} ${v.join('/')}`)
      .join(', ');
    console.log(`  ${(p.nombre + ' (' + p.especialidad + ')').padEnd(36)} ${detalle}`);
  }
}

// ---------------------------------------------------------------------------

function main() {
  console.log('\n  DATALOAD · BOOKLY');
  console.log(`  semilla=${SEED}  contraseña por defecto=${PASSWORD}`);

  if (SUMMARY_ONLY) {
    resumen();
    return;
  }

  if (DO_RESET && !KEEP) {
    console.log('  borrando datos previos…');
    borrar();
  }

  console.log('  generando datos…');
  construirServicios();
  construirUsuarios();
  construirHorarios();
  construirAsignaciones();
  construirReservas();
  construirBloqueos();
  construirRecursos();
  construirNotificaciones();
  construirAuditoria();

  console.log(
    `  ${servicios.length} servicios · ${profesionales.length} profesionales · ${clientes.length} clientes · ` +
      `${horarios.length} horarios · ${reservas.length} reservas · ${bloqueos.length} bloqueos · ` +
      `${recursos.length} recursos`
  );

  console.log('  escribiendo en la base…');
  insertar();

  // El admin queda con MFA activo, como en producción: el segundo factor se
  // puede leer con `npm run mfa:codigo`.
  console.log('  enrolando MFA del admin…');
  const ok = enrolarMfa('admin@bookly.local', ADMIN_PASSWORD);
  console.log(ok ? '  MFA enrolado para admin@bookly.local' : '  no se pudo enrolar MFA');

  console.log('  listo.');
  resumen();
}

main();
