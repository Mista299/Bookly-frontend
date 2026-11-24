<script lang="ts">
  import PageHead from '$lib/components/PageHead.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Button from '$lib/components/Button.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import Textarea from '$lib/components/Textarea.svelte';
  import { bookingService } from '$lib/services/booking';
  import { toasts } from '$lib/stores/toasts';
  import { auth } from '$lib/stores/auth';
  import { formatApiError, isApiError } from '$lib/services/errors';
  import type { Booking, BookingStatus } from '$lib/types/booking';
  import type { HistoryOrder } from '$lib/types/history';
  import {
    Plus,
    Calendar as CalIcon,
    History,
    ChevronLeft,
    ChevronRight,
    FilterX,
    SlidersHorizontal
  } from 'lucide-svelte';
  import { goto } from '$app/navigation';
  import {
    fmtTime,
    isFuture,
    localDateTimeMinusNow,
    parseLocal
  } from '$lib/utils/date';

  const BOOKING_MIN_ADVANCE_MINUTES = 120;
  const PAGE_SIZE = 10;

  type StatusFilter = BookingStatus | 'TODAS';

  interface StatusOption {
    value: StatusFilter;
    label: string;
  }

  const STATUS_OPTIONS: StatusOption[] = [
    { value: 'TODAS', label: 'Todas' },
    { value: 'CONFIRMADA', label: 'Confirmada' },
    { value: 'COMPLETED', label: 'Completada' },
    { value: 'CANCELADA', label: 'Cancelada' },
    { value: 'RESCHEDULED', label: 'Reprogramada' }
  ];

  let bookings = $state<Booking[]>([]);
  let loading = $state(true);
  let cancellingId = $state<string | null>(null);
  let cancelOpen = $state(false);
  let cancelReason = $state('');
  let cancelling = $state(false);
  let showHistory = $state(false);

  // Filtros del historial (HU-13).
  let fromDate = $state('');
  let toDate = $state('');
  let statusFilter = $state<StatusFilter>('TODAS');
  let order = $state<HistoryOrder>('desc');
  let page = $state(0);

  // Paginación devuelta por el backend.
  let totalElements = $state(0);
  let totalPages = $state(0);
  let backendMessage = $state<string | null>(null);

  function statusLabel(s: Booking['status']): string {
    if (s === 'CONFIRMADA') return 'Confirmada';
    if (s === 'COMPLETED') return 'Completada';
    if (s === 'CANCELADA') return 'Cancelada';
    if (s === 'RESCHEDULED') return 'Reprogramada';
    return s;
  }

  function statusTone(s: Booking['status']): 'success' | 'info' | 'muted' | 'danger' {
    if (s === 'CONFIRMADA') return 'success';
    if (s === 'COMPLETED') return 'muted';
    if (s === 'CANCELADA') return 'danger';
    if (s === 'RESCHEDULED') return 'info';
    return 'muted';
  }

  function canCancel(b: Booking): boolean {
    if (b.status === 'CANCELADA') return false;
    const minutes = localDateTimeMinusNow(b.startTime);
    return minutes >= BOOKING_MIN_ADVANCE_MINUTES;
  }

  /** El backend espera LocalDateTime sin offset: "yyyy-MM-ddTHH:mm:ss". */
  function toLocalDateTime(date: string, time: '00:00:00' | '23:59:59'): string {
    return `${date}T${time}`;
  }

  const hasFilters = $derived(
    fromDate !== '' || toDate !== '' || statusFilter !== 'TODAS'
  );

  const canPrev = $derived(page > 0);
  const canNext = $derived(page + 1 < totalPages);

  const resultsSummary = $derived(
    totalElements === 1 ? '1 reserva' : `${totalElements} reservas`
  );

  /**
   * Firma de la petición actual. Sirve de clave para el efecto de carga: si
   * cambia (filtros, orden o página) se vuelve a pedir; si no, no se repite.
   */
  const requestKey = $derived(
    [
      fromDate,
      toDate,
      statusFilter,
      order,
      String(page),
      $auth.user?.id ?? ''
    ].join('|')
  );

  let lastRequestKey: string | null = null;

  async function load() {
    const authState = $auth;
    if (!authState.user) {
      bookings = [];
      loading = false;
      return;
    }
    loading = true;
    try {
      const res = await bookingService.history({
        from: fromDate ? toLocalDateTime(fromDate, '00:00:00') : undefined,
        to: toDate ? toLocalDateTime(toDate, '23:59:59') : undefined,
        status: statusFilter === 'TODAS' ? undefined : statusFilter,
        page,
        size: PAGE_SIZE,
        order
      });
      // El endpoint ya incluye serviceName/professionalName: no hace falta
      // cruzar con el catálogo (enrichBookings).
      bookings = res.content ?? [];
      totalElements = res.totalElements ?? 0;
      totalPages = res.totalPages ?? 0;
      backendMessage = res.message ?? null;
    } catch (err) {
      bookings = [];
      totalElements = 0;
      totalPages = 0;
      backendMessage = null;
      if (isApiError(err) && err.status === 401) {
        // Sesión expirada: sin toast, la redirección la gestiona el layout.
      } else {
        toasts.push(formatApiError(err, 'No se pudieron cargar tus reservas.'), 'danger');
      }
    } finally {
      loading = false;
    }
  }

  /**
   * Carga inicial + recarga cuando cambia la firma de la petición.
   * El efecto SOLO lee el filtro y escribe en el resultado, nunca al revés,
   * así que no hay bucle infinito.
   */
  $effect(() => {
    const key = requestKey;
    if (key === lastRequestKey) return;
    lastRequestKey = key;
    void load();
  });

  const upcoming = $derived(
    bookings
      .filter((b) => b.status !== 'CANCELADA' && isFuture(b.startTime))
      .sort((a, b) => parseLocal(a.startTime).getTime() - parseLocal(b.startTime).getTime())
  );

  const past = $derived(
    bookings
      .filter((b) => b.status === 'CANCELADA' || !isFuture(b.startTime))
      .sort((a, b) => parseLocal(b.startTime).getTime() - parseLocal(a.startTime).getTime())
  );

  function resetToFirstPage() {
    if (page !== 0) page = 0;
  }

  function onFromChange(value: string) {
    fromDate = value;
    resetToFirstPage();
  }

  function onToChange(value: string) {
    toDate = value;
    resetToFirstPage();
  }

  function onStatusChange(value: string) {
    statusFilter = value as StatusFilter;
    resetToFirstPage();
  }

  function onOrderChange(value: string) {
    order = value as HistoryOrder;
    resetToFirstPage();
  }

  function clearFilters() {
    fromDate = '';
    toDate = '';
    statusFilter = 'TODAS';
    resetToFirstPage();
  }

  function goPrev() {
    if (!canPrev) return;
    page = Math.max(0, page - 1);
  }

  function goNext() {
    if (!canNext) return;
    page = page + 1;
  }

  function openCancel(b: Booking) {
    cancellingId = b.id;
    cancelReason = '';
    cancelOpen = true;
  }

  function closeCancel() {
    cancelOpen = false;
    cancellingId = null;
    cancelReason = '';
  }

  async function confirmCancel() {
    if (!cancellingId) return;
    const reason = cancelReason.trim();
    if (reason.length > 500) {
      toasts.push('El motivo no puede superar 500 caracteres.', 'warning');
      return;
    }
    cancelling = true;
    try {
      await bookingService.cancel(cancellingId, reason ? { reason } : {});
      toasts.push('Reserva cancelada.', 'success');
      closeCancel();
      await load();
    } catch (err) {
      toasts.push(formatApiError(err, 'No se pudo cancelar la reserva.'), 'danger');
    } finally {
      cancelling = false;
    }
  }

  function dayParts(iso: string): { day: string; month: string } {
    const d = parseLocal(iso);
    return {
      day: String(d.getDate()),
      month: d.toLocaleDateString('es-ES', { month: 'short' })
    };
  }
