/**
 * HU-11 — Recursos físicos de capacidad limitada.
 *
 * Un recurso es un elemento físico del salón (1 equipo portátil, 2 cabinas,
 * 3 spoilers…) que se puede asociar a uno o varios servicios. La cantidad
 * (`totalQuantity`) es el inventario disponible: nunca puede ser 0 ni negativa.
 */
export interface PhysicalResource {
  id: string;
  name: string;
  /** Inventario disponible. El backend exige un entero mayor a cero. */
  totalQuantity: number;
  createdAt?: string;
  updatedAt?: string;
}

export type PhysicalResourceInput = {
  name: string;
  totalQuantity: number;
};
