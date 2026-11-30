import { apiFetch } from './api';
import { serviceService } from './service';
import { formatApiError, isApiError } from './errors';
import type {
  Booking,
  BookingHistoryPage,
  BookingNotifications,
  BookingStatus,
  CancelBookingResult,
  ProfessionalAgenda
} from '$lib/types/booking';

/**
 * Motivo por el que el backend rechazó la reserva.
 *
 * - `slotTaken`: el horario ya está ocupado. El backend lo reporta como
 *   `SLOT_OCUPADO` (antes `BOOKING_CONFLICT`, que se conserva por
 *   compatibilidad con despliegues viejos).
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

const SLOT_TAKEN_CODES = new Set(['BOOKING_CONFLICT', 'SLOT_OCUPADO']);

export const BOOKING_REJECTION_MESSAGES = {
  slotTaken: 'Ese horario ya no está disponible, elige otro.',
  resourceUnavailable:
    'Ese horario ya no tiene el equipo disponible. Elige otra franja para este servicio.',
  other: 'No se pudo confirmar la reserva.'
} as const;

/** Traduce el error de la API a un motivo de rechazo accionable. */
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

// El catálogo es público y pequeño; cachear por id evita pedirlo de nuevo en cada recarga.
const serviceNameCache = new Map<string, string>();

async function withServiceNames(bookings: Booking[]): Promise<Booking[]> {
  const missing = [
    ...new Set(bookings.filter((b) => !b.serviceName).map((b) => b.serviceId))
  ].filter((id) => !serviceNameCache.has(id));
  await Promise.all(
    missing.map(async (id) => {
      try {
        const service = await serviceService.get(id);
        serviceNameCache.set(id, service.name);
      } catch {
        serviceNameCache.set(id, 'Servicio');
      }
    })
  );
  return bookings.map((b) => ({
    ...b,
    serviceName: b.serviceName ?? serviceNameCache.get(b.serviceId) ?? 'Servicio'
  }));
}

export interface CreateBookingInput {
  professionalId: string;
  serviceId: string;
  startTime: string; // ISO sin zona, ej. 2026-10-20T10:00:00
  endTime: string;
}

export interface HistoryQuery {
  from?: string; // ISO sin zona
  to?: string;
  status?: BookingStatus;
  page?: number;
  size?: number;
  order?: 'asc' | 'desc';
}

export const bookingService = {
  // HU-13: el cliente sale del token, no se envía su id.
  async history(query: HistoryQuery = {}): Promise<BookingHistoryPage> {
    const params = new URLSearchParams();
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    if (query.status) params.set('status', query.status);
    params.set('page', String(query.page ?? 0));
    params.set('size', String(query.size ?? 10));
    params.set('order', query.order ?? 'desc');
    const result = await apiFetch<BookingHistoryPage>(`/reservas/cliente/historial?${params.toString()}`);
    return { ...result, content: await withServiceNames(result.content) };
  },

  // HU-14: agenda del profesional autenticado entre dos fechas (máximo 31 días, sin canceladas).
  professionalAgenda(from: string, to: string): Promise<ProfessionalAgenda> {
    const params = new URLSearchParams({ from, to });
    return apiFetch<ProfessionalAgenda>(`/reservas/profesional/agenda?${params.toString()}`);
  },

  async listByProfessional(professionalId: string): Promise<Booking[]> {
    const bookings = await apiFetch<Booking[]>(`/reservas/profesional/${professionalId}`);
    return withServiceNames(bookings);
  },

  async listByCustomer(customerId: string): Promise<Booking[]> {
    const bookings = await apiFetch<Booking[]>(`/reservas/cliente/${customerId}`);
    return withServiceNames(bookings);
  },

  create(input: CreateBookingInput): Promise<Booking> {
    return apiFetch<Booking>('/reservas', {
      method: 'POST',
      json: input
    });
  },

  // HU-09: el backend rechaza cancelaciones con menos de la antelación mínima configurada.
  cancel(bookingId: string, reason?: string): Promise<CancelBookingResult> {
    return apiFetch<CancelBookingResult>(`/reservas/${bookingId}/cancelacion`, {
      method: 'PATCH',
      json: reason ? { reason } : {}
    });
  },

  // HU-10: registro de correos de la reserva (confirmación, cancelación).
  notifications(bookingId: string): Promise<BookingNotifications> {
    return apiFetch<BookingNotifications>(`/reservas/${bookingId}/notificaciones`);
  }
};
