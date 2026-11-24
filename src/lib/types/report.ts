import type { DayOfWeek } from '$lib/types/schedule';

export type ReportPeriod = 'SEMANA' | 'MES';

export interface DayOccupancy {
  dayOfWeek: DayOfWeek;
  bookedMinutes: number;
  capacityMinutes: number; // 0 cuando el dia no tiene horario
  occupancyPercent: number;
}

export interface ProfessionalOccupancy {
  professionalId: string;
  professionalName: string | null;
  bookedMinutes: number;
  capacityMinutes: number;
  occupancyPercent: number;
}

export interface OccupancyReport {
  period: ReportPeriod;
  from: string;
  to: string;
  overallOccupancyPercent: number;
  byDayOfWeek: DayOccupancy[];
  byProfessional: ProfessionalOccupancy[];
}

/**
 * Uso de un recurso físico (HU-16).
 *
 * `totalQuantity` es el inventario disponible del recurso y
 * `bookingsUsingResource` cuántas reservas lo usaron en el periodo.
 */
export interface GeneralReportResourceUsage {
  resourceId: string;
  resourceName: string;
  totalQuantity: number;
  bookingsUsingResource: number;
}

/**
 * Reporte general de uso de la plataforma (HU-16).
 *
 * Notas del contrato con el backend:
 * - `recognizedRevenue` llega como número JSON (BigDecimal serializado), en
 *   pesos. Puede venir con decimales (3835.00) o ser 0.
 * - `averageCancellationsPerDay` llega como `double` (0.06666666666666667):
 *   la pantalla lo redondea a dos decimales, nunca se muestra en crudo.
 * - `resourceUsage` puede venir vacío (aún no hay recursos asignados a
 *   servicios). Es un estado válido, no un error.
 * - `message` lo rellena el backend cuando el periodo no tiene reservas.
 */
export interface GeneralReport {
  period: ReportPeriod;
  from: string;
  to: string;
  totalReservations: number;
  cancelledReservations: number;
  averageCancellationsPerDay: number;
  recognizedRevenue: number;
  resourceUsage: GeneralReportResourceUsage[];
  message: string | null;
}
