<script lang="ts">
  /**
   * HU-05 — Bloqueo temporal de agenda.
   *
   * ¿POR QUÉ UNA RUTA NUEVA (`/professional/blocks`) Y NO UNA SECCIÓN EN
   * `/professional/agenda`?
   *
   * `/professional/agenda` es un CALENDARIO de un día/semana: su trabajo es
   * mostrar los huecos y las reservas ya confirmadas. El bloqueo de agenda es
   * una tarea de CONFIGURACIÓN (crear/eliminar franjas bloqueadas) con su
   * propio formulario, sus propias validaciones y su propio estado de
   * rechazo (409 con las citas afectadas). Meter todo eso dentro del
   * calendario:
   *   - duplicaría el patrón "listado + carga + vacío + error" en una página
   *     que ya lo tiene para las reservas,
   *   - mezclaría dos modelos de datos (turnos vs. bloqueos) en la misma lista,
   *     con lo que es fácil no distinguir un turno de una franja bloqueada,
   *   - y ampliaría el peso de la página para el caso más frecuente (ver el
   *     día), que es el que los profesionales consultan a diario.
   *
   * Una ruta propia mantiene la agenda enfocada, es un destino de primer nivel
   * en la navegación lateral del profesional (como ya lo son "Mi agenda",
   * "Horario" y "Turnos") y da espacio para que el formulario de alta y el
   * aviso de conflicto con reservas se lean sin prisas.
   */

  import PageHead from '$lib/components/PageHead.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Button from '$lib/components/Button.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import DateTimeInput from '$lib/components/DateTimeInput.svelte';
  import Textarea from '$lib/components/Textarea.svelte';
  import { blockService } from '$lib/services/block';
  import { auth } from '$lib/stores/auth';
  import { toasts } from '$lib/stores/toasts';
  import { formatApiError, isApiError } from '$lib/services/errors';
  import type { AgendaBlock } from '$lib/types/block';
  import { CalendarOff, Plus, Trash2, AlertCircle } from 'lucide-svelte';
  import { fmtDateLong, fmtTime, parseLocal } from '$lib/utils/date';

  const REASON_MAX = 200;

  let blocks = $state<AgendaBlock[]>([]);
  let loading = $state(true);

  // --- Estado del modal de alta -------------------------------------------
  let createOpen = $state(false);
  let startValue = $state('');
  let endValue = $state('');
  let reason = $state('');
  let startError = $state<string | null>(null);
  let endError = $state<string | null>(null);
  let saving = $state(false);

  // Aviso de rechazo del backend (409) que se muestra DENTRO del modal.
  let rejection = $state<{ title: string; message: string; items: string[] } | null>(null);

  // --- Estado del modal de confirmación de borrado ------------------------
  let pendingDeleteId = $state<string | null>(null);
  let deleting = $state(false);

  async function load() {
    const authState = $auth;
    if (!authState.user) {
      loading = false;
      return;
    }
    loading = true;
    try {
      blocks = await blockService.list(authState.user.id);
    } catch (err) {
      toasts.push(formatApiError(err, 'No se pudieron cargar los bloqueos.'), 'danger');
      blocks = [];
    } finally {
      loading = false;
    }
  }

  // Recargar bloqueos cada vez que cambia el usuario autenticado.
  // El onMount puede ejecutarse antes de que el bootstrap de auth termine.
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

  const sorted = $derived(
    [...blocks].sort(
      (a, b) => parseLocal(a.startTime).getTime() - parseLocal(b.startTime).getTime()
    )
  );

  /**
   * El <input type="datetime-local"> entrega "yyyy-MM-ddTHH:mm" y la API
   * espera un LocalDateTime "yyyy-MM-ddTHH:mm:ss". Añadimos los segundos.
   */
  function toApiDateTime(value: string): string {
    if (!value) return '';
    return value.length === 16 ? `${value}:00` : value;
  }

  function openCreate() {
    startValue = '';
    endValue = '';
    reason = '';
    startError = null;
    endError = null;
    rejection = null;
    createOpen = true;
  }

  function closeCreate() {
    if (saving) return;
    createOpen = false;
    startError = null;
    endError = null;
    rejection = null;
  }

  /**
   * Cierre tras un alta exitosa. No usa `closeCreate` porque durante el
   * guardado `saving` sigue en `true` y esa función se niega a cerrar.
   */
  function resetCreate() {
    createOpen = false;
    startValue = '';
    endValue = '';
    reason = '';
    startError = null;
    endError = null;
    rejection = null;
  }

  /**
   * Validación de cliente ANTES de llamar a la API. Si el rango no es válido
   * no se consume el backend: se muestra el mensaje junto al campo.
   */
  function validate(): boolean {
    startError = null;
    endError = null;

    if (!startValue) {
      startError = 'Indica cuándo empieza el bloqueo.';
    }
    if (!endValue) {
      endError = 'Indica cuándo termina el bloqueo.';
    }
    if (startValue && endValue) {
      const start = parseLocal(toApiDateTime(startValue));
      const end = parseLocal(toApiDateTime(endValue));
      if (end.getTime() <= start.getTime()) {
        endError = 'El final debe ser posterior al inicio.';
      }
    }
    return !startError && !endError;
  }

  /** Aviso no bloqueante: el rango ya pasó (el backend también lo rechaza). */
  const inPast = $derived.by(() => {
    if (!startValue || !endValue) return false;
    const start = parseLocal(toApiDateTime(startValue));
    const end = parseLocal(toApiDateTime(endValue));
    if (end.getTime() <= start.getTime()) return false;
    return end.getTime() < Date.now();
  });

  /**
   * Convierte el error del backend en un aviso legible dentro del modal.
   *
   * El backend responde 409 con `errorCode: AGENDA_BLOCK_HAS_BOOKINGS` y un
   * `details` con una entrada por reserva afectada (id → "fecha hora · cliente
   * · servicio"). El profesional tiene que ver esas citas para decidir si las
   * cancela o las reprograma: por eso el aviso vive en el modal y no solo en
   * un toast que desaparece a los segundos.
   */
  function buildRejection(err: unknown): { title: string; message: string; items: string[] } | null {
    if (!isApiError(err)) return null;

    const details = err.details ?? {};
    const entries = Object.values(details).filter((v) => typeof v === 'string' && v.length > 0);

    if (err.errorCode === 'AGENDA_BLOCK_HAS_BOOKINGS') {
      return {
        title: 'Hay reservas confirmadas en ese rango',
        message:
          err.message ||
          'Cancela o reprograma estas citas antes de bloquear el rango.',
        items: entries
      };
    }

    if (err.errorCode === 'AGENDA_BLOCK_OVERLAP') {
      return {
        title: 'El rango se cruza con otro bloqueo',
        message: err.message || 'Ya tienes un bloqueo que se cruza con ese rango.',
        items: entries
      };
    }

    if (err.errorCode === 'SCHEDULE_VALIDATION_ERROR' || err.errorCode === 'VALIDATION_ERROR') {
      // El backend valida también el rango invertido y el inicio en el pasado.
      const startMsg = details.startTime;
      const endMsg = details.endTime;
      if (typeof startMsg === 'string') startError = startMsg;
      if (typeof endMsg === 'string') endError = endMsg;
      return null;
    }

    return null;
  }

  async function submitCreate() {
    if (!validate()) return;
    const uid = $auth.user?.id;
    if (!uid) return;

    const input = {
      startTime: toApiDateTime(startValue),
      endTime: toApiDateTime(endValue),
      ...(reason.trim() ? { reason: reason.trim() } : {})
    };

    saving = true;
    rejection = null;
    try {
      await blockService.create(uid, input);
      toasts.push('Bloqueo creado.', 'success');
      resetCreate();
      await load();
    } catch (err) {
      const notice = buildRejection(err);
      if (notice) {
        // Aviso persistente dentro del modal: el profesional necesita leer
        // las citas afectadas y decidir qué hacer con ellas.
        rejection = notice;
      } else {
        toasts.push(formatApiError(err, 'No se pudo crear el bloqueo.'), 'danger');
      }
    } finally {
      saving = false;
    }
  }

  function openDelete(block: AgendaBlock) {
    pendingDeleteId = block.id;
  }

  function closeDelete() {
    if (deleting) return;
    pendingDeleteId = null;
  }

  async function confirmDelete() {
    const uid = $auth.user?.id;
    const blockId = pendingDeleteId;
    if (!uid || !blockId) return;

    deleting = true;
    try {
      await blockService.remove(uid, blockId);
      toasts.push('Bloqueo eliminado.', 'success');
      pendingDeleteId = null;
      await load();
    } catch (err) {
      toasts.push(formatApiError(err, 'No se pudo eliminar el bloqueo.'), 'danger');
    } finally {
      deleting = false;
    }
  }

  function rangeLabel(b: AgendaBlock): string {
    const start = parseLocal(b.startTime);
    const end = parseLocal(b.endTime);
    const sameDay =
      start.getFullYear() === end.getFullYear() &&
      start.getMonth() === end.getMonth() &&
      start.getDate() === end.getDate();

    if (sameDay) {
      return `${fmtDateLong(b.startTime)} · ${fmtTime(b.startTime)}–${fmtTime(b.endTime)}`;
    }
    return `${fmtDateLong(b.startTime)} ${fmtTime(b.startTime)} → ${fmtDateLong(b.endTime)} ${fmtTime(b.endTime)}`;
  }

  const pendingBlock = $derived(
    pendingDeleteId ? blocks.find((b) => b.id === pendingDeleteId) ?? null : null
  );
