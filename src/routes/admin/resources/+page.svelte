<script lang="ts">
  /**
   * HU-11 — Registro de recursos físicos limitados.
   *
   * La página tiene tres bloques:
   *
   * 1. LISTADO de los recursos registrados: nombre, inventario ("N unidades")
   *    y los servicios con los que está asociado.
   * 2. ALTA / EDICIÓN en un modal (nombre + cantidad), con validación en el
   *    cliente y los mensajes del backend mapeados a los campos.
   * 3. ASOCIACIÓN servicio <-> recurso: se elige un servicio con un <Select> y
   *    se marcan/desmarcan los recursos con una lista de checkboxes. El guardado
   *    llama a los endpoints de asignación/desasignación.
   *
   * Los endpoints `/recursos` son exclusivos de ADMIN: si alguien sin ese rol
   * llega aquí, el backend responde 401/403 y la página muestra un estado
   * claro de "sin permisos" en vez de un muro de errores.
   */

  import PageHead from '$lib/components/PageHead.svelte';
  import Button from '$lib/components/Button.svelte';
  import Field from '$lib/components/Field.svelte';
  import Select from '$lib/components/Select.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { resourceService } from '$lib/services/resource';
  import { serviceService } from '$lib/services/service';
  import { auth } from '$lib/stores/auth';
  import { toasts } from '$lib/stores/toasts';
  import { formatApiError, isApiError } from '$lib/services/errors';
  import type { PhysicalResource } from '$lib/types/resource';
  import type { Service } from '$lib/types/service';
  import { Plus, Pencil, Package, Boxes, Link2, ShieldAlert, RefreshCw } from 'lucide-svelte';

  const NAME_MAX = 150;

  /** Mensaje que el backend devuelve para `totalQuantity <= 0`. */
  const QUANTITY_ERROR = 'El inventario del recurso debe ser un número entero mayor a cero';

  // --- Datos ---------------------------------------------------------------
  let resources = $state<PhysicalResource[]>([]);
  let services = $state<Service[]>([]);
  /** id de servicio -> ids de recursos asignados. */
  let assignments = $state<Record<string, string[]>>({});

  let loading = $state(true);
  /** Error de carga a nivel de panel (no un simple toast). */
  let loadError = $state<string | null>(null);
  /** El backend rechazó el acceso por rol (401/403). */
  let forbidden = $state(false);

  // --- Modal de alta / edición --------------------------------------------
  let formOpen = $state(false);
  let editingId = $state<string | null>(null);
  let formName = $state('');
  /**
   * Cantidad del formulario. `Field` mantiene el binding como texto, así que
   * aquí siempre es una cadena (vacía = sin valor).
   */
  let formQuantity = $state('');
  let formErrors = $state<Record<string, string>>({});
  let formError = $state<string | null>(null);
  let saving = $state(false);

  // --- Asociación con servicios -------------------------------------------
  let linkServiceId = $state('');
  let linkLoading = $state(false);
  let linkSaving = $state(false);
  let linkError = $state<string | null>(null);
  /** Copia local de las casillas mientras se guarda. */
  let linkDraft = $state<string[]>([]);

  const serviceOptions = $derived(
    services.map((s) => ({ value: s.id, label: s.name }))
  );

  /** Servicios asociados a cada recurso (para mostrarlo en la fila). */
  const servicesByResource = $derived.by(() => {
    const map: Record<string, string[]> = {};
    for (const [serviceId, resourceIds] of Object.entries(assignments)) {
      const name = services.find((s) => s.id === serviceId)?.name;
      if (!name) continue;
      for (const resourceId of resourceIds) {
        (map[resourceId] ??= []).push(name);
      }
    }
    return map;
  });

  const isAdmin = $derived($auth.user?.role === 'ADMIN');

  /** Carga la lista de recursos y, si es admin, también la de servicios. */
  async function load() {
    loading = true;
    loadError = null;
    forbidden = false;
    try {
      resources = await resourceService.list();
    } catch (err) {
      resources = [];
      if (isApiError(err) && (err.status === 401 || err.status === 403)) {
        forbidden = true;
      } else {
        loadError = formatApiError(err, 'No se pudieron cargar los recursos.');
        toasts.push(loadError, 'danger');
      }
      return;
    } finally {
      loading = false;
    }

    // Los servicios son necesarios para mostrar y editar las asociaciones.
    try {
      services = await serviceService.list();
      assignments = {};
      for (const s of services) {
        assignments[s.id] = await resourceService.listForService(s.id);
      }
    } catch (err) {
      if (isApiError(err) && (err.status === 401 || err.status === 403)) {
        forbidden = true;
      } else {
        const msg = formatApiError(err, 'No se pudieron cargar los servicios.');
        loadError = msg;
        toasts.push(msg, 'danger');
      }
    }
  }

  // El bootstrap de la sesión puede terminar después de montar la página:
  // se recarga cuando el usuario autenticado cambia (mismo patrón que
  // professional/blocks y customer/agenda).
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

  // --- Alta / edición ------------------------------------------------------

  function openCreate() {
    editingId = null;
    formName = '';
    formQuantity = '1';
    formErrors = {};
    formError = null;
    formOpen = true;
  }

  function openEdit(r: PhysicalResource) {
    editingId = r.id;
    formName = r.name;
    formQuantity = String(r.totalQuantity);
    formErrors = {};
    formError = null;
    formOpen = true;
  }

  function closeForm() {
    if (saving) return;
    formOpen = false;
    editingId = null;
    formErrors = {};
    formError = null;
  }

  /** Normaliza el valor del input numérico a texto (o cadena vacía). */
  function quantityText(): string {
    if (formQuantity === null || formQuantity === undefined) return '';
    return String(formQuantity).trim();
  }

  function validateForm(): boolean {
    const e: Record<string, string> = {};
    const name = formName.trim();
    if (!name) {
      e.name = 'El nombre del recurso es obligatorio.';
    } else if (name.length > NAME_MAX) {
      e.name = 'El nombre del recurso no puede superar 150 caracteres.';
    }

    const raw = quantityText();
    const qty = Number(raw);
    if (!raw.trim()) {
      e.totalQuantity = 'La cantidad disponible es obligatoria.';
    } else if (!Number.isInteger(qty) || qty <= 0) {
      e.totalQuantity = QUANTITY_ERROR;
    }

    formErrors = e;
    return Object.keys(e).length === 0;
  }

  /**
   * Traduce el error del backend al campo que corresponde. El backend
   * responde 400 con `details: { name, totalQuantity }`; el mensaje de la
   * cantidad es exactamente el que exige HU-11.
   *
   * El detalle `name` del 409 (duplicado) es el nombre en conflicto, no un
   * mensaje: se ignora y se deja el mensaje general del error.
   */
  function applyApiDetails(err: unknown) {
    const apiErr = err as { details?: Record<string, string> };
    const details = apiErr?.details;
    if (!details) return;

    const next: Record<string, string> = {};
    if (details.name && !details.name.trim()) {
      next.name = 'El nombre del recurso es obligatorio.';
    }
    if (details.totalQuantity) next.totalQuantity = details.totalQuantity;
    if (Object.keys(next).length > 0) {
      formErrors = { ...formErrors, ...next };
    }
  }

  async function submitForm(e: SubmitEvent) {
    e.preventDefault();
    if (!validateForm()) return;

    saving = true;
    formError = null;
    try {
      const payload = { name: formName.trim(), totalQuantity: Number(quantityText()) };
      const saved = editingId
        ? await resourceService.update(editingId, payload)
        : await resourceService.create(payload);

      resources = editingId
        ? resources.map((r) => (r.id === editingId ? saved : r))
        : [...resources, saved];

      toasts.push(editingId ? 'Recurso actualizado.' : 'Recurso creado.', 'success');
      formOpen = false;
      editingId = null;
      formErrors = {};
    } catch (err) {
      applyApiDetails(err);
      const msg = formatApiError(err, 'No se pudo guardar el recurso.');
      formError = msg;
      toasts.push(msg, 'danger');
    } finally {
      saving = false;
    }
  }

  // --- Asociación con servicios -------------------------------------------

  /**
   * Al cambiar de servicio se cargan sus recursos ya asociados. El `Select`
   * del design system solo expone `bind:value`, así que la recarga se dispara
   * desde un efecto; el guard evita recargar el mismo servicio dos veces.
   */
  let lastLinkedServiceId: string | null = null;
  $effect(() => {
    const serviceId = linkServiceId;
    if (serviceId === lastLinkedServiceId) return;
    lastLinkedServiceId = serviceId;
    linkError = null;
    linkDraft = [];
    if (!serviceId) return;

    linkLoading = true;
    void (async () => {
      try {
        const assigned = await resourceService.listForService(serviceId);
        assignments = { ...assignments, [serviceId]: assigned };
        linkDraft = [...assigned];
      } catch (err) {
        const msg = formatApiError(err, 'No se pudieron cargar los recursos del servicio.');
        linkError = msg;
        toasts.push(msg, 'danger');
      } finally {
        linkLoading = false;
      }
    })();
  });

  function toggleDraft(resourceId: string) {
    linkDraft = linkDraft.includes(resourceId)
      ? linkDraft.filter((id) => id !== resourceId)
      : [...linkDraft, resourceId];
  }

  /**
   * Guarda la asociación: marca las diferencias con la lista persistida y
   * llama a assign/remove por cada recurso. Si algo falla se revierte el
   * borrador para que la interfaz siga reflejando lo que hay en el backend.
   */
  async function saveAssociations() {
    if (!linkServiceId) {
      linkError = 'Elige un servicio para asociar sus recursos.';
      return;
    }

    const previous = assignments[linkServiceId] ?? [];
    const toAdd = linkDraft.filter((id) => !previous.includes(id));
    const toRemove = previous.filter((id) => !linkDraft.includes(id));

    if (toAdd.length === 0 && toRemove.length === 0) {
      toasts.push('No hay cambios que guardar.', 'info');
      return;
    }

    linkSaving = true;
    linkError = null;
    try {
      for (const resourceId of toRemove) {
        await resourceService.removeFromService(linkServiceId, resourceId);
      }
      for (const resourceId of toAdd) {
        await resourceService.assignToService(linkServiceId, resourceId);
      }
      assignments = { ...assignments, [linkServiceId]: [...linkDraft] };
      toasts.push('Recursos del servicio actualizados.', 'success');
    } catch (err) {
      linkDraft = [...previous];
      const msg = formatApiError(err, 'No se pudo actualizar la asociación.');
      linkError = msg;
      toasts.push(msg, 'danger');
    } finally {
      linkSaving = false;
    }
  }

  function unitsLabel(qty: number): string {
    return qty === 1 ? '1 unidad' : `${qty} unidades`;
  }
