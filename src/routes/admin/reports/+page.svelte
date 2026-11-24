<script lang="ts">
  import PageHead from '$lib/components/PageHead.svelte';
  import Button from '$lib/components/Button.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import GeneralReportPanel from '$lib/components/GeneralReportPanel.svelte';
  import { reportService } from '$lib/services/report';
  import { auditService } from '$lib/services/audit';
  import { formatApiError, isApiError } from '$lib/services/errors';
  import { toasts } from '$lib/stores/toasts';
  import { auth } from '$lib/stores/auth';
  import type { GeneralReport, OccupancyReport, ReportPeriod } from '$lib/types/report';
  import type { AuditLogPageResponse } from '$lib/types/audit';
  import type { DayOfWeek } from '$lib/types/schedule';
  import {
    ArrowRight,
    CalendarRange,
    Clock,
    FileClock,
    Info,
    TrendingUp,
    UserRound
  } from 'lucide-svelte';

  /**
   * Estructura de la página: tres secciones apiladas (no pestañas).
   *
   * - La sección A responde "¿cuánto se ocuparon las agendas?" (HU-15).
   * - La sección B responde "¿cómo se usó la plataforma?" (HU-16).
   * - La sección C responde "¿qué actividad registró el sistema?" (auditoría).
   *
   * Apiladas, todas son legibles de un vistazo en escritorio y no obligan
   * a un clic extra ni a gestionar roles ARIA de tablist/teclado.
   *
   * PERIODO COMPARTIDO
   * ------------------
   * Las secciones A y B (ocupación y reporte general) comparten UN único
   * control de periodo. Ambas midieron la misma ventana temporal y el
   * administrador que compara "ocupación" con "reservas totales" quiere ver
   * las dos cifras sobre el mismo rango: dos selectores obligarían a
   * sincronizar a mano y a dudar de si lo que se ve corresponde al periodo
   * activo. La auditoría (sección C) NO usa este control porque su ventana
   * es fija (últimos 30 días) y la muestra como dato, no como filtro.
   */

  type Period = ReportPeriod;

  const PERIOD_OPTIONS: { value: Period; label: string }[] = [
    { value: 'SEMANA', label: 'Semana' },
    { value: 'MES', label: 'Mes' }
  ];

  const DAY_LABELS: Record<DayOfWeek, string> = {
    MONDAY: 'Lunes',
    TUESDAY: 'Martes',
    WEDNESDAY: 'Miércoles',
    THURSDAY: 'Jueves',
    FRIDAY: 'Viernes',
    SATURDAY: 'Sábado',
    SUNDAY: 'Domingo'
  };

  const DAY_ORDER: DayOfWeek[] = [
    'MONDAY',
    'TUESDAY',
    'WEDNESDAY',
    'THURSDAY',
    'FRIDAY',
    'SATURDAY',
    'SUNDAY'
  ];

  let period = $state<Period>('MES');
  let report = $state<OccupancyReport | null>(null);
  let reportLoading = $state(true);
  let reportError = $state(false);

  let general = $state<GeneralReport | null>(null);
  let generalLoading = $state(true);
  /**
   * Mensaje de error ya traducido a texto legible. `null` = sin error.
   * El 403 por falta de MFA se distingue con el flag `generalMfaRequired`.
   */
  let generalError = $state<string | null>(null);
  let generalMfaRequired = $state(false);

  let audit = $state<AuditLogPageResponse | null>(null);
  let auditLoading = $state(true);
  let auditError = $state(false);

  /**
   * Normaliza un porcentaje recibido del backend.
   * El backend garantiza 0..100, pero un valor nulo/NaN rompería el ancho de
   * la barra, así que se recorta al rango válido antes de usarlo.
   */
  function safePercent(value: number | null | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 100) return 100;
    return value;
  }

  /** Minutos a texto legible: "12 h 30 min", "45 min", "2 h". */
  function formatMinutes(minutes: number | null | undefined): string {
    const total = typeof minutes === 'number' && Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
    const h = Math.floor(total / 60);
    const min = total % 60;
    if (h === 0) return `${min} min`;
    if (min === 0) return `${h} h`;
    return `${h} h ${min} min`;
  }

  /** Etiqueta de un profesional; el backend puede devolver null. */
  function professionalLabel(name: string | null | undefined, id: string): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed) return trimmed;
    if (id) return `Profesional ${id.slice(0, 8)}`;
    return 'Profesional sin nombre';
  }

  /** ¿El profesional/día tiene capacidad publicada? Si no, no hay % que mostrar. */
  function hasCapacity(capacityMinutes: number | null | undefined): boolean {
    return (
      typeof capacityMinutes === 'number' &&
      Number.isFinite(capacityMinutes) &&
      capacityMinutes > 0
    );
  }

  const days = $derived.by(() => {
    const list = report?.byDayOfWeek ?? [];
    // Si el backend no devolvió ningún día, se devuelve la lista vacía para
    // que la pantalla lo diga explícitamente en vez de dibujar siete barras
    // vacías que parecen un reporte real.
    if (list.length === 0) return [];
    // El backend siempre devuelve los 7 días, pero si faltara alguno se
    // completa con ceros para no romper la lectura de la serie.
    const byDay = new Map<DayOfWeek, (typeof list)[number]>();
    for (const item of list) byDay.set(item.dayOfWeek, item);
    return DAY_ORDER.map(
      (day) =>
        byDay.get(day) ?? {
          dayOfWeek: day,
          bookedMinutes: 0,
          capacityMinutes: 0,
          occupancyPercent: 0
        }
    );
  });

  const professionals = $derived(report?.byProfessional ?? []);

  const overallPercent = $derived(safePercent(report?.overallOccupancyPercent));

  const hasOccupancyData = $derived(
    (report?.byDayOfWeek?.some((d) => (d.bookedMinutes ?? 0) > 0) ?? false) ||
      (report?.byProfessional?.some((p) => (p.bookedMinutes ?? 0) > 0) ?? false)
  );

  const rangeLabel = $derived.by(() => {
    if (!report) return '';
    const from = report.from?.trim();
    const to = report.to?.trim();
    if (!from || !to) return '';
    return `${formatIsoDate(from)} → ${formatIsoDate(to)}`;
  });

  function formatIsoDate(value: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!m) return value;
    const [, y, mo, d] = m;
    const months = [
      'enero',
      'febrero',
      'marzo',
      'abril',
      'mayo',
      'junio',
      'julio',
      'agosto',
      'septiembre',
      'octubre',
      'noviembre',
      'diciembre'
    ];
    const monthIndex = Number(mo) - 1;
    const monthName = months[monthIndex] ?? mo;
    return `${Number(d)} de ${monthName} de ${y}`;
  }

  const auditEvents = $derived(audit?.content?.slice(0, 5) ?? []);

  const auditTotal = $derived(audit?.totalElements ?? 0);

  /**
   * Rango exacto consultado al backend. Se guarda en estado al cargar para
   * que la etiqueta de la pantalla coincida siempre con la petición real.
   */
  let auditRange = $state<{ from: string; to: string } | null>(null);

  const auditRangeLabel = $derived(
    auditRange ? `${formatIsoDate(auditRange.from)} → ${formatIsoDate(auditRange.to)}` : ''
  );

  async function loadReport() {
    reportLoading = true;
    reportError = false;
    try {
      report = await reportService.occupancy(period);
    } catch (err) {
      report = null;
      reportError = true;
      const msg = isApiError(err)
        ? formatApiError(err, 'No se pudo cargar el reporte de ocupación.')
        : 'No se pudo cargar el reporte de ocupación.';
      toasts.push(msg, 'danger');
    } finally {
      reportLoading = false;
    }
  }

  /**
   * Carga el reporte general de uso de la plataforma (HU-16).
   *
   * A diferencia de los otros dos reportes, este endpoint exige la autoridad
   * `REPORT_MFA_VERIFIED`. Si el administrador no completó el segundo factor,
   * el backend responde 403 con `ACCESS_DENIED` y el mensaje genérico
   * "No tiene permisos para este recurso". Ese caso no es un fallo de la
   * pantalla ni del backend: es una condición de seguridad que se explica
   * con calma en el panel en vez de dejar un error seco.
   */
  async function loadGeneral() {
    generalLoading = true;
    generalError = null;
    generalMfaRequired = false;
    try {
      general = await reportService.general(period);
    } catch (err) {
      general = null;
      const apiError = isApiError(err) ? err : null;
      generalMfaRequired = apiError?.status === 403;
      generalError = generalMfaRequired
        ? null
        : isApiError(err)
          ? formatApiError(err, 'No se pudo cargar el reporte general.')
          : 'No se pudo cargar el reporte general.';
      // El 403 por MFA se explica en el panel, no como error emergente: no es
      // un fallo transitorio que el usuario pueda "reintentar" sin rehacer el
      // login, así que un toast de error sería confuso.
      if (!generalMfaRequired) {
        toasts.push(generalError ?? 'No se pudo cargar el reporte general.', 'danger');
      }
    } finally {
      generalLoading = false;
    }
  }

  async function loadAudit() {
    auditLoading = true;
    auditError = false;
    try {
      const to = new Date();
      const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
      auditRange = { from: from.toISOString(), to: to.toISOString() };
      audit = await auditService.list({
        from: auditRange.from,
        to: auditRange.to,
        page: 0,
        size: 5
      });
    } catch (err) {
      audit = null;
      auditError = true;
      const msg = isApiError(err)
        ? formatApiError(err, 'No se pudo cargar el resumen de auditoría.')
        : 'No se pudo cargar el resumen de auditoría.';
      toasts.push(msg, 'danger');
    } finally {
      auditLoading = false;
    }
  }

  // El bootstrap de la sesión puede terminar después de montar la página:
  // se recarga cuando el usuario autenticado cambia (mismo patrón que
  // customer/agenda).
  let lastUserId: string | null = null;
  $effect(() => {
    const uid = $auth.user?.id ?? null;
    if (uid && uid !== lastUserId) {
      lastUserId = uid;
      void loadReport();
      void loadGeneral();
      void loadAudit();
    } else if (!uid) {
      lastUserId = null;
    }
  });

  /**
   * Cambiar el periodo vuelve a pedir los reportes al backend.
   *
   * El periodo es compartido por las secciones A (ocupación) y B (reporte
   * general), así que ambas peticiones se disparan juntas: así las dos
   * cifras siempre describen la misma ventana temporal.
   */
  let lastPeriod: Period | null = null;
  $effect(() => {
    const current = period;
    if (lastPeriod === null) {
      lastPeriod = current;
      return;
    }
    if (current !== lastPeriod) {
      lastPeriod = current;
      void loadReport();
      void loadGeneral();
    }
  });

  function formatEventDate(iso: string): string {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return new Intl.DateTimeFormat('es-CO', { dateStyle: 'short', timeStyle: 'short' }).format(d);
    } catch {
      return iso;
    }
  }