</script>

<svelte:head>
  <title>Bloqueos · BOOKLY Profesional</title>
</svelte:head>

<div class="page">
  <PageHead
    eyebrow="Disponibilidad"
    title="Bloqueos de agenda."
    description="Marca franjas en las que no atiendes. Durante un bloqueo tus clientes no podrán reservar en ese horario."
  >
    {#snippet actions()}
      <Button onclick={openCreate}>
        <Plus size={16} /> Nuevo bloqueo
      </Button>
    {/snippet}
  </PageHead>

  {#if loading}
    <div class="list">
      {#each Array(3) as _, i (i)}
        <Skeleton lines={2} avatar />
      {/each}
    </div>
  {:else if sorted.length === 0}
    <EmptyState
      title="No tienes bloques programados."
      description="Cuando vacationes o cierres tu salon, bloquea esa franja para que deje de ofrecerse a tus clientes."
    >
      {#snippet icon()}
        <CalendarOff size={24} />
      {/snippet}
      {#snippet action()}
        <Button onclick={openCreate}>
          <Plus size={16} /> Crear un bloqueo
        </Button>
      {/snippet}
    </EmptyState>
  {:else}
    <ul class="list" data-od-id="professional-blocks-list">
      {#each sorted as b (b.id)}
        <li class="block">
          <span class="block__icon" aria-hidden="true">
            <CalendarOff size={18} />
          </span>
          <div class="block__main">
            <p class="block__range">{rangeLabel(b)}</p>
            <p class="block__reason">{b.reason ?? 'Sin motivo indicado'}</p>
          </div>
          <button
            type="button"
            class="block__remove"
            onclick={() => openDelete(b)}
            aria-label={`Eliminar el bloqueo del ${fmtDateLong(b.startTime)} de ${fmtTime(b.startTime)} a ${fmtTime(b.endTime)}`}
          >
            <Trash2 size={16} />
            <span class="block__remove-text">Eliminar</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<!-- Alta de bloqueo -->
<Modal
  bind:open={createOpen}
  title="Nuevo bloqueo"
  description="Elige la franja que no quieres ofrecer a tus clientes."
  size="md"
  onClose={closeCreate}
>
  <div class="form">
    {#if rejection}
      <div class="notice" role="alert" data-od-id="block-conflict-notice">
        <span class="notice__icon" aria-hidden="true">
          <AlertCircle size={18} />
        </span>
        <div class="notice__body">
          <p class="notice__title">{rejection.title}</p>
          <p class="notice__text">{rejection.message}</p>
          {#if rejection.items.length > 0}
            <p class="notice__label">Citas afectadas:</p>
            <ul class="notice__list">
              {#each rejection.items as item, i (i)}
                <li>{item}</li>
              {/each}
            </ul>
            <p class="notice__hint">
              Cancela o reprograma esas citas en "Turnos" y vuelve a intentar el bloqueo.
            </p>
          {/if}
        </div>
      </div>
    {/if}

    <DateTimeInput
      id="block-start"
      label="Inicio del bloqueo"
      type="datetime-local"
      required
      bind:value={startValue}
      error={startError}
      helper="Cuándo deja de estar disponible tu agenda."
    />

    <DateTimeInput
      id="block-end"
      label="Fin del bloqueo"
      type="datetime-local"
      required
      bind:value={endValue}
      error={endError}
      helper="El bloqueo termina justo a esta hora: a partir de entonces sí puedes recibir reservas."
    />

    {#if inPast}
      <p class="form__warn" role="status">
        <span class="form__warn-icon" aria-hidden="true">
          <AlertCircle size={16} />
        </span>
        Ese rango ya pasó. El sistema no admite bloqueos en el pasado.
      </p>
    {/if}

    <Textarea
      id="block-reason"
      label="Motivo (opcional)"
      placeholder="Vacaciones, inventario, indisponibilidad…"
      rows={3}
      maxlength={REASON_MAX}
      bind:value={reason}
    />
    <p class="form__counter">{reason.length} / {REASON_MAX}</p>
  </div>

  {#snippet footer()}
    <Button variant="ghost" onclick={closeCreate}>Cancelar</Button>
    <Button loading={saving} onclick={submitCreate}>Bloquear rango</Button>
  {/snippet}
</Modal>

<!-- Confirmación de borrado -->
<Modal
  open={pendingDeleteId !== null}
  title="Eliminar bloqueo"
  size="sm"
  onClose={closeDelete}
>
  <div class="confirm">
    <p class="confirm__text">
      {#if pendingBlock}
        Se eliminará el bloqueo del {rangeLabel(pendingBlock)}. Ese horario volverá a estar
        disponible para tus clientes.
      {:else}
        Se eliminará el bloqueo y ese horario volverá a estar disponible.
      {/if}
    </p>
  </div>

  {#snippet footer()}
    <Button variant="ghost" onclick={closeDelete}>Mantener bloqueo</Button>
    <Button variant="danger" loading={deleting} onclick={confirmDelete}>Sí, eliminar</Button>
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

  .list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .block {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: $space-4;
    align-items: center;
    padding: $space-4 $space-5;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-md;
  }

  .block__icon {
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

  .block__main {
    min-width: 0;
  }

  .block__range {
    font-weight: $fw-semibold;
    color: $text;
    font-size: $fs-base;
    overflow-wrap: anywhere;
  }

  .block__reason {
    font-size: $fs-sm;
    color: $muted;
    margin-top: 2px;
    overflow-wrap: anywhere;
  }

  .block__remove {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    background: transparent;
    border: 1px solid $border;
    border-radius: $radius-sm;
    color: $muted;
    font-size: $fs-sm;
    font-weight: $fw-medium;
    padding: 0 $space-3;
    min-height: 36px;
    cursor: pointer;
    transition:
      color var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out),
      background var(--dur-fast) var(--ease-out);

    &:hover {
      color: $danger;
      border-color: color.adjust($danger, $lightness: 25%);
      background: rgba($danger, 0.06);
    }

    &:focus-visible {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }
  }

  .block__remove-text {
    display: none;

    @media (min-width: #{$bp-md}) {
      display: inline;
    }
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: $space-4;
  }

  .form__counter {
    font-size: $fs-xs;
    color: $muted;
    text-align: right;
    margin-top: -$space-2;
  }

  .form__warn {
    display: flex;
    align-items: flex-start;
    gap: $space-2;
    font-size: $fs-sm;
    color: $danger;
    background: rgba($danger, 0.08);
    border: 1px solid color.adjust($danger, $lightness: 55%);
    border-radius: $radius-sm;
    padding: $space-3;
  }

  .form__warn-icon {
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 1px;
  }

  // Aviso de rechazo del backend: se queda en el modal hasta que el
  // profesional lo lea (no es un toast que desaparece).
  .notice {
    display: flex;
    align-items: flex-start;
    gap: $space-3;
    background: $ivory;
    border: 1px solid $border;
    border-left: 3px solid $danger;
    border-radius: $radius-sm;
    padding: $space-4;
  }

  .notice__icon {
    color: $danger;
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 1px;
  }

  .notice__body {
    min-width: 0;
  }

  .notice__title {
    font-weight: $fw-semibold;
    color: $text;
    font-size: $fs-base;
  }

  .notice__text {
    font-size: $fs-sm;
    color: $muted;
    margin-top: $space-1;
    line-height: $lh-normal;
  }

  .notice__label {
    font-size: $fs-xs;
    text-transform: uppercase;
    letter-spacing: $ls-wide;
    font-weight: $fw-medium;
    color: $muted;
    margin-top: $space-3;
  }

  .notice__list {
    list-style: none;
    margin: $space-2 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-1;
  }

  .notice__list li {
    font-size: $fs-sm;
    color: $text;
    padding-left: $space-3;
    border-left: 2px solid $border;
    overflow-wrap: anywhere;
  }

  .notice__hint {
    font-size: $fs-xs;
    color: $muted;
    margin-top: $space-3;
    line-height: $lh-normal;
  }

  .confirm {
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .confirm__text {
    font-size: $fs-sm;
    color: $text;
    line-height: $lh-relaxed;
    overflow-wrap: anywhere;
  }

  // Acciones de la fila: objetivo táctil de 44px en móvil.
  @media (max-width: #{$bp-lg - 1px}) {
    .block__remove {
      min-height: $touch-target;
      min-width: $touch-target;
      justify-content: center;
      padding: 0 $space-3;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .block__remove {
      transition: none;
    }
  }
</style>
