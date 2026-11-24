<script lang="ts">
  /**
   * Panel del reporte general de uso de la plataforma (HU-16).
   *
   * POR QUÉ ES UN COMPONENTE Y NO MARCA EN LA PÁGINA
   * ------------------------------------------------
   * La página `/admin/reports` ya tenía dos secciones (ocupación HU-15 y
   * auditoría) y, al añadir los agregados de HU-16, el archivo pasó de ~600 a
   * ~1.100 líneas mezclando dos reportes, tres estados (carga / error / vacío)
   * y un panel de recursos con su propio estado vacío. Extraer solo este
   * bloque deja la página como dueña del flujo (qué datos pide, cuándo y cómo
   * los presenta) y delega en el componente el "cómo se ve" cada métrica.
   *
   * La auditoría se queda dentro de la página porque comparte estado de carga
   * y de error con la sección general: partirla obligaría a duplicar el
   * patrón de `loadAudit()` en dos sitios.
   *
   * El componente NO hace fetch: recibe el reporte ya cargado y un callback
   * para reintentar. Así el flujo de datos sigue teniendo un único dueño (la
   * página) y el componente es puro de presentación, igual que `EmptyState`
   * o `Money`.
   */
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Money from '$lib/components/Money.svelte';
  import Button from '$lib/components/Button.svelte';
  import type { GeneralReport } from '$lib/types/report';
  import {
    Boxes,
    CalendarX,
    CircleDollarSign,
    Package,
    TrendingUp
  } from 'lucide-svelte';

  interface Props {
    report: GeneralReport | null;
    loading: boolean;
    /** 403: el administrador no ha completado el segundo factor. */
    mfaRequired: boolean;
    /** Mensaje de error ya traducido a texto legible (o null si no hay). */
    errorMessage: string | null;
    onRetry?: () => void;
  }

  let { report, loading, mfaRequired, errorMessage, onRetry }: Props = $props();

  /**
   * Convierte cualquier valor recibido en un entero no negativo.
   * El backend manda `long`, pero un `null` deserializado o un `NaN` no deben
   * dejar "NaN" ni "undefined" en pantalla.
   */
  function safeCount(value: number | null | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.round(value));
  }

  /**
   * Redondea el promedio de cancelaciones por día a dos decimales.
   * El backend lo calcula como `canceladas / días`, así que devuelve floats
   * largos (0.06666666666666667) que no deben mostrarse en crudo.
   */
  function safeAverage(value: number | null | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.round(value * 100) / 100);
  }

  /** El texto del promedio con el separador decimal de Colombia. */
  const averageLabel = $derived(
    safeAverage(report?.averageCancellationsPerDay).toLocaleString('es-CO', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

  const totalReservations = $derived(safeCount(report?.totalReservations));
  const cancelledReservations = $derived(safeCount(report?.cancelledReservations));
  const recognizedRevenue = $derived(
    typeof report?.recognizedRevenue === 'number' && Number.isFinite(report.recognizedRevenue)
      ? report.recognizedRevenue
      : 0
  );

  /**
   * Volumen de uso de recursos: suma de unidades reservadas y de reservas
   * que usaron algún recurso. Con cero filas el bloque dice "0", no "-".
   */
  const resourceRows = $derived(report?.resourceUsage ?? []);
  const resourceUnits = $derived(
    resourceRows.reduce((acc, row) => acc + safeCount(row.totalQuantity), 0)
  );
  const resourceBookings = $derived(
    resourceRows.reduce((acc, row) => acc + safeCount(row.bookingsUsingResource), 0)
  );

  /**
   * Tasa de cancelación sobre el total. Es un dato derivado que ayuda a leer
   * las dos cifras juntas; se muestra solo si hay reservas (si no, dividir
   * por cero daría NaN).
   */
  const cancellationRate = $derived(
    totalReservations > 0
      ? Math.round((cancelledReservations / totalReservations) * 1000) / 10
      : 0
  );

  /** Nombre legible de un recurso; el backend puede devolver un vacío. */
  function resourceLabel(name: string | null | undefined, id: string): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed) return trimmed;
    if (id) return `Recurso ${id.slice(0, 8)}`;
    return 'Recurso sin nombre';
  }
</script>