</script>

<svelte:head>
  <title>Reportes · BOOKLY Administración</title>
</svelte:head>

<PageHead
  eyebrow="Analítica"
  title="Reportes."
  description="Ocupación de las agendas, uso general de la plataforma y actividad reciente."
/>

<!--
  Control de periodo compartido por las secciones A (ocupación) y B (uso de
  la plataforma). Vive fuera de ambas secciones a propósito para que el
  alcance del filtro sea evidente: los dos reportes de arriba se calculan
  siempre sobre el mismo rango.
-->
<div class="toolbar">
  <p class="toolbar__label" id="period-label">Periodo de los reportes</p>
  <div class="period" role="group" aria-labelledby="period-label">
    {#each PERIOD_OPTIONS as opt (opt.value)}
      <button
        type="button"
        class="period__btn"
        class:is-active={period === opt.value}
        aria-pressed={period === opt.value}
        onclick={() => (period = opt.value)}
      >
        {opt.label}
      </button>
    {/each}
  </div>
</div>

<!-- ===================== Sección A · Ocupación (HU-15) ===================== -->
<section class="block" data-od-id="reports-occupancy" aria-labelledby="reports-occupancy-title">
  <div class="block__head">
    <div class="block__heading">
      <h2 class="block__title" id="reports-occupancy-title">Ocupación de agendas</h2>
      <p class="block__desc">
        Porcentaje de las franjas reservadas sobre la capacidad publicada de cada profesional.
      </p>
    </div>
  </div>

  {#if reportLoading}
    <div class="loading" aria-busy="true">
      <Skeleton lines={2} avatar />
      <Skeleton lines={3} />
    </div>
  {:else if reportError}
    <div class="panel panel--error">
      <p class="panel__title">No se pudo cargar el reporte de ocupación.</p>
      <p class="panel__desc">
        Revisa la conexión e inténtalo de nuevo. Los datos mostrados abajo son los de la última
        carga correcta.
      </p>
      <Button variant="secondary" onclick={() => void loadReport()}>
        <CalendarRange size={16} /> Reintentar
      </Button>
    </div>
  {:else if report}
    <div class="hero">
      <div class="hero__main">
        <p class="hero__label">Ocupación total del periodo</p>
        <p class="hero__value" data-od-id="reports-overall">
          {overallPercent.toFixed(1)}<span class="hero__unit"> %</span>
        </p>
        <p class="hero__range">
          <CalendarRange size={14} aria-hidden="true" />
          {rangeLabel || 'Rango no disponible'}
        </p>
      </div>
      <dl class="hero__facts">
        <div class="hero__fact">
          <dt>Profesionales con agenda</dt>
          <dd>{professionals.length}</dd>
        </div>
        <div class="hero__fact">
          <dt>Días con agenda configurada</dt>
          <dd>{days.filter((d) => hasCapacity(d.capacityMinutes)).length}</dd>
        </div>
      </dl>
    </div>

    {#if !hasOccupancyData}
      <div class="notice" data-od-id="reports-no-data">
        <Info size={16} aria-hidden="true" />
        <p>
          En este periodo no hay reservas registradas. El reporte está correcto: los porcentajes
          aparecen en cero porque todavía no se ha reservado ningún horario.
        </p>
      </div>
    {/if}

    <!-- Por día de la semana -->
    <article class="panel">
      <h3 class="panel__heading">Por día de la semana</h3>
      {#if days.length === 0}
        <p class="panel__desc">El backend no devolvió días para este periodo.</p>
      {:else}
        <ul class="bars" role="list">
          {#each days as day (day.dayOfWeek)}
            {@const percent = safePercent(day.occupancyPercent)}
            {@const capacity = hasCapacity(day.capacityMinutes)}
            <li class="bar-row">
              <span class="bar-row__label">{DAY_LABELS[day.dayOfWeek] ?? day.dayOfWeek}</span>
              <span class="bar-row__track">
                <span
                  class="bar-row__fill"
                  class:is-empty={!capacity}
                  style="width: {capacity ? percent : 0}%"
                ></span>
              </span>
              <span class="bar-row__value">
                {capacity ? `${percent.toFixed(1)} %` : 'Sin agenda'}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </article>

    <!-- Por profesional -->
    <article class="panel">
      <h3 class="panel__heading">Por profesional</h3>
      {#if professionals.length === 0}
        <EmptyState
          level={3}
          title="Sin profesionales en el reporte."
          description="No hay profesionales registrados con agenda en este periodo."
        >
          {#snippet icon()}
            <UserRound size={22} />
          {/snippet}
        </EmptyState>
      {:else}
        <ul class="pros" role="list">
          {#each professionals as p (p.professionalId)}
            {@const percent = safePercent(p.occupancyPercent)}
            {@const capacity = hasCapacity(p.capacityMinutes)}
            <li class="pro-row">
              <div class="pro-row__head">
                <span class="pro-row__name">{professionalLabel(p.professionalName, p.professionalId)}</span>
                <span class="pro-row__percent">
                  {capacity ? `${percent.toFixed(1)} %` : 'Sin agenda'}
                </span>
              </div>
              <span class="pro-row__track">
                <span
                  class="pro-row__fill"
                  class:is-empty={!capacity}
                  style="width: {capacity ? percent : 0}%"
                ></span>
              </span>
              <dl class="pro-row__meta">
                <div class="pro-row__pair">
                  <dt>Reservado</dt>
                  <dd>{formatMinutes(p.bookedMinutes)}</dd>
                </div>
                <div class="pro-row__pair">
                  <dt>Capacidad</dt>
                  <dd>{formatMinutes(p.capacityMinutes)}</dd>
                </div>
              </dl>
            </li>
          {/each}
        </ul>
      {/if}
    </article>
  {/if}
</section>

<!-- ================ Sección B · Uso de la plataforma (HU-16) ================ -->
<section class="block block--second" data-od-id="reports-usage" aria-labelledby="reports-usage-title">
  <div class="block__head">
    <div class="block__heading">
      <h2 class="block__title" id="reports-usage-title">Uso de la plataforma</h2>
      <p class="block__desc">
        Volumen de reservas, cancelaciones, recursos empleados e ingresos reconocidos en el
        periodo seleccionado.
      </p>
    </div>
  </div>

  <GeneralReportPanel
    report={general}
    loading={generalLoading}
    mfaRequired={generalMfaRequired}
    errorMessage={generalError}
    onRetry={() => void loadGeneral()}
  />
</section>

<!-- ================ Sección C · Auditoría ================ -->
<section class="block block--third" data-od-id="reports-audit" aria-labelledby="reports-audit-title">
  <div class="block__head">
    <div class="block__heading">
      <h2 class="block__title" id="reports-audit-title">Actividad registrada</h2>
      <p class="block__desc">Actividad registrada por el sistema en los últimos 30 días.</p>
    </div>
  </div>

  {#if auditLoading}
    <div class="loading" aria-busy="true">
      <Skeleton lines={2} avatar />
      <Skeleton lines={3} />
    </div>
  {:else if auditError}
    <div class="panel panel--error">
      <p class="panel__title">No se pudo cargar el resumen de auditoría.</p>
      <p class="panel__desc">
        El reporte de ocupación y el reporte general no se ven afectados. Puedes abrir la
        auditoría completa para consultarla con sus filtros.
      </p>
      <Button variant="secondary" onclick={() => void loadAudit()}>
        <FileClock size={16} /> Reintentar
      </Button>
    </div>
  {:else}
    <div class="usage">
      <article class="usage__stat">
        <span class="usage__icon" aria-hidden="true"><TrendingUp size={18} /></span>
        <div class="usage__main">
          <p class="usage__label">Eventos registrados</p>
          <p class="usage__value">{auditTotal}</p>
          <p class="usage__hint">Movimientos registrados en la bitácora del periodo.</p>
        </div>
      </article>

      <article class="usage__stat">
        <span class="usage__icon" aria-hidden="true"><Clock size={18} /></span>
        <div class="usage__main">
          <p class="usage__label">Periodo consultado</p>
          <p class="usage__value usage__value--text">
            {auditRangeLabel || 'Últimos 30 días'}
          </p>
          <p class="usage__hint">Ventana de 30 días usada para el resumen.</p>
        </div>
      </article>
    </div>

    <article class="panel">
      <div class="panel__head">
        <h3 class="panel__heading">Actividad reciente</h3>
        <a class="panel__link" href="/admin/audit">
          Ver auditoría completa
          <ArrowRight size={14} aria-hidden="true" />
        </a>
      </div>

      {#if auditEvents.length === 0}
        <EmptyState
          level={3}
          title="Sin eventos recientes."
          description="No hay movimientos registrados en la bitácora durante este periodo."
        >
          {#snippet icon()}
            <FileClock size={22} />
          {/snippet}
        </EmptyState>
      {:else}
        <ul class="events" role="list">
          {#each auditEvents as ev (ev.id)}
            <li class="event">
              <span class="event__type">{ev.actionType}</span>
              <span class="event__resource">{ev.resourceType}</span>
              <span class="event__time">{formatEventDate(ev.occurredAt)}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </article>
  {/if}
</section>

<style lang="scss">
  @use '$lib/styles/tokens' as *;

  .block {
    margin-bottom: $space-9;
  }

  .block--second {
    padding-top: $space-7;
    border-top: 1px solid $border;
  }

  .block--third {
    padding-top: $space-7;
    border-top: 1px solid $border;
  }

  .block__head {
    display: flex;
    flex-direction: column;
    gap: $space-4;
    margin-bottom: $space-5;

    @media (min-width: #{$bp-md}) {
      flex-direction: row;
      align-items: flex-end;
      justify-content: space-between;
      gap: $space-6;
    }
  }

  .block__heading {
    min-width: 0;
  }

  // Barra de herramientas: filtro de periodo compartido por los dos reportes.
  .toolbar {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: $space-3;
    margin-bottom: $space-7;

    @media (min-width: #{$bp-md}) {
      flex-direction: row;
      align-items: center;
      gap: $space-4;
    }
  }

  .toolbar__label {
    font-size: $fs-xs;
    letter-spacing: $ls-wide;
    text-transform: uppercase;
    color: $muted;
    font-weight: $fw-medium;
  }

  .block__title {
    font-size: $fs-2xl;
    letter-spacing: $ls-tight;
  }

  .block__desc {
    margin-top: $space-2;
    font-size: $fs-sm;
    color: $muted;
    line-height: $lh-relaxed;
    max-width: 60ch;
  }

  // Segmented control del periodo.
  .period {
    display: inline-flex;
    gap: 2px;
    padding: 3px;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-pill;
    align-self: flex-start;
    flex-shrink: 0;
  }

  .period__btn {
    border: 0;
    background: transparent;
    color: $muted;
    font-size: $fs-sm;
    font-weight: $fw-medium;
    padding: 0 $space-5;
    // 36px en escritorio; por debajo de $bp-lg la regla global de _base.scss
    // sube el área pulsable a 44px (el `min-height` de la clase tiene más
    // especificidad, así que se sube aquí de forma explícita).
    min-height: 36px;
    border-radius: $radius-pill;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);

    &:hover {
      color: $text;
    }

    &.is-active {
      background: $plum;
      color: $white;
    }
  }

  @media (max-width: #{$bp-lg - 1px}) {
    .period__btn {
      min-height: $touch-target;
    }
  }

  .loading {
    display: flex;
    flex-direction: column;
    gap: $space-3;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
  }

  // Cifra principal del reporte.
  .hero {
    display: grid;
    gap: $space-5;
    grid-template-columns: 1fr;
    padding: $space-6;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    margin-bottom: $space-5;

    @media (min-width: #{$bp-md}) {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      align-items: center;
      gap: $space-7;
    }
  }

  .hero__main {
    min-width: 0;
  }

  .hero__label {
    font-size: $fs-xs;
    letter-spacing: $ls-wide;
    text-transform: uppercase;
    color: $muted;
    font-weight: $fw-medium;
  }

  .hero__value {
    font-family: $font-display;
    font-size: $fs-display;
    font-weight: $fw-semibold;
    letter-spacing: $ls-display;
    line-height: 1.05;
    color: $plum;
    font-variant-numeric: tabular-nums;
    margin-top: $space-2;
  }

  .hero__unit {
    font-size: $fs-2xl;
    color: $muted;
  }

  .hero__range {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    margin-top: $space-3;
    font-size: $fs-sm;
    color: $muted;

    :global(svg) {
      color: $muted;
      flex-shrink: 0;
    }
  }

  .hero__facts {
    display: grid;
    gap: $space-4;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin: 0;
    padding-top: $space-5;
    border-top: 1px solid $border;

    @media (min-width: #{$bp-md}) {
      padding-top: 0;
      padding-left: $space-6;
      border-top: 0;
      border-left: 1px solid $border;
    }
  }

  .hero__fact {
    min-width: 0;

    dt {
      font-size: $fs-xs;
      text-transform: uppercase;
      letter-spacing: $ls-wide;
      color: $muted;
      font-weight: $fw-medium;
    }

    dd {
      margin: $space-2 0 0;
      font-family: $font-display;
      font-size: $fs-2xl;
      font-weight: $fw-semibold;
      color: $text;
      font-variant-numeric: tabular-nums;
    }
  }

  .notice {
    display: flex;
    align-items: flex-start;
    gap: $space-3;
    padding: $space-4 $space-5;
    background: $surface;
    border: 1px solid $border;
    border-left: 3px solid $plum;
    border-radius: $radius-md;
    margin-bottom: $space-5;

    :global(svg) {
      color: $plum;
      flex-shrink: 0;
      margin-top: 2px;
    }

    p {
      font-size: $fs-sm;
      color: $text;
      line-height: $lh-relaxed;
    }
  }

  .panel {
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    padding: $space-5;
    margin-bottom: $space-5;

    @media (min-width: #{$bp-md}) {
      padding: $space-6;
    }
  }

  .panel--error {
    border-left: 3px solid $danger;
  }

  .panel__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: $space-4;
    flex-wrap: wrap;
    margin-bottom: $space-4;
  }

  .panel__heading {
    font-size: $fs-lg;
    letter-spacing: $ls-tight;
    margin-bottom: $space-4;
  }

  .panel__head .panel__heading {
    margin-bottom: 0;
  }

  .panel__title {
    font-weight: $fw-semibold;
    color: $text;
  }

  .panel__desc {
    font-size: $fs-sm;
    color: $muted;
    line-height: $lh-relaxed;
    margin-bottom: $space-4;
  }

  .panel__link {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    color: $plum;
    font-size: $fs-sm;
    font-weight: $fw-medium;

    &:hover {
      text-decoration: underline;
    }
  }

  // Barras horizontales: el ancho codifica el porcentaje.
  .bars {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .bar-row {
    display: grid;
    grid-template-columns: 5.5rem minmax(0, 1fr) 4.5rem;
    align-items: center;
    gap: $space-3;
  }

  .bar-row__label {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
  }

  .bar-row__track {
    display: block;
    height: 10px;
    border-radius: $radius-pill;
    background: $ivory;
    border: 1px solid $border;
    overflow: hidden;
  }

  .bar-row__fill {
    display: block;
    height: 100%;
    border-radius: $radius-pill;
    background: $plum;
    transition: width var(--dur-slow) var(--ease-out);
  }

  .bar-row__fill.is-empty {
    background: transparent;
  }

  .bar-row__value {
    font-size: $fs-sm;
    color: $muted;
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  // Lista de profesionales.
  .pros {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-4;
  }

  .pro-row {
    padding: $space-4;
    background: $ivory;
    border: 1px solid $border;
    border-radius: $radius-md;
    min-width: 0;
  }

  .pro-row__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: $space-3;
    margin-bottom: $space-3;
  }

  .pro-row__name {
    font-weight: $fw-semibold;
    color: $text;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .pro-row__percent {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $plum;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .pro-row__track {
    display: block;
    height: 8px;
    border-radius: $radius-pill;
    background: $surface;
    border: 1px solid $border;
    overflow: hidden;
  }

  .pro-row__fill {
    display: block;
    height: 100%;
    border-radius: $radius-pill;
    background: $plum;
    transition: width var(--dur-slow) var(--ease-out);
  }

  .pro-row__fill.is-empty {
    background: transparent;
  }

  .pro-row__meta {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: $space-3;
    margin: $space-3 0 0;
  }

  .pro-row__pair {
    min-width: 0;

    dt {
      font-size: $fs-xs;
      text-transform: uppercase;
      letter-spacing: $ls-wide;
      color: $muted;
      font-weight: $fw-medium;
    }

    dd {
      margin: 2px 0 0;
      font-size: $fs-sm;
      color: $text;
      font-variant-numeric: tabular-nums;
    }
  }

  // Resumen de uso de la plataforma.
  .usage {
    display: grid;
    gap: $space-4;
    grid-template-columns: 1fr;
    margin-bottom: $space-5;

    @media (min-width: #{$bp-md}) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    @media (min-width: #{$bp-lg}) {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  .usage__stat {
    display: flex;
    align-items: flex-start;
    gap: $space-4;
    padding: $space-5;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    min-width: 0;
  }

  .usage__icon {
    width: 40px;
    height: 40px;
    border-radius: $radius-sm;
    background: $plum-soft;
    color: $plum;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .usage__main {
    min-width: 0;
  }

  .usage__label {
    font-size: $fs-xs;
    letter-spacing: $ls-wide;
    text-transform: uppercase;
    color: $muted;
    font-weight: $fw-medium;
  }

  .usage__value {
    font-family: $font-display;
    font-size: $fs-3xl;
    font-weight: $fw-semibold;
    color: $plum;
    font-variant-numeric: tabular-nums;
    margin-top: $space-2;
  }

  .usage__value--text {
    font-size: $fs-lg;
    line-height: $lh-snug;
    color: $text;
  }

  .usage__hint {
    font-size: $fs-sm;
    color: $muted;
    margin-top: $space-2;
    line-height: $lh-relaxed;
  }

  // Actividad reciente.
  .events {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  .event {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: $space-2 $space-4;
    padding: $space-3 0;
    border-top: 1px solid $border;

    &:first-child {
      border-top: 0;
    }
  }

  .event__type {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
    overflow-wrap: anywhere;
  }

  .event__resource {
    grid-column: 1;
    font-size: $fs-xs;
    color: $muted;
    overflow-wrap: anywhere;
  }

  .event__time {
    grid-column: 2;
    grid-row: 1 / span 2;
    font-size: $fs-xs;
    color: $muted;
    font-variant-numeric: tabular-nums;
    text-align: right;
    white-space: nowrap;
  }

  // Enlaces "ver todo": objetivo táctil de 44px en móvil.
  @media (max-width: #{$bp-lg - 1px}) {
    .panel__link {
      min-height: $touch-target;
    }
  }

  // En móvil la barra del periodo necesita el ancho completo para que los
  // dos botones no se recorten.
  @media (max-width: #{$bp-sm - 1px}) {
    .period {
      align-self: stretch;
      justify-content: space-between;
    }

    .period__btn {
      flex: 1;
      padding: 0 $space-3;
    }
  }

  // El filtro no debe dejar la etiqueta pegada al borde en móvil.
  @media (max-width: #{$bp-md - 1px}) {
    .toolbar {
      margin-bottom: $space-6;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .bar-row__fill,
    .pro-row__fill {
      transition: none;
    }
  }
</style>
