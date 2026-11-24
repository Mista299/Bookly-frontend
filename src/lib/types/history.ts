import type { Booking, BookingStatus } from '$lib/types/booking';

export type HistoryOrder = 'asc' | 'desc';

export interface BookingHistoryParams {
  from?: string; // ISO 8601 LocalDateTime yyyy-MM-ddTHH:mm:ss
  to?: string;
  status?: BookingStatus;
  page?: number;
  size?: number;
  order?: HistoryOrder;
}

export interface BookingHistoryPage {
  content: Booking[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
  message: string | null;
}
