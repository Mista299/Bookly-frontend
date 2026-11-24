# BOOKLY — Frontend

Frontend de BOOKLY, una aplicación web para la gestión de citas de salones de belleza y barberías. El mismo frontend se empaqueta como aplicación Android mediante Capacitor.

## Stack

- SvelteKit 2 y Svelte 5
- TypeScript y SCSS
- Vite 5
- Capacitor 8 para Android
- Playwright para pruebas E2E

## Inicio rápido

```bash
npm install
npm run dev
```

La aplicación web queda disponible en `http://127.0.0.1:5173`.

El frontend espera que el backend esté disponible en `http://localhost:18080` durante el desarrollo. Para cambiar esta ruta, crea un `.env.local` en la raíz:

```env
VITE_PROXY_TARGET=http://localhost:18080
```

Consulta la [guía de comandos](docs/guides/comandos.md) para desarrollo web, Android, pruebas, MFA y diagnóstico.

## Comandos principales

```bash
npm run dev              # servidor web de desarrollo
npm run build            # build web de producción
npm run check            # validaciones TypeScript y Svelte
npm run test:e2e         # pruebas E2E
npm run dataload         # carga datos de demostración en la base
npm run android:apk      # APK debug
npm run android:apk:release
```

## Datos de demostración

`npm run dataload` puebla la base con un salón de belleza completo y
coherente: usuarios de los tres roles, catálogo de servicios, profesionales
con **horarios de trabajo** (agenda y turnos), reservas pasadas y futuras,
bloqueos de agenda, recursos físicos limitados y su auditoría.

```bash
npm run dataload           # genera los datos
npm run dataload:reset     # borra lo anterior y regenera
npm run dataload:verificar # 20 controles de integridad sobre los datos
```

Los datos son **deterministas** (semilla fija): la misma semilla produce
siempre la misma base, así que las pruebas son reproducibles. Se puede
cambiar con `DATALOAD_SEED`.

Las reservas no son aleatorias: cada una cae dentro del horario publicado
de su profesional, dura lo que dura el servicio y no se solapa con otra
(es lo mismo que valida el backend al crearlas).

| Rol | Correo | Contraseña |
|---|---|---|
| Administrador | `admin@bookly.local` | `Admin123!Pass` (pide MFA) |
| Profesional | `prof.sofia@bookly.local` | `Prof123!Pass` |
| Cliente | `cliente.maria@bookly.local` | `Client123!Pass` |

El administrador queda con MFA enrolado: el código de 6 dígitos se obtiene con
`npm run mfa:codigo`.

> Si después de generar los datos corrés la suite E2E, su seed agrega
> servicios y reservas propios que no siguen estas reglas. Para volver al
> estado limpio: `npm run dataload:reset`.


## Documentación

La documentación está organizada por tema en `docs/`:

| Ruta | Contenido |
|---|---|
| [`docs/guides/`](docs/guides/) | Comandos de uso diario y referencias rápidas |
| [`docs/development/`](docs/development/) | Desarrollo con celular y pruebas E2E |
| [`docs/mobile/`](docs/mobile/) | Android, APK, testing y UI/UX móvil |
| [`docs/design/`](docs/design/) | Contrato de diseño y manifiesto visual |
| [`docs/presentation/`](docs/presentation/) | Guion, diseño y artefactos de presentación |
| [`docs/archive/`](docs/archive/) | Documentos históricos o de planificación |

### Guías principales

- [Comandos del proyecto](docs/guides/comandos.md)
- [Desarrollo contra un celular real](docs/development/celular.md)
- [Pruebas E2E](docs/development/tests-e2e.md)
- [APK Android, testing y UI/UX](docs/mobile/apk-android.md)

## Variables de entorno

### Desarrollo web

El navegador usa rutas relativas (`/api/v1`) y Vite las envía al backend mediante el proxy configurado en `vite.config.js`.

```env
# .env.local (opcional)
VITE_PROXY_TARGET=http://localhost:18080
```

### Build Android

El APK no dispone del proxy de Vite, por lo que necesita una URL absoluta en `.env.android`:

```env
# Dispositivo físico con adb reverse
VITE_API_URL=http://localhost:18080/api/v1

# Emulador de Android
# VITE_API_URL=http://10.0.2.2:18080/api/v1
```

No subas al repositorio archivos `.env.local` que contengan secretos. Las variables `VITE_*` quedan incorporadas al bundle del navegador y no deben usarse para guardar credenciales.

## Estructura principal

```text
frontend/
├── docs/                  # documentación organizada
├── presentacion-bookly/   # código fuente de la presentación
├── resources/             # recursos para iconos y splash nativos
├── scripts/               # utilidades de desarrollo Android y MFA
├── src/                   # aplicación SvelteKit
├── static/                # recursos estáticos y fuentes
├── tests/e2e/             # suite Playwright
├── capacitor.config.ts
├── package.json
└── vite.config.js
```

## Funcionalidad del Sprint 3

Rutas nuevas, con su historia de usuario:

| Ruta | HU | Qué hace |
|---|---|---|
| `/admin/reports` | HU-15, HU-16 | Ocupación de agendas (barras por día y por profesional) y uso general de la plataforma. El panel de uso exige MFA. |
| `/admin/resources` | HU-11 | Registro de recursos físicos de capacidad limitada y su asociación con servicios. |
| `/professional/blocks` | HU-05 | Bloqueos temporales de agenda. Si hay citas confirmadas en la franja, el backend rechaza el bloqueo y la pantalla lista las afectadas. |
| `/professional/agenda` | HU-14 | Agenda del día y consulta por rango de fechas. |
| `/customer/agenda` | HU-13 | Historial paginado con filtros de fecha, estado y orden. |

Si una reserva se rechaza porque el recurso físico del servicio ya no está
libre, la pantalla de reserva lo explica con un aviso y sugiere otra franja.

El detalle de la implementación y de los problemas encontrados durante el
Sprint 3 está en [`docs/PLAN-SPRINT3-FRONTEND.md`](docs/PLAN-SPRINT3-FRONTEND.md).

### Requisito del backend para el APK

El APK no usa el proxy de Vite: el WebView de Capacitor llama directamente a
`http://localhost:18080`. Para que el preflight CORS no falle, el backend debe
aceptar el origen `http://localhost`:

```properties
app.cors.allowed-origins=http://127.0.0.1:5173,http://localhost:5173,http://localhost
```
