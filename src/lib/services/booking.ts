import { apiFetch } from './api';
import type { Booking, CreateBookingRequest, CancelBookingRequest } from '$lib/types/booking';
import type { BookingHistoryPage, BookingHistoryParams } from '$lib/types/history';
import { formatApiError, isApiError } from './errors';

/**
 * Motivo por el que el backend rechazó la reserva.
 *
 * - `slotTaken`: el horario ya está ocupado. El backend lo reporta como
 *   `SLOT_OCUPADO` (y antes como `BOOKING_CONFLICT`, que se conserva por
 *   compatibilidad).
 * - `resourceUnavailable`: el servicio necesita un recurso físico y no queda
 *   ninguno libre en esa franja (HU-12, RESOURCE_UNAVAILABLE). No es culpa del
 *   cliente: el sistema de reservas no descuenta el inventario al mostrar la
 *   disponibilidad, así que el bloqueo se descubre al confirmar.
 * - `other`: cualquier otro error.
 */
export type BookingRejection =
  | { kind: 'slotTaken'; message: string }
  | { kind: 'resourceUnavailable'; message: string }
  | { kind: 'other'; message: string };

/** Códigos de error del backend que significan "el horario ya está ocupado". */
const SLOT_TAKEN_CODES = new Set(['BOOKING_CONFLICT', 'SLOT_OCUPADO']);

/** Mensajes en lenguaje claro para el cliente final. */
export const BOOKING_REJECTION_MESSAGES = {
  slotTaken: 'Ese horario ya no está disponible, elige otro.',
  resourceUnavailable:
    'Ese horario ya no tiene el equipo disponible. Elige otra franja para este servicio.',
  other: 'No se pudo confirmar la reserva.'
} as const;

/**
 * Traduce el error de la API a un motivo de rechazo accionable, para que la UI
 * pueda distinguir el conflicto de horario del bloqueo de recurso físico
 * (HU-12) y responder en consecuencia.
 */
export function classifyBookingRejection(err: unknown): BookingRejection {
  const code = isApiError(err) ? err.errorCode : undefined;
  if (code && SLOT_TAKEN_CODES.has(code)) {
    return { kind: 'slotTaken', message: BOOKING_REJECTION_MESSAGES.slotTaken };
  }
  if (code === 'RESOURCE_UNAVAILABLE') {
    return { kind: 'resourceUnavailable', message: BOOKING_REJECTION_MESSAGES.resourceUnavailable };
  }
  return {
    kind: 'other',
    message: formatApiError(err, BOOKING_REJECTION_MESSAGES.other)
  };
}

export const bookingService = {
  listForCustomer(customerId: string): Promise<Booking[]> {
    return apiFetch<Booking[]>(`/reservas/cliente/${customerId}`, { silent401: false });
  },

  listForProfessional(professionalId: string): Promise<Booking[]> {
    return apiFetch<Booking[]>(`/reservas/profesional/${professionalId}`);
  },

  async create(input: CreateBookingRequest): Promise<Booking> {
    // El contrato de errores no cambia: se sigue lanzando el ApiError original.
    // Quien llama usa `classifyBookingRejection` para diferenciar el conflicto
    // de horario del bloqueo de recurso físico (HU-12).
    return apiFetch<Booking>('/reservas', { method: 'POST', json: input });
  },

  cancel(bookingId: string, body: CancelBookingRequest = {}): Promise<{ bookingId: string; status: string; cancelledAt: string; cancellationReason: string | null }> {
    return apiFetch(`/reservas/${bookingId}/cancelacion`, { method: 'PATCH', json: body });
  },

  history(params: BookingHistoryParams = {}): Promise<BookingHistoryPage> {
    const q = new URLSearchParams();
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    if (params.status) q.set('status', params.status);
    if (params.page !== undefined) q.set('page', String(params.page));
    if (params.size !== undefined) q.set('size', String(params.size));
    if (params.order !== undefined) q.set('order', params.order);
    const query = q.toString();
    return apiFetch<BookingHistoryPage>(`/reservas/cliente/historial${query ? `?${query}` : ''}`);
  }
};