</script>

<svelte:head>
  <title>Mi agenda · BOOKLY</title>
</svelte:head>

<div class="page">
  <PageHead
    eyebrow="Tus reservas"
    title="Mi agenda."
    description="Lo que viene y lo que ya pasó."
  >
    {#snippet actions()}
      <Button onclick={() => goto('/customer/services')}>
        <Plus size={16} /> Nueva reserva
      </Button>
    {/snippet}
  </PageHead>

  <!-- Filtros del historial -->
  <section class="filters" aria-label="Filtros del historial de reservas">
    <div class="filters__head">
      <p class="filters__title">
        <SlidersHorizontal size={16} aria-hidden="true" />
        Filtros
      </p>
      {#if hasFilters}
        <button type="button" class="filters__clear" onclick={clearFilters}>
          <FilterX size={16} aria-hidden="true" />
          Limpiar filtros
        </button>
      {/if}
    </div>

    <div class="filters__grid">
      <div class="field">
        <label class="field__label" for="agenda-filter-from">Desde</label>
        <input
          id="agenda-filter-from"
          class="field__input"
          type="date"
          value={fromDate}
          oninput={(e) => onFromChange(e.currentTarget.value)}
        />
      </div>

      <div class="field">
        <label class="field__label" for="agenda-filter-to">Hasta</label>
        <input
          id="agenda-filter-to"
          class="field__input"
          type="date"
          value={toDate}
          oninput={(e) => onToChange(e.currentTarget.value)}
        />
      </div>

      <div class="field">
        <label class="field__label" for="agenda-filter-status">Estado</label>
        <select
          id="agenda-filter-status"
          class="field__input field__input--select"
          value={statusFilter}
          onchange={(e) => onStatusChange(e.currentTarget.value)}
        >
          {#each STATUS_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
      </div>

      <div class="field">
        <label class="field__label" for="agenda-filter-order">Orden</label>
        <select
          id="agenda-filter-order"
          class="field__input field__input--select"
          value={order}
          onchange={(e) => onOrderChange(e.currentTarget.value)}
        >
          <option value="desc">Más recientes</option>
          <option value="asc">Más antiguas</option>
        </select>
      </div>
    </div>

    {#if hasFilters}
      <p class="filters__note">
        <FilterX size={14} aria-hidden="true" />
        Filtros activos: los resultados muestran solo las reservas de esta página
        ({resultsSummary}).
      </p>
    {/if}
  </section>

  {#if loading}
    <div class="list">
      {#each Array(3) as _, i (i)}
        <Skeleton lines={2} avatar />
      {/each}
    </div>
  {:else if bookings.length === 0}
    <EmptyState
      title="Sin reservas que mostrar."
      description={backendMessage ?? 'Aún no cuentas con reservas registradas'}
    >
      {#snippet action()}
        {#if hasFilters}
          <Button variant="secondary" onclick={clearFilters}>
            <FilterX size={16} /> Limpiar filtros
          </Button>
        {/if}
        <Button onclick={() => goto('/customer/services')}>
          <CalIcon size={16} /> Explorar servicios
        </Button>
      {/snippet}
    </EmptyState>
  {:else}
    <div class="results">
      <p class="results__count">{resultsSummary}</p>

      {#if upcoming.length === 0}
        <EmptyState
          title="No tienes próximas reservas."
          description="Cuando reserves algo nuevo aparecerá aquí."
        >
          {#snippet action()}
            <Button onclick={() => goto('/customer/services')}>
              <Plus size={16} /> Hacer una reserva
            </Button>
          {/snippet}
        </EmptyState>
      {:else}
        <section class="list" data-od-id="customer-bookings">
          {#each upcoming as b (b.id)}
            {@const parts = dayParts(b.startTime)}
            <article class="booking">
              <div class="booking__date">
                <span class="booking__day">{parts.day}</span>
                <span class="booking__month">{parts.month}</span>
              </div>
              <div class="booking__main">
                <p class="booking__service">{b.serviceName ?? 'Servicio'}</p>
                <p class="booking__meta">
                  {fmtTime(b.startTime)} · {b.professionalName ?? 'Profesional'}
                </p>
              </div>
              <div class="booking__aside">
                <span class="booking__status booking__status--{statusTone(b.status)}">
                  {statusLabel(b.status)}
                </span>
                {#if canCancel(b)}
                  <button
                    type="button"
                    class="booking__cancel"
                    onclick={() => openCancel(b)}
                  >
                    Cancelar
                  </button>
                {/if}
              </div>
            </article>
          {/each}
        </section>
      {/if}

      {#if past.length > 0}
        <section class="history" data-od-id="customer-bookings-history">
          <button
            type="button"
            class="history__toggle"
            aria-expanded={showHistory}
            onclick={() => (showHistory = !showHistory)}
          >
            <History size={16} />
            Historial ({past.length})
          </button>
          {#if showHistory}
            <ul class="history__list">
              {#each past as b (b.id)}
                {@const parts = dayParts(b.startTime)}
                <li class="history__row">
                  <div class="history__date">
                    <span class="history__day">{parts.day}</span>
                    <span class="history__month">{parts.month}</span>
                  </div>
                  <div class="history__main">
                    <p class="history__service">{b.serviceName ?? 'Servicio'}</p>
                    <p class="history__meta">
                      {fmtTime(b.startTime)} · {b.professionalName ?? 'Profesional'}
                    </p>
                  </div>
                  <span class="history__status history__status--{statusTone(b.status)}">
                    {statusLabel(b.status)}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}

      {#if totalPages > 1}
        <nav class="pager" aria-label="Paginación del historial de reservas">
          <button
            type="button"
            class="pager__btn"
            disabled={!canPrev}
            onclick={goPrev}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            Anterior
          </button>
          <p class="pager__label">Página {page + 1} de {Math.max(totalPages, 1)}</p>
          <button
            type="button"
            class="pager__btn"
            disabled={!canNext}
            onclick={goNext}
          >
            Siguiente
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </nav>
      {/if}
    </div>
  {/if}
</div>

<Modal
  bind:open={cancelOpen}
  title="Cancelar reserva"
  description="Puedes agregar un motivo opcional para el profesional."
  size="sm"
  onClose={closeCancel}
>
  <div class="cancel">
    <p class="cancel__intro">Esta acción no se puede deshacer.</p>
    <Textarea
      label="Motivo (opcional)"
      placeholder="Cuéntale al profesional por qué cancelas…"
      bind:value={cancelReason}
      maxlength={500}
      rows={4}
    />
    <p class="cancel__counter">
      {cancelReason.length} / 500
    </p>
  </div>

  {#snippet footer()}
    <Button variant="ghost" onclick={closeCancel}>Mantener reserva</Button>
    <Button
      variant="danger"
      loading={cancelling}
      onclick={confirmCancel}
    >
      Sí, cancelar
    </Button>
  {/snippet}
</Modal>

<style lang="scss">
  @use '$lib/styles/tokens' as *;

  .page {
    padding: $space-7 $space-5 $space-9;
    max-width: 720px;
    margin: 0 auto;

    @media (min-width: #{$bp-md}) {
      padding: $space-9 $space-7;
    }
  }

  // ---------- Filtros ----------

  .filters {
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    padding: $space-4;
    margin-bottom: $space-6;
    display: flex;
    flex-direction: column;
    gap: $space-3;

    @media (min-width: #{$bp-md}) {
      padding: $space-5;
    }
  }

  .filters__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: $space-2;
  }

  .filters__title {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    font-size: $fs-sm;
    font-weight: $fw-semibold;
    color: $text;
  }

  .filters__clear {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    background: transparent;
    border: 0;
    color: $plum;
    font-size: $fs-sm;
    font-weight: $fw-medium;
    cursor: pointer;
    padding: 0;
    min-height: $touch-target;
    border-radius: $radius-sm;

    &:hover {
      color: color.adjust($plum, $lightness: 8%);
    }

    &:focus-visible {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }
  }

  .filters__grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: $space-3;

    // A partir de tablet los filtros caben en dos columnas.
    @media (min-width: #{$bp-md}) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    @media (min-width: #{$bp-lg}) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: $space-2;
    min-width: 0;
  }

  .field__label {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
  }

  .field__input {
    width: 100%;
    min-width: 0;
    min-height: $touch-target;
    padding: 0 $space-3;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    font-family: $font-body;
    font-size: $fs-base;
    color: $text;

    &:focus-visible {
      outline: none;
      border-color: $plum;
      box-shadow: 0 0 0 3px rgba(56, 44, 70, 0.12);
    }
  }

  .field__input--select {
    appearance: none;
    cursor: pointer;
    padding-right: $space-4;
    background-image: linear-gradient(45deg, transparent 50%, $muted 50%),
      linear-gradient(135deg, $muted 50%, transparent 50%);
    background-position:
      calc(100% - 16px) calc(50% + 1px),
      calc(100% - 11px) calc(50% + 1px);
    background-size:
      5px 5px,
      5px 5px;
    background-repeat: no-repeat;
  }

  .filters__note {
    display: flex;
    align-items: flex-start;
    gap: $space-2;
    font-size: $fs-xs;
    color: $muted;
    line-height: $lh-snug;
  }

  // ---------- Resultados ----------

  .results {
    display: flex;
    flex-direction: column;
    gap: $space-4;
  }

  .results__count {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $muted;
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .booking {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: $space-4;
    align-items: center;
    padding: $space-4 $space-5;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
  }

  .booking__date {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 56px;
    padding: $space-2;
    background: $plum-soft;
    border-radius: $radius-sm;
    color: $plum;
  }

  .booking__day {
    font-family: $font-display;
    font-size: $fs-xl;
    font-weight: $fw-semibold;
    line-height: 1;
  }

  .booking__month {
    font-size: $fs-xs;
    text-transform: uppercase;
    letter-spacing: $ls-wide;
    margin-top: 4px;
  }

  .booking__main {
    min-width: 0;
  }

  .booking__service {
    font-weight: $fw-semibold;
    color: $text;
  }

  .booking__meta {
    font-size: $fs-sm;
    color: $muted;
    margin-top: 2px;
  }

  .booking__aside {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: $space-2;
  }

  .booking__status {
    font-size: $fs-xs;
    font-weight: $fw-medium;
    padding: 4px 10px;
    border-radius: $radius-pill;
    border: 1px solid $border;
    color: $muted;
    background: $ivory;
    white-space: nowrap;
  }

  .booking__status--success {
    color: color.adjust($success, $lightness: -8%);
    background: rgba($success, 0.1);
    border-color: rgba($success, 0.2);
  }

  .booking__status--info {
    color: $plum;
    background: $plum-soft;
    border-color: $plum-soft;
  }

  .booking__status--danger {
    color: color.adjust($danger, $lightness: -8%);
    background: rgba(217, 107, 104, 0.1);
    border-color: rgba(217, 107, 104, 0.2);
  }

  .booking__cancel {
    background: transparent;
    border: 0;
    color: $plum;
    font-size: $fs-xs;
    font-weight: $fw-medium;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;

    &:hover {
      color: color.adjust($plum, $lightness: 8%);
    }

    &:focus-visible {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }
  }

  .history {
    margin-top: $space-4;
    border-top: 1px solid $border;
    padding-top: $space-5;
  }

  .history__toggle {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    background: transparent;
    border: 0;
    color: $muted;
    font-size: $fs-sm;
    font-weight: $fw-medium;
    cursor: pointer;
    padding: 0;

    &:hover {
      color: $plum;
    }

    &:focus-visible {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }
  }

  .history__list {
    list-style: none;
    margin: $space-4 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-2;
  }

  .history__row {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: $space-3;
    align-items: center;
    padding: $space-3 $space-4;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    opacity: 0.85;
  }

  .history__date {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 44px;
    padding: 2px $space-1;
    color: $muted;
  }

  .history__day {
    font-family: $font-display;
    font-size: $fs-md;
    font-weight: $fw-semibold;
    line-height: 1;
  }

  .history__month {
    font-size: $fs-xs;
    text-transform: uppercase;
    letter-spacing: $ls-wide;
    margin-top: 4px;
  }

  .history__main {
    min-width: 0;
  }

  .history__service {
    font-weight: $fw-medium;
    color: $text;
    font-size: $fs-sm;
  }

  .history__meta {
    font-size: $fs-xs;
    color: $muted;
    margin-top: 2px;
  }

  .history__status {
    font-size: $fs-xs;
    font-weight: $fw-medium;
    padding: 3px 8px;
    border-radius: $radius-pill;
    border: 1px solid $border;
    color: $muted;
    background: $ivory;
    white-space: nowrap;
  }

  .history__status--success {
    color: color.adjust($success, $lightness: -8%);
    background: rgba($success, 0.1);
    border-color: rgba($success, 0.2);
  }

  .history__status--info {
    color: $plum;
    background: $plum-soft;
    border-color: $plum-soft;
  }

  .history__status--danger {
    color: color.adjust($danger, $lightness: -8%);
    background: rgba(217, 107, 104, 0.1);
    border-color: rgba(217, 107, 104, 0.2);
  }

  // ---------- Paginación ----------

  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: $space-3;
    padding-top: $space-2;
  }

  .pager__btn {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    min-height: $touch-target;
    padding: 0 $space-4;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
    font-family: $font-body;
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);

    &:hover:not(:disabled) {
      background: $ivory;
      border-color: color.adjust($border, $lightness: -5%);
    }

    &:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }

    &:focus-visible {
      outline: none;
      border-color: $plum;
      box-shadow: 0 0 0 3px rgba(56, 44, 70, 0.12);
    }
  }

  .pager__label {
    font-size: $fs-sm;
    color: $muted;
    order: 3;
    width: 100%;
    text-align: center;

    @media (min-width: #{$bp-md}) {
      order: 0;
      width: auto;
    }
  }

  .cancel {
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .cancel__intro {
    font-size: $fs-sm;
    color: $muted;
  }

  .cancel__counter {
    font-size: $fs-xs;
    color: $muted;
    align-self: flex-end;
  }

  // botón de cancelar reserva: objetivo táctil de 44px en móvil.
  @media (max-width: #{$bp-lg - 1px}) {
    .booking__cancel {
      min-height: $touch-target;
      display: inline-flex;
      align-items: center;
    }
  }

  // botón de historial: objetivo táctil de 44px en móvil.
  @media (max-width: #{$bp-lg - 1px}) {
    .history__toggle {
      min-height: $touch-target;
      display: inline-flex;
      align-items: center;
    }
  }
</style>
