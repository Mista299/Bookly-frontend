export interface AgendaBlock {
  id: string;
  professionalId: string;
  startTime: string; // ISO 8601 LocalDateTime (sin offset)
  endTime: string;
  reason: string | null;
  createdAt: string;
}

export interface AgendaBlockInput {
  startTime: string; // ISO 8601 LocalDateTime yyyy-MM-ddTHH:mm:ss
  endTime: string;
  reason?: string;
}
