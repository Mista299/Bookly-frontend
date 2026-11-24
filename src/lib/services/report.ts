import { apiFetch } from './api';
import type { GeneralReport, OccupancyReport, ReportPeriod } from '$lib/types/report';

/**
 * Servicio de reportes administrativos.
 *
 * - HU-15: `GET /reportes/ocupacion` → ocupación de las agendas.
 * - HU-16: `GET /reportes/general` → uso general de la plataforma.
 *
 * En ambos casos el parámetro `periodo` es opcional: si se omite, el
 * backend responde con el mes (MES).
 */
export const reportService = {
  occupancy(period?: ReportPeriod): Promise<OccupancyReport> {
    const query = period ? `?periodo=${encodeURIComponent(period)}` : '';
    return apiFetch<OccupancyReport>(`/reportes/ocupacion${query}`);
  },

  /**
   * Reporte general de uso de la plataforma (HU-16).
   *
   * A diferencia del endpoint de ocupación, este exige la autoridad
   * `REPORT_MFA_VERIFIED`: si el administrador entra sin haber completado el
   * segundo factor, el backend responde 403 y la pantalla debe explicar la
   * situación con calma en lugar de mostrar un error genérico.
   */
  general(period?: ReportPeriod): Promise<GeneralReport> {
    const query = period ? `?periodo=${encodeURIComponent(period)}` : '';
    return apiFetch<GeneralReport>(`/reportes/general${query}`);
  }
};
