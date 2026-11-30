/**
 * Acceso a la base de datos de pruebas.
 *
 * La app puede correr contra dos|Postgres:
 *   1. El contenedor Docker `backendcf-db` (puerto 55432 published, base `backendcf`).
 *   2. Un Postgres local (puerto 5432 / 55432, base `bookly_test`).
 *
 * Antes se usaba `docker exec backendcf-db psql ...` fijo, lo que rompia la
 * suite cuando el backend corria contra otro Postgres. Ahora se resuelve por
 * variables de entorno con fallback a la configuracion del compose.
 *
 * Variables soportadas (todas opcionales):
 *   E2E_DB_MODE=docker|local   (auto-detecta: si el contenedor existe, docker)
 *   E2E_DB_HOST, E2E_DB_PORT, E2E_DB_NAME, E2E_DB_USER, E2E_DB_PASSWORD
 */
import { exec } from 'node:child_process';

const CONTAINER = process.env.E2E_DB_CONTAINER ?? 'backendcf-db';

function mode(): 'docker' | 'local' {
  const explicit = process.env.E2E_DB_MODE;
  if (explicit === 'docker' || explicit === 'local') return explicit;

  // La autodetección debe seguir a la base de datos que USA EL BACKEND, no a
  // la que "está corriendo" en Docker. Si el backend apunta a un Postgres
  // local (DB_URL) y el contenedor de Docker apunta a otra base, sembrar y
  // limpiar la del contenedor no toca la que ve la app: la suite miente.
  //
  // Por eso primero se lee DB_URL del proceso del backend (o la variable de
  // entorno) y solo si no se puede determinar se cae a la heurística del
  // contenedor.
  const backendUrl =
    process.env.DB_URL ?? process.env.E2E_DB_URL ?? readBackendDbUrlFromProcess();
  if (backendUrl) {
    return backendUrl.includes('localhost') || backendUrl.includes('127.0.0.1')
      ? 'local'
      : 'docker';
  }

  // Sin información del backend: si el contenedor existe y corre, lo preferimos.
  try {
    const out = execSyncSafe(
      `docker inspect -f '{{.State.Running}}' ${CONTAINER} 2>/dev/null`
    );
    if (out.trim() === 'true') return 'docker';
  } catch {
    // sin docker o sin permiso: caemos a local
  }
  return 'local';
}

/**
 * Intenta deducir el JDBC url del backend corriendo, leyendo el entorno del
 * proceso java. Devuelve null si no se puede.
 */
function readBackendDbUrlFromProcess(): string | null {
  try {
    const { execSync } = require('node:child_process') as typeof import('node:child_process');
    const out = execSync(
      `ps -eo pid,args | grep '[b]ackendcf-0.0.1-SNAPSHOT.jar' | awk '{print $1}'`,
      { encoding: 'utf8' }
    );
    const pid = out.trim().split('\n')[0];
    if (!pid) return null;
    const env = execSync(`tr '\\0' '\\n' < /proc/${pid}/environ`, { encoding: 'utf8' });
    const match = env.match(/^DB_URL=(.+)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function execSyncSafe(cmd: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { execSync } = require('node:child_process') as typeof import('node:child_process');
  return execSync(cmd, { encoding: 'utf8' });
}

function localConf() {
  return {
    host: process.env.E2E_DB_HOST ?? '127.0.0.1',
    port: process.env.E2E_DB_PORT ?? '55432',
    name: process.env.E2E_DB_NAME ?? 'bookly_test',
    user: process.env.E2E_DB_USER ?? 'bookly_test',
    password: process.env.E2E_DB_PASSWORD ?? 'bookly_test_local_2026'
  };
}

function dockerConf() {
  return {
    container: CONTAINER,
    name: process.env.E2E_DB_NAME ?? 'backendcf',
    user: process.env.E2E_DB_USER ?? 'backendcf'
  };
}

/**
 * Ejecuta una sentencia SQL y devuelve su salida.
 * @param sql sentencia(s) SQL
 * @param flags flags extra de psql (ej. '-tAc' para tuples-only)
 */
export function psql(sql: string, flags = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const m = mode();
    let cmd: string;

    // `-c` debe ser el ÚLTIMO argumento de psql. Además, un flag agrupado
    // como `-tAc` NO puede coexistir con `-c`: psql interpretaría la "c" como
    // la opción -c sin valor y trataría el SQL como un argumento suelto
    // ("se ignoró argumento extra"). Por eso se separan las letras.
    const clean = flags.replace(/-[a-zA-Z]*c[a-zA-Z]*/g, (m2) =>
      m2.replace(/c/g, '')
    );

    if (m === 'docker') {
      const c = dockerConf();
      cmd = `docker exec ${c.container} psql -U ${c.user} -d ${c.name} ${clean} -c ${JSON.stringify(sql)}`;
    } else {
      const c = localConf();
      cmd = `PGPASSWORD=${JSON.stringify(c.password)} psql -h ${c.host} -p ${c.port} -U ${c.user} -d ${c.name} ${clean} -c ${JSON.stringify(sql)}`;
    }
    exec(cmd, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`psql fallo: ${stderr || err.message}`));
        return;
      }
      resolve(stdout ?? '');
    });
  });
}

/** Igual que psql pero no lanza: devuelve '' si falla. */
export async function psqlSafe(sql: string, flags = ''): Promise<string> {
  try {
    return await psql(sql, flags);
  } catch {
    return '';
  }
}
