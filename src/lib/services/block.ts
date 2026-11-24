import { apiFetch } from './api';
import type { AgendaBlock, AgendaBlockInput } from '$lib/types/block';

export const blockService = {
  list(professionalId: string): Promise<AgendaBlock[]> {
    return apiFetch<AgendaBlock[]>(`/horarios/${professionalId}/bloqueos`);
  },

  create(professionalId: string, input: AgendaBlockInput): Promise<AgendaBlock> {
    return apiFetch<AgendaBlock>(`/horarios/${professionalId}/bloqueos`, {
      method: 'POST',
      json: input
    });
  },

  remove(professionalId: string, blockId: string): Promise<void> {
    return apiFetch<void>(`/horarios/${professionalId}/bloqueos/${blockId}`, {
      method: 'DELETE'
    });
  }
};