{#if loading}
  <div class="loading" aria-busy="true">
    <div class="loading__stats">
      {#each Array(4) as _, i (i)}
        <div class="stat stat--skeleton">
          <span class="stat__icon" aria-hidden="true"></span>
          <div class="stat__main">
            <span class="stat__label"></span>
            <span class="stat__value"></span>
          </div>
        </div>
      {/each}
    </div>
  </div>
{:else if mfaRequired}
  <div class="panel panel--mfa" data-od-id="reports-general-mfa">
    <span class="panel__icon" aria-hidden="true"><CalendarX size={20} /></span>
    <div class="panel__body">
      <p class="panel__title">Este reporte requiere el segundo factor de autenticación.</p>
      <p class="panel__desc">
        Para proteger los datos de ingresos y uso de la plataforma, BOOKLY pide confirmar tu
        identidad con el código de tu aplicación autenticadora antes de mostrar este reporte.
        Vuelve a iniciar sesión y completa la verificación para consultarlo.
      </p>
    </div>
  </div>
{:else if errorMessage}
  <div class="panel panel--error" data-od-id="reports-general-error">
    <p class="panel__title">No se pudo cargar el reporte general.</p>
    <p class="panel__desc">
      {errorMessage} El reporte de ocupación y la auditoría no se ven afectados.
    </p>
    {#if onRetry}
      <Button variant="secondary" onclick={onRetry}>
        <TrendingUp size={16} /> Reintentar
      </Button>
    {/if}
  </div>
{:else if report}
  {#if report.message}
    <div class="notice" data-od-id="reports-general-message">
      <TrendingUp size={16} aria-hidden="true" />
      <p>{report.message}</p>
    </div>
  {/if}

  <!-- Métricas agregadas: reservas, cancelaciones, recursos e ingresos. -->
  <div class="stats" data-od-id="reports-general-stats">
    <article class="stat">
      <span class="stat__icon" aria-hidden="true"><TrendingUp size={18} /></span>
      <div class="stat__main">
        <p class="stat__label">Reservas totales</p>
        <p class="stat__value" data-od-id="reports-total-reservations">{totalReservations}</p>
        <p class="stat__hint">Reservas creadas en el periodo consultado.</p>
      </div>
    </article>

    <article class="stat">
      <span class="stat__icon" aria-hidden="true"><CalendarX size={18} /></span>
      <div class="stat__main">
        <p class="stat__label">Cancelaciones promedio</p>
        <p class="stat__value" data-od-id="reports-average-cancellations">
          {averageLabel}<span class="stat__unit"> /día</span>
        </p>
        <p class="stat__hint">
          {cancelledReservations} canceladas
          {#if totalReservations > 0}
            · {cancellationRate.toLocaleString('es-CO', { maximumFractionDigits: 1 })} % del total
          {/if}
        </p>
      </div>
    </article>

    <article class="stat">
      <span class="stat__icon" aria-hidden="true"><Boxes size={18} /></span>
      <div class="stat__main">
        <p class="stat__label">Uso de recursos</p>
        <p class="stat__value" data-od-id="reports-resource-volume">{resourceUnits}</p>
        <p class="stat__hint">
          Unidades en inventario · {resourceBookings}
          {resourceBookings === 1 ? 'reserva' : 'reservas'} con recursos
        </p>
      </div>
    </article>

    <article class="stat">
      <span class="stat__icon" aria-hidden="true"><CircleDollarSign size={18} /></span>
      <div class="stat__main">
        <p class="stat__label">Ingresos reconocidos</p>
        <p class="stat__value stat__value--money" data-od-id="reports-recognized-revenue">
          <Money value={recognizedRevenue} />
        </p>
        <p class="stat__hint">Suma de los servicios reconocidos en el periodo.</p>
      </div>
    </article>
  </div>

  <!-- Detalle por recurso -->
  <article class="panel">
    <div class="panel__head">
      <h3 class="panel__heading">Uso por recurso</h3>
    </div>

    {#if resourceRows.length === 0}
      <EmptyState
        level={3}
        title="Aún no hay recursos físicos asociados a servicios."
        description="Cuando asignes un recurso (cámara, silla, cabina…) a un servicio, aquí verás cuántas unidades hay y cuántas reservas lo usaron."
      >
        {#snippet icon()}
          <Package size={22} />
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="resources" role="list">
        {#each resourceRows as row (row.resourceId)}
          <li class="resource">
            <div class="resource__head">
              <span class="resource__name">{resourceLabel(row.resourceName, row.resourceId)}</span>
              <span class="resource__units">
                {safeCount(row.totalQuantity)}
                {safeCount(row.totalQuantity) === 1 ? 'unidad' : 'unidades'}
              </span>
            </div>
            <dl class="resource__meta">
              <div class="resource__pair">
                <dt>Reservas que lo usaron</dt>
                <dd>{safeCount(row.bookingsUsingResource)}</dd>
              </div>
              <div class="resource__pair">
                <dt>Unidades disponibles</dt>
                <dd>{safeCount(row.totalQuantity)}</dd>
              </div>
            </dl>
          </li>
        {/each}
      </ul>
    {/if}
  </article>
{/if}

<style lang="scss">
  @use '$lib/styles/tokens' as *;

  .loading {
    margin-bottom: $space-5;
  }

  .loading__stats {
    display: grid;
    gap: $space-4;
    grid-template-columns: 1fr;

    @media (min-width: #{$bp-md}) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    @media (min-width: #{$bp-lg}) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  // Bloques de métrica. Mismo lenguaje visual que los `.usage__stat` del
  // resto de la página: icono en cuadro plum-soft + etiqueta + cifra + nota.
  .stats {
    display: grid;
    gap: $space-4;
    grid-template-columns: 1fr;
    margin-bottom: $space-5;

    @media (min-width: #{$bp-md}) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    @media (min-width: #{$bp-lg}) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  .stat {
    display: flex;
    align-items: flex-start;
    gap: $space-4;
    padding: $space-5;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    min-width: 0;
  }

  .stat--skeleton {
    .stat__icon,
    .stat__label,
    .stat__value {
      background: linear-gradient(
        90deg,
        $border 0%,
        color.adjust($border, $lightness: 4%) 50%,
        $border 100%
      );
      background-size: 200% 100%;
      animation: shimmer 1.4s linear infinite;
    }

    .stat__icon {
      width: 40px;
      height: 40px;
      border-radius: $radius-sm;
      flex-shrink: 0;
    }

    .stat__label {
      display: block;
      height: 10px;
      width: 70%;
      border-radius: $radius-xs;
      margin-bottom: $space-3;
    }

    .stat__value {
      display: block;
      height: 26px;
      width: 50%;
      border-radius: $radius-xs;
    }
  }

  .stat__icon {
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

  .stat__main {
    min-width: 0;
  }

  .stat__label {
    font-size: $fs-xs;
    letter-spacing: $ls-wide;
    text-transform: uppercase;
    color: $muted;
    font-weight: $fw-medium;
  }

  .stat__value {
    font-family: $font-display;
    font-size: $fs-3xl;
    font-weight: $fw-semibold;
    color: $plum;
    font-variant-numeric: tabular-nums;
    margin-top: $space-2;
    line-height: 1.1;
  }

  .stat__value--money {
    font-size: $fs-2xl;
  }

  .stat__unit {
    font-size: $fs-sm;
    color: $muted;
    font-family: $font-body;
    font-weight: $fw-medium;
  }

  .stat__hint {
    font-size: $fs-sm;
    color: $muted;
    margin-top: $space-2;
    line-height: $lh-relaxed;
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

  .panel--mfa {
    display: flex;
    align-items: flex-start;
    gap: $space-4;
    border-left: 3px solid $plum;
  }

  .panel__icon {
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

  .panel__body {
    min-width: 0;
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
    margin-top: $space-2;
    max-width: 62ch;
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

  // Detalle por recurso.
  .resources {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .resource {
    padding: $space-4;
    background: $ivory;
    border: 1px solid $border;
    border-radius: $radius-md;
    min-width: 0;
  }

  .resource__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: $space-3;
    margin-bottom: $space-3;
  }

  .resource__name {
    font-weight: $fw-semibold;
    color: $text;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .resource__units {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $plum;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .resource__meta {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: $space-3;
    margin: 0;
  }

  .resource__pair {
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

  @keyframes shimmer {
    from {
      background-position: 200% 0;
    }
    to {
      background-position: -200% 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .stat--skeleton .stat__icon,
    .stat--skeleton .stat__label,
    .stat--skeleton .stat__value {
      animation: none;
    }
  }
</style>