</script>

<svelte:head>
  <title>Recursos · BOOKLY Administración</title>
</svelte:head>

<PageHead
  eyebrow="Inventario"
  title="Recursos físicos."
  description="Registra los elementos de capacidad limitada del salón y decide qué servicios los usan."
>
  {#snippet actions()}
    <Button onclick={openCreate}>
      <Plus size={16} /> Nuevo recurso
    </Button>
  {/snippet}
</PageHead>

{#if forbidden}
  <EmptyState
    title="No tienes permisos para ver los recursos."
    description="Solo los administradores pueden registrar recursos físicos y asociarlos a los servicios."
  >
    {#snippet icon()}
      <ShieldAlert size={22} />
    {/snippet}
  </EmptyState>
{:else if loadError && resources.length === 0}
  <div class="panel-error" role="alert">
    <p class="panel-error__text">{loadError}</p>
    <Button variant="secondary" onclick={() => load()}>
      <RefreshCw size={16} /> Reintentar
    </Button>
  </div>
{:else if loading}
  <div class="list">
    {#each Array(3) as _, i (i)}
      <Skeleton lines={2} avatar />
    {/each}
  </div>
{:else}
  <section class="block" aria-labelledby="resources-list-title">
    <h2 id="resources-list-title" class="block__title">Recursos registrados</h2>

    {#if resources.length === 0}
      <EmptyState
        title="Aún no hay recursos"
        description="Un recurso es un elemento físico con capacidad limitada —por ejemplo, 1 equipo portátil o 2 cabinas de color— que se asigna a uno o varios servicios para que las reservas no se solapen."
      >
        {#snippet icon()}
          <Package size={22} />
        {/snippet}
        {#snippet action()}
          <Button onclick={openCreate}>
            <Plus size={16} /> Crear recurso
          </Button>
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="list" data-od-id="resources-list">
        {#each resources as r (r.id)}
          {@const linked = servicesByResource[r.id] ?? []}
          <li class="row" data-od-id={`resource-row-${r.id}`}>
            <div class="row__lead">
              <span class="row__icon" aria-hidden="true"><Package size={16} /></span>
              <div class="row__heading">
                <p class="row__name">{r.name}</p>
                <p class="row__meta">{unitsLabel(r.totalQuantity)}</p>
              </div>
            </div>

            <div class="row__services">
              <p class="row__services-label">
                <Link2 size={14} aria-hidden="true" />
                Servicios asociados
              </p>
              {#if linked.length === 0}
                <p class="row__services-empty">Sin servicios asociados</p>
              {:else}
                <ul class="row__tags">
                  {#each linked as name (name)}
                    <li class="row__tag">{name}</li>
                  {/each}
                </ul>
              {/if}
            </div>

            <div class="row__actions">
              <button
                type="button"
                class="row__action"
                aria-label={`Editar ${r.name}`}
                onclick={() => openEdit(r)}
              >
                <Pencil size={16} />
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="block" aria-labelledby="resources-link-title">
    <div class="block__head">
      <h2 id="resources-link-title" class="block__title">Asociar recursos a un servicio</h2>
      <p class="block__desc">
        Elige un servicio y marca los recursos que necesita. Al guardar, se vinculan o se
        desvinculan según tu selección.
      </p>
    </div>

    <div class="link">
      <div class="link__picker">
        <Select
          label="Servicio"
          id="resource-link-service"
          options={serviceOptions}
          bind:value={linkServiceId}
          placeholder={services.length === 0 ? 'No hay servicios disponibles' : 'Selecciona un servicio'}
          disabled={services.length === 0}
        />
      </div>

      {#if linkServiceId}
        <div class="link__body">
          {#if linkLoading}
            <Skeleton lines={3} />
          {:else if resources.length === 0}
            <p class="link__empty">
              Todavía no hay recursos registrados. Crea uno arriba para poder asociarlo a este
              servicio.
            </p>
          {:else}
            <fieldset class="link__fieldset">
              <legend class="link__legend">Recursos del servicio</legend>
              <ul class="link__list">
                {#each resources as r (r.id)}
                  {@const checked = linkDraft.includes(r.id)}
                  <li>
                    <label class="check" class:is-checked={checked}>
                      <input
                        type="checkbox"
                        class="check__input"
                        checked={checked}
                        disabled={linkSaving}
                        onchange={() => toggleDraft(r.id)}
                      />
                      <span class="check__box" aria-hidden="true"></span>
                      <span class="check__text">
                        <span class="check__name">{r.name}</span>
                        <span class="check__hint">{unitsLabel(r.totalQuantity)}</span>
                      </span>
                    </label>
                  </li>
                {/each}
              </ul>
            </fieldset>

            {#if linkError}
              <p class="link__error" role="alert">{linkError}</p>
            {/if}

            <div class="link__actions">
              <Button loading={linkSaving} onclick={saveAssociations}>
                <Boxes size={16} /> Guardar asociación
              </Button>
            </div>
          {/if}
        </div>
      {:else}
        <p class="link__empty">Selecciona un servicio para ver sus recursos.</p>
      {/if}
    </div>
  </section>
{/if}

<!-- ===================== Modal de alta / edición ===================== -->
<Modal
  open={formOpen}
  title={editingId ? 'Editar recurso' : 'Nuevo recurso'}
  description={editingId
    ? 'Cambia el nombre o el inventario del recurso.'
    : 'Registra un elemento físico con inventario limitado.'}
  size="md"
  onClose={closeForm}
>
  <form class="form" onsubmit={submitForm} novalidate>
    <Field
      label="Nombre"
      id="resource-name"
      bind:value={formName}
      error={formErrors.name ?? null}
      placeholder="Equipo portátil"
      required
    />

    <Field
      label="Cantidad disponible"
      id="resource-quantity"
      type="number"
      min={1}
      step={1}
      bind:value={formQuantity}
      error={formErrors.totalQuantity ?? null}
      helper="Unidades físicas disponibles. Tiene que ser un número entero mayor a cero."
      required
    />

    {#if formError}
      <p class="form__error" role="alert">{formError}</p>
    {/if}

    <div class="form__actions">
      <Button variant="ghost" onclick={closeForm}>Cancelar</Button>
      <Button type="submit" loading={saving}>
        {editingId ? 'Guardar cambios' : 'Crear recurso'}
      </Button>
    </div>
  </form>
</Modal>

<style lang="scss">
  @use '$lib/styles/tokens' as *;

  .block {
    margin-bottom: $space-9;
  }

  .block__head {
    display: flex;
    flex-direction: column;
    gap: $space-2;
    margin-bottom: $space-5;
  }

  .block__title {
    font-family: $font-display;
    font-size: $fs-xl;
    font-weight: $fw-semibold;
    color: $text;
    letter-spacing: $ls-tight;
  }

  .block__desc {
    font-size: $fs-sm;
    color: $muted;
    line-height: $lh-relaxed;
    max-width: 60ch;
  }

  .list {
    display: flex;
    flex-direction: column;
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    overflow: hidden;
  }

  .row {
    display: grid;
    grid-template-columns: 1fr;
    gap: $space-4;
    padding: $space-5;
    border-top: 1px solid $border;
    transition: background var(--dur-fast) var(--ease-out);

    &:first-child {
      border-top: 0;
    }

    &:hover {
      background: rgba(248, 246, 242, 0.6);
    }

    @media (min-width: #{$bp-lg}) {
      grid-template-columns: minmax(200px, 1fr) minmax(240px, 1.6fr) auto;
      align-items: center;
      gap: $space-6;
    }
  }

  .row__lead {
    display: flex;
    align-items: center;
    gap: $space-3;
    min-width: 0;
  }

  .row__icon {
    width: 36px;
    height: 36px;
    background: $plum-soft;
    color: $plum;
    border-radius: $radius-sm;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .row__heading {
    min-width: 0;
  }

  .row__name {
    font-family: $font-display;
    font-weight: $fw-semibold;
    font-size: $fs-md;
    color: $text;
    letter-spacing: $ls-tight;
    overflow-wrap: anywhere;
  }

  .row__meta {
    font-size: $fs-xs;
    color: $muted;
    margin-top: 2px;
  }

  .row__services {
    min-width: 0;
  }

  .row__services-label {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    font-size: $fs-xs;
    font-weight: $fw-medium;
    color: $muted;
    text-transform: uppercase;
    letter-spacing: $ls-wide;
  }

  .row__services-empty {
    font-size: $fs-sm;
    color: $muted;
    margin-top: $space-2;
  }

  .row__tags {
    list-style: none;
    margin: $space-2 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: $space-2;
  }

  .row__tag {
    font-size: $fs-xs;
    font-weight: $fw-medium;
    padding: 4px 10px;
    border-radius: $radius-pill;
    background: $plum-soft;
    color: $plum;
    border: 1px solid $plum-soft;
  }

  .row__actions {
    display: inline-flex;
    align-items: center;
    gap: $space-2;
    justify-content: flex-end;
  }

  .row__action {
    background: transparent;
    border: 1px solid $border;
    color: $muted;
    width: 36px;
    height: 36px;
    border-radius: $radius-sm;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);

    &:hover {
      color: $plum;
      border-color: color.adjust($border, $lightness: -10%);
      background: $ivory;
    }

    &:focus-visible {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }
  }

  // --- Panel de error -------------------------------------------------------

  .panel-error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: $space-4;
    padding: $space-5;
    background: $surface;
    border: 1px solid $border;
    border-left: 3px solid $danger;
    border-radius: $radius-md;
  }

  .panel-error__text {
    font-size: $fs-sm;
    color: $danger;
    line-height: $lh-relaxed;
  }

  // --- Asociación ----------------------------------------------------------

  .link {
    background: $surface;
    border: 1px solid $border;
    border-radius: $radius-lg;
    padding: $space-5;
    display: flex;
    flex-direction: column;
    gap: $space-5;
  }

  .link__picker {
    max-width: 420px;
  }

  .link__body {
    display: flex;
    flex-direction: column;
    gap: $space-4;
  }

  .link__empty {
    font-size: $fs-sm;
    color: $muted;
    line-height: $lh-relaxed;
    background: $ivory;
    border: 1px dashed $border;
    border-radius: $radius-md;
    padding: $space-4;
  }

  .link__fieldset {
    border: 0;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-3;
  }

  .link__legend {
    font-size: $fs-sm;
    font-weight: $fw-medium;
    color: $text;
    padding: 0;
  }

  .link__list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: $space-2;
  }

  .check {
    display: flex;
    align-items: center;
    gap: $space-3;
    min-height: var(--touch-target);
    padding: $space-3 $space-4;
    border: 1px solid $border;
    border-radius: $radius-md;
    background: $surface;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);

    &:hover {
      background: $ivory;
      border-color: color.adjust($border, $lightness: -8%);
    }

    &:has(.check__input:focus-visible) {
      outline: 2px solid $plum;
      outline-offset: 2px;
    }

    &.is-checked {
      background: $plum-soft;
      border-color: color.adjust($plum-soft, $lightness: -8%);
    }
  }

  .check__input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    margin: 0;
    pointer-events: none;
  }

  .check__box {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    border: 1px solid color.adjust($border, $lightness: -18%);
    border-radius: $radius-xs;
    background: $surface;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);

    &::after {
      content: '';
      width: 10px;
      height: 6px;
      border-left: 2px solid $white;
      border-bottom: 2px solid $white;
      transform: rotate(-45deg) scale(0);
      transition: transform var(--dur-fast) var(--ease-out);
    }
  }

  .is-checked .check__box {
    background: $plum;
    border-color: $plum;

    &::after {
      transform: rotate(-45deg) scale(1);
    }
  }

  .check__text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .check__name {
    font-size: $fs-base;
    font-weight: $fw-medium;
    color: $text;
    overflow-wrap: anywhere;
  }

  .check__hint {
    font-size: $fs-xs;
    color: $muted;
  }

  .link__error {
    font-size: $fs-xs;
    color: $danger;
  }

  .link__actions {
    display: flex;
    justify-content: flex-end;
  }

  // --- Formulario del modal ------------------------------------------------

  .form {
    display: flex;
    flex-direction: column;
    gap: $space-5;
  }

  .form__error {
    font-size: $fs-sm;
    color: $danger;
    line-height: $lh-relaxed;
  }

  .form__actions {
    display: flex;
    gap: $space-3;
    justify-content: flex-end;
    margin-top: $space-1;
  }

  // Objetivo táctil de 44px en móvil: el icono mantiene su tamaño visual
  // pero el área que se puede pulsar crece.
  @media (max-width: #{$bp-lg - 1px}) {
    .row__action {
      width: $touch-target;
      height: $touch-target;
    }
  }
</style>
