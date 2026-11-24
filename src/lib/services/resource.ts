import { apiFetch } from './api';
import type { PhysicalResource, PhysicalResourceInput } from '$lib/types/resource';

/**
 * HU-11 — Recursos físicos y sus asociaciones con servicios.
 *
 * Endpoints (solo ADMIN):
 *   GET    /recursos
 *   GET    /recursos/{id}
 *   POST   /recursos
 *   PUT    /recursos/{id}
 *   GET    /recursos/asignaciones/servicios/{serviceId}
 *   POST   /recursos/asignaciones/servicios/{serviceId}/recursos/{resourceId}
 *   DELETE /recursos/asignaciones/servicios/{serviceId}/recursos/{resourceId}
 */
export const resourceService = {
  list(): Promise<PhysicalResource[]> {
    return apiFetch<PhysicalResource[]>('/recursos');
  },

  get(id: string): Promise<PhysicalResource> {
    return apiFetch<PhysicalResource>(`/recursos/${id}`);
  },

  create(input: PhysicalResourceInput): Promise<PhysicalResource> {
    return apiFetch<PhysicalResource>('/recursos', {
      method: 'POST',
      json: input
    });
  },

  update(id: string, input: PhysicalResourceInput): Promise<PhysicalResource> {
    return apiFetch<PhysicalResource>(`/recursos/${id}`, {
      method: 'PUT',
      json: input
    });
  },

  /** UUIDs de los recursos asignados al servicio indicado. */
  listForService(serviceId: string): Promise<string[]> {
    return apiFetch<string[]>(`/recursos/asignaciones/servicios/${serviceId}`);
  },

  assignToService(serviceId: string, resourceId: string): Promise<void> {
    return apiFetch<void>(
      `/recursos/asignaciones/servicios/${serviceId}/recursos/${resourceId}`,
      { method: 'POST' }
    );
  },

  removeFromService(serviceId: string, resourceId: string): Promise<void> {
    return apiFetch<void>(
      `/recursos/asignaciones/servicios/${serviceId}/recursos/${resourceId}`,
      { method: 'DELETE' }
    );
  }
};
