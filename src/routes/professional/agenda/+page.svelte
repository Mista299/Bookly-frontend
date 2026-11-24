<script lang="ts">
  import PageHead from '$lib/components/PageHead.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Button from '$lib/components/Button.svelte';
  import { bookingService } from '$lib/services/booking';
  import { enrichBookings } from '$lib/services/bookingNames';
  import { toasts } from '$lib/stores/toasts';
  import { auth } from '$lib/stores/auth';
  import { formatApiError } from '$lib/services/errors';
  import type { Booking } from '$lib/types/booking';
  import { CalendarDays, CalendarX2, Clock, RotateCcw, UserRound } from 'lucide-svelte';
  import { fmtTime, parseLocal, toISODate } from '$lib/utils/date';

  let bookings = $state<Booking[]>([]);
  let loading = $state(true);

  /** Rango de fechas (yyyy-MM-dd). Vacío = vista de "hoy". */
  let fromDate = $state('');
  let toDate = $state('');

  /** Fecha local de hoy en formato yyyy-MM-dd. */
  const today = $derived(toISODate(new Date()));

  /** ¿Hay un rango activo? (solo una de las dos fechas basta para filtrar). */
  const hasRange = $derived(fromDate !== '' || toDate !== '');

  async function load() {
    const authState = $auth;
    if (!authState.user) {
      loading = false;
      return;
    }
    loading = true;
    try {
      // El endpoint ya viene acotado al profesional autenticado: nunca
      // mostramos reservas de otro profesional.
      const raw = await bookingService.listForProfessional(authState.user.id);
      // El payload puede venir sin nombres: los cruzamos con el catálogo
      // para que la UI nunca muestre "undefined".
      bookings = await enrichBookings(raw);
    } catch (err) {
      toasts.push(formatApiError(err, 'No se pudieron cargar los turnos.'), 'danger');
    } finally {
      loading = false;
    }
  }

  // Recargar reservas cada vez que cambia el usuario autenticado.
  // El bootstrap de la sesión puede terminar después del primer render.
  let lastUserId: string | null = null;
  $effect(() => {
    const uid = $auth.user?.id ?? null;
    if (uid && uid !== lastUserId) {
      lastUserId = uid;
      void load();
    } else if (!uid) {
      lastUserId = null;
    }
  });

  /**
   * Parte de fecha (yyyy-MM-dd) de un `startTime` ISO LocalDateTime.
   *
   * `startTime` viene sin offset (LocalDateTime), así que se parsea como
   * hora LOCAL con `parseLocal` y se serializa con `toISODate`. Usar
   * `new Date(iso)` interpretaría el string como UTC y desplazaría la fecha
   * un día (o más) según el offset de la zona horaria del navegador.
   */
  function bookingDateKey(iso: string): string {
    return toISODate(parseLocal(iso));
  }

  function byStart(a: Booking, b: Booking): number {
    return parseLocal(a.startTime).getTime() - parseLocal(b.startTime).getTime();
  }

  /** Citas de hoy (excluye las canceladas). */
  const todayBookings = $derived(
    bookings.filter((b) => b.status !== 'CANCELADA' && bookingDateKey(b.startTime) === today).sort(byStart)
  );

  /**
   * Citas dentro del rango seleccionado. El rango es inclusivo en ambos
   * extremos y la comparación se hace con la parte de fecha en hora local.
   */
  const rangeBookings = $derived.by(() => {
    if (!hasRange) return [];
    const from = fromDate || '0000-01-01';
    const to = toDate || '9999-12-31';
    // Si el usuario invierte los rangos, los normalizamos.
    const lo = from <= to ? from : to;
    const hi = from <= to ? to : from;
    return bookings
      .filter((b) => {
        const key = bookingDateKey(b.startTime);
        return key >= lo && key <= hi;
      })
      .sort(byStart);
  });

  /** Lista mostrada: el rango si está activo, si no las citas de hoy. */
  const visibleBookings = $derived(hasRange ? rangeBookings : todayBookings);

  /**
   * Etiqueta legible del rango activo, para el encabezado y el empty state.
   * El formateador `es-ES` ya devuelve "23 de noviembre de 2026" con las
   * preposiciones en minúscula; solo se capitaliza la primera letra.
   */
  const rangeLabel = $derived.by(() => {
    if (!hasRange) return '';
    const from = fromDate || toDate;
    const to = toDate || fromDate;
    const fmt = (iso: string) =>
      parseLocal(`${iso}T00:00:00`).toLocaleDateString('es-ES', {
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });
    const text = from === to ? fmt(from) : `${fmt(from)} y ${fmt(to)}`;
    return text.charAt(0).toUpperCase() + text.slice(1);
  });

  /** "domingo, 22 de noviembre" — el día de la semana en minúscula. */
  const todayLabel = $derived(
    parseLocal(`${today}T00:00:00`).toLocaleDateString('es-ES', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    })
  );

  /** "lun 24 nov" — etiqueta corta de día para las filas del rango. */
  function dayLabel(iso: string): string {
    return parseLocal(iso)
      .toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })
      .replace('.', '');
  }

  function clearRange() {
    fromDate = '';
    toDate = '';
  }

  function goToToday() {
    clearRange();
  }

  /** Si el usuario elige una fecha "hasta" anterior al "desde", se corrige. */
  function onFromChange(value: string) {
    fromDate = value;
    if (value && toDate && toDate < value) toDate = value;
  }

  function onToChange(value: string) {
    toDate = value;
    if (value && fromDate && fromDate > value) fromDate = value;
  }
