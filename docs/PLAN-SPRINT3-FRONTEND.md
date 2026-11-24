# Plan de trabajo — Sprint 3 Frontend

Fecha: 2026-11-22 → 2026-11-23
Alcance: completar la UI del frontend para las HUs del Sprint 3, con tests y build web + APK verdes.

---

## 1. Entorno verificado (hechos, no supuestos)

- Backend Spring Boot en **`:18080`** (el proyecto entero apunta a ese puerto: proxy de Vite, tests E2E, `.env.android`, scripts de adb).
  - El proceso original corría en `:8080` → movido a `:18080` en lugar de tocar ~20 archivos.
- DB real: Postgres `127.0.0.1:55432`, base **`bookly_test`**, user `bookly_test`.
  - El contenedor Docker `backendcf-db` apunta a OTRA base (`backendcf`): sembrar/limpiar ahí no toca los datos que ve la app.
  - `tests/e2e/db.ts` resuelve el modo (`docker`/`local`) leyendo el `DB_URL` del proceso del backend.
- Credenciales: `cliente1@bookly.local` / `Client123!Pass` (CUSTOMER), `prof.cristian@bookly.local` / `Prof123!Pass` (PROFESSIONAL), `admin@bookly.local` / `Admin123!Pass` (ADMIN, con MFA).

## 2. Hallazgo central: el backend estaba desactualizado

El jar en ejecución era de una rama vieja (`qa/sprint3-integracion`), **sin** los endpoints de recursos. Las ramas `feature/hu-11-registro-recursos` y `feature/hu-12-sobreocupacion-recursos` existen, y **`main` ya las integró** (commit `f40941e`). Se compiló `main` y se sustituyó el jar.

Contrato final verificado en vivo (HTTP + payload):

| HU | Endpoint | Estado |
|---|---|---|
| HU-05 | `GET/POST/DELETE /api/v1/horarios/{profesionalId}/bloqueos` | ✅ |
| HU-11 | `GET/POST/PUT /api/v1/recursos`, `/api/v1/recursos/asignaciones/servicios/{id}` | ✅ |
| HU-12 | Validación transaccional en la reserva → 409 `RESOURCE_UNAVAILABLE` | ✅ |
| HU-13 | `GET /api/v1/reservas/cliente/historial?from&to&status&page&size&order` | ✅ |
| HU-14 | `GET /api/v1/reservas/profesional/agenda?from&to` | ✅ |
| HU-15 | `GET /api/v1/reportes/ocupacion?periodo\|desde&hasta` | ✅ |
| HU-16 | `GET /api/v1/reportes/general` (requiere `REPORT_MFA_VERIFIED`) + `/auditoria` | ✅ |

**Las 7 HUs del Sprint 3 quedan implementadas de extremo a extremo.**

## 3. Qué se construyó en el frontend

| Archivo | HU | Qué hace |
|---|---|---|
| `src/lib/types/block.ts`, `report.ts`, `history.ts`, `resource.ts` | — | Tipos del contrato de la API |
| `src/lib/services/block.ts`, `report.ts`, `resource.ts` | — | Capa de servicios |
| `src/routes/professional/blocks/+page.svelte` | HU-05 | Crear/listar/eliminar bloqueos; aviso in-modal con las citas en conflicto |
| `src/routes/customer/agenda/+page.svelte` | HU-13 | Historial paginado con filtros (fecha/estado/orden) y mensaje de vacío del backend |
| `src/routes/professional/agenda/+page.svelte` | HU-14 | Agenda del día + rango de fechas + "agenda libre" |
| `src/routes/admin/reports/+page.svelte` + `GeneralReportPanel.svelte` | HU-15/16 | Ocupación (barras por día y profesional) + uso de plataforma + auditoría |
| `src/routes/admin/resources/+page.svelte` | HU-11 | CRUD de recursos físicos + asociación con servicios |
| `src/routes/customer/services/[id]/+page.svelte` | HU-12 | Mensaje específico cuando el recurso físico ya no está libre |

## 4. Bugs reales encontrados y corregidos

1. **El APK no podía llamar a la API (CORS).** El WebView de Capacitor sirve desde `http://localhost`, y el backend solo aceptaba los orígenes de Vite (`:5173`). El preflight OPTIONS devolvía 403 y la app no hacía login. Fix: `app.cors.allowed-origins` incluye `http://localhost`.
   - *Solo se detectaba probando el APK en el emulador: la versión web usa el proxy de Vite y nunca hacía CORS.*
2. **El frontend esperaba `BOOKING_CONFLICT`, pero el backend emite `SLOT_OCUPADO`.** Los conflictos de horario caían en el toast genérico de error. Fix: clasificador `classifyBookingRejection` que acepta ambos códigos y distingue el rechazo por recurso físico.
3. **El log de auditoría no tenía filtro por tipo de acción.** Con miles de `REPORT_VIEWED` las entradas del seed quedaban fuera de la primera página. Fix: filtro por `actionType` (el backend solo pagina, así que se filtra en cliente sobre todas las páginas).
4. **`tests/e2e/db.ts` apuntaba a la base equivocada** (Docker en vez de la del backend). Fix: resolución por `DB_URL` del proceso vivo.
5. **`playwright.config.ts` no tenía `webServer`** → 400 tests morían con `ERR_CONNECTION_REFUSED` si el dev server caía.
6. **`readEnrolledSecret` buscaba la clave MFA en una ruta inexistente** (`backend/cf/.env` vs `backendcf/.env`) → los tests de admin morían con "no se pudo leer el secret". Ahora prueba varias rutas y `loginAdmin` se auto-repara.
7. **Bug en el `db.ts` propio:** `-tAc` junto a `-c` hace que psql ignore el SQL.

## 5. Verificación

- `npm run check` → 0 errores, 0 warnings.
- `npm run build` → OK.
- Suite E2E → **432 tests** (393 previos + 39 nuevos de Sprint 3).
- APK debug y release compilados; verificados en emulador Android (API 34) vía Chrome DevTools Protocol: login real, token persistido, las 6 rutas nuevas de Sprint 3 renderizando datos reales, 0 errores de red, sin overflow horizontal.

## 6. Pendiente / decisiones del equipo

- El backend con el fix de CORS vive en un worktree (`/tmp/opencode/backend-main`). **Hay que portar el cambio de `application.properties` al repo** (`backendcf`) para que no se pierda.
- `main` del backend está 48 commits por delante de `qa/sprint3-integracion`: conviene alinear ramas.
- HU-16: el panel de reportes exige MFA (`REPORT_MFA_VERIFIED`); sin segundo factor devuelve 403 y la UI lo explica con calma.
