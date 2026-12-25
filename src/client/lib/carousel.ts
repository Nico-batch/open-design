import { api } from "../api";
import type { Carousel, CarouselEvent } from "../types";
import { isOutsideCarousel } from "./event-fields";

/**
 * Lectura compartida del carrusel.
 *
 * Al abrir uno nuevo se montan todas sus páginas a la vez y cada una necesita el registro
 * entero. Sin compartir la petición serían diez iguales contra Twenty en el mismo segundo, de
 * un cupo de 100 por minuto que es también el de n8n. Además así todas pintan **la misma**
 * selección, aunque alguien esté añadiendo eventos en ese momento.
 */
const SHARED_MS = 60_000;
let shared: { id: string; at: number; promise: Promise<Carousel> } | null = null;

export function readCarousel(id: string, opts: { fresh?: boolean } = {}): Promise<Carousel> {
  if (!opts.fresh && shared?.id === id && Date.now() - shared.at < SHARED_MS) return shared.promise;
  const promise = api<Carousel>("GET", `/api/twenty/carrusel/${id}`);
  const entry = { id, at: Date.now(), promise };
  shared = entry;
  // Un fallo no se comparte: el siguiente intento tiene que volver a preguntar.
  promise.catch(() => {
    if (shared === entry) shared = null;
  });
  return promise;
}

/** Lo que conviene mirar de un evento antes de publicar. No impide nada: solo avisa. */
export function eventWarnings(event: CarouselEvent, carousel: Carousel): string[] {
  const warnings: string[] = [];
  if (!event.tieneImagen) warnings.push("sin imagen");
  if (!event.publicado) warnings.push("sin publicar en la web");
  if (!event.fields.fechaDeInicio) warnings.push("sin fecha");
  else if (isOutsideCarousel(event.fields, carousel.desde, carousel.hasta)) {
    warnings.push("fuera de las fechas del carrusel");
  }
  return warnings;
}