</script>

<svelte:head>
  <title>Mi agenda · BOOKLY Profesional</title>
</svelte:head>

<div class="page">
  <PageHead
    eyebrow="Disponibilidad"
    title="Mi agenda."
    description="Lo que tienes reservado para cada día."
  />

  <section class="filter" aria-labelledby="agenda-filter-title">
    <h2 class="filter__title" id="agenda-filter-title">
      {hasRange ? 'Consultar un rango de fechas' : 'Agenda de hoy'}
    </h2>

    <div class="filter__row">
      <div class="field">
        <label class="field__label" for="agenda-from">Desde</label>
        <input
          class="field__input"
          id="agenda-from"
          type="date"
          value={fromDate}
          oninput={(e) => onFromChange(e.currentTarget.value)}
        />
      </div>

      <div class="field">
        <label class="field__label" for="agenda-to">Hasta</label>
        <input
          class="field__input"
          id="agenda-to"
          type="date"
          value={toDate}
          oninput={(e) => onToChange(e.currentTarget.value)}
        />
      </div>

      <div class="filter__actions">
        <!--
          Tamaño "md" (no "sm"): el botón debe medir al menos 44px de alto
          para cumplir el objetivo táctil mínimo en móvil (WCAG 2.5.5).
        -->
        <Button variant="secondary" onclick={goToToday}>
          <CalendarDays size={16} /> Hoy
        </Button>
        <Button variant="ghost" onclick={clearRange} disabled={!hasRange}>
          <RotateCcw size={16} /> Limpiar rango
        </Button>
      </div>
    </div>

    <p class="filter__summary">
      {#if hasRange}
        Mostrando las citas entre {rangeLabel}.
      {:else}
        Mostrando las citas de hoy, {todayLabel}.
      {/if}
    </p>
  </section>

  {#if loading}
    <div class="list">
      {#each Array(3) as _, i (i)}
        <Skeleton lines={2} avatar />
      {/each}
    </div>
  {:else if visibleBookings.length === 0}
    {#if hasRange}
      <EmptyState
        title="No tienes citas en ese rango."
        description={`No tienes citas entre ${rangeLabel}. Prueba con otras fechas o vuelve a la agenda de hoy.`}
      >
        {#snippet icon()}
          <CalendarX2 size={24} />
        {/snippet}
        {#snippet action()}
          <Button variant="secondary" onclick={goToToday}>
            <CalendarDays size={16} /> Ver la agenda de hoy
          </Button>
        {/snippet}
      </EmptyState>
    {:else}
      <EmptyState
        title="Tu agenda está libre para la jornada de hoy."
        description="No tienes citas programadas para hoy. Cuando recibas una reserva aparecerá aquí."
      >
        {#snippet icon()}
          <CalendarX2 size={24} />
        {/snippet}
      </EmptyState>
    {/if}
  {:else}
    <section class="list" data-od-id="professional-agenda-list">
      <h2 class="list__title">
        {#if hasRange}
          Citas entre {rangeLabel}
        {:else}
          Citas de hoy
        {/if}
      </h2>

      <ul class="rows">
        {#each visibleBookings as b (b.id)}
          <li class="row">
            <span class="row__time">
              <Clock size={14} aria-hidden="true" />
              <span class="row__time-text">{fmtTime(b.startTime)}</span>
              {#if hasRange}
                <!-- En un rango de varios días la hora sola no basta: -->
                <!-- se muestra también el día para ubicarla en el calendario. -->
                <span class="row__day">{dayLabel(b.startTime)}</span>
              {/if}
            </span>

            <div class="row__main">
              <p class="row__customer">
                <UserRound size={14} aria-hidden="true" />
                <span class="row__customer-text">{b.customerName ?? 'Cliente'}</span>
              </p>
              <p class="row__service">{b.serviceName ?? 'Servicio'}</p>
            </div>

            <div class="row__aside">
              <span class="row__status row__status--{b.status.toLowerCase()}">
                {b.status === 'CONFIRMADA'
                  ? 'Confirmada'
                  : b.status === 'COMPLETED'
                    ? 'Completada'
                    : b.status === 'CANCELADA'
                      ? 'Cancelada'
                      : b.status === 'RESCHEDULED'
                        ? 'Reprogramada'
                        : b.status}
              </span>
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style lang="scss">
  @use '$lib/styles/tokens' as *;

  .page {
    padding: $space-7 $space-5 $space-9;
    max-width: 880px;
    margin: 0 auto;

    @media (min-width: #{$bp-md}) {
      padding: $space-9 $space-7;
    }
  }

  /* =============================================================
     FILTRO DE RANGO
     ============================================================= */
  .filter {
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    padding: $space-5;
    margin-bottom: $space-6;
  }

  .filter__title {
    font-size: $fs-md;
    font-weight: $fw-semibold;
    color: $text;
    margin: 0 0 $space-4;
    font-family: $font-body;
    line-height: $lh-normal;
  }

  .filter__row {
    display: flex;
    flex-wrap: wrap;
    gap: $space-4;
    align-items: flex-end;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: $space-2;
    flex: 1 1 160px;
    min-width: 0;
  }

  .field__label {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
  }

  .field__input {
    appearance: none;
    width: 100%;
    min-height: $touch-target;
    padding: 0 $space-3;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    font-family: $font-body;
    font-size: $fs-base;
    color: $text;
    transition:
      border-color var(--dur-fast) var(--ease-out),
      box-shadow var(--dur-fast) var(--ease-out);

    &:focus-visible {
      outline: none;
      border-color: $plum;
      box-shadow: 0 0 0 3px rgba(56, 44, 70, 0.12);
    }
  }

  .filter__actions {
    display: flex;
    gap: $space-2;
    flex-wrap: wrap;
    align-items: center;
  }

  .filter__summary {
    margin-top: $space-4;
    font-size: $fs-sm;
    color: $muted;
  }

  /* =============================================================
     LISTADO
     ============================================================= */
  .list {
    display: flex;
    flex-direction: column;
  }

  .list__title {
    font-size: $fs-xs;
    font-weight: $fw-medium;
    text-transform: uppercase;
    letter-spacing: $ls-wide;
    color: $muted;
    margin: 0 0 $space-3;
    font-family: $font-body;
    line-height: $lh-normal;
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    overflow: hidden;
  }

  .row {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: $space-4;
    align-items: center;
    padding: $space-4 $space-5;
    border-top: 1px solid $border;

    &:first-child {
      border-top: 0;
    }
  }

  .row__time {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    font-family: $font-display;
    font-size: $fs-md;
    font-weight: $fw-semibold;
    color: $plum;
    font-variant-numeric: tabular-nums;
    min-width: 64px;
  }

  // El día acompaña a la hora en la vista por rango: sin él, una lista de
  // varios días sería ambigua.
  .row__day {
    font-family: $font-body;
    font-size: $fs-xs;
    font-weight: $fw-medium;
    color: $muted;
    text-transform: lowercase;
    white-space: nowrap;
  }

  .row__main {
    min-width: 0;
  }

  .row__customer {
    display: flex;
    align-items: center;
    gap: $space-2;
    font-weight: $fw-medium;
    color: $text;
  }

  .row__customer-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .row__service {
    font-size: $fs-sm;
    color: $muted;
    margin-top: 2px;
    overflow-wrap: anywhere;
  }

  .row__aside {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: $space-2;
  }

  .row__status {
    font-size: $fs-xs;
    font-weight: $fw-medium;
    padding: 4px 10px;
    border-radius: $radius-pill;
    border: 1px solid $border;
    background: $ivory;
    color: $muted;
    white-space: nowrap;
  }

  .row__status--confirmada {
    color: color.adjust($success, $lightness: -8%);
    background: rgba($success, 0.1);
    border-color: rgba($success, 0.2);
  }

  .row__status--rescheduled {
    color: $plum;
    background: $plum-soft;
    border-color: $plum-soft;
  }

  .row__status--cancelled {
    color: color.adjust($danger, $lightness: -8%);
    background: rgba($danger, 0.08);
    border-color: rgba($danger, 0.2);
  }

  // Fila más compacta en móvil: la hora, el cliente y el servicio siguen
  // visibles sin scroll horizontal a 360px.
  @media (max-width: #{$bp-lg - 1px}) {
    .row {
      grid-template-columns: 1fr auto;
      gap: $space-2 $space-3;
      padding: $space-4;
    }

    .row__time {
      min-width: 0;
    }

    .row__main {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    .row__aside {
      grid-column: 2;
      grid-row: 1;
    }
  }
</style>
