export interface Design {
  id: string;
  name: string;
  canvas_json: string;
  width: number;
  height: number;
  thumbnail_url: string | null;
  twenty_record_id: string | null;
  /** "news" | "event" | "carrusel" — null en diseños creados antes del soporte multi-objeto (= news).
   *  Se normaliza con coerceTwentyObjectType (lib/twenty.ts) antes de usarlo. */
  twenty_object_type: string | null;
  /** "post" | "story" — qué pieza del registro es este borrador. Lo declara el enlace de la
   *  ficha de Twenty (`?format=`) y decide a qué campo del CRM va la imagen exportada. Null
   *  en diseños creados antes de la distinción (= post); se normaliza con
   *  coercePublicationFormat (lib/twenty.ts) antes de usarlo. */
  publication_format: string | null;
  created_at: string;
  updated_at: string;
}

/** Datos por defecto que el editor precarga de un registro de Twenty (News o Events):
 *  el título y la imagen de origen, esta última siempre vía nuestro propio proxy. */
export interface TwentyRecord {
  id: string;
  title: string | null;
  imageUrl: string | null;
  /**
   * Campos publicables del registro, distintos por objeto: `NewsFields` para una noticia y
   * `EventFields` para un evento. Quien los lee ya ha discriminado por `objectType` antes
   * (así se eligió la ruta de la que vienen), así que ahí se estrecha el tipo con un `as` —
   * una comprobación en runtime no añadiría nada que no supiéramos ya.
   */
  fields: EventFields | NewsFields | null;
}

/** Lo único que la plantilla de noticias necesita del CRM además del titular. */
export interface NewsFields {
  /** Uno de los cuatro valores del enum de sección; ver SECTION_LABELS en lib/news-fields.ts.
   *  Puede ser null: hay noticias sin categoría asignada. */
  categoria: string | null;
}

/**
 * Campos de un evento tal como los deja el servidor: ya normalizados, con las cadenas
 * vacías de Twenty convertidas a null (ver `blankToNull` en src/server/fuentes/twenty.ts),
 * así que
 * aquí "no hay dato" es siempre `null` y nunca `""`.
 */
export interface EventFields {
  /** Subtítulo escrito a mano en el CRM. Manda sobre cualquier otra fuente. */
  subtitulo: string | null;
  /** ISO 8601 en UTC — hay que formatearlo en Europe/Madrid (ver lib/event-fields.ts). */
  fechaDeInicio: string | null;
  fechaDeFin: string | null;
  todoElDia: boolean;
  municipio: string | null;
  direccion: string | null;
  /** "GRATIS" | "DE_PAGO" */
  precio: string | null;
  /** Uno de los 15 valores del enum de categoría; ver CATEGORY_LABELS. */
  categoria: string | null;
  destacado: boolean;
  patrocinado: boolean;
}

export interface Page {
  id: string;
  design_id: string;
  title: string;
  canvas_json: string;
  sort_order: number;
  /** Qué lámina del carrusel es (0 = portada); null si no la generó la plantilla. */
  lamina: number | null;
  created_at: string;
}

/** Un evento elegido para un carrusel. Espejo de `EventoDeCarrusel` en src/server/fuentes. */
export interface CarouselEvent {
  id: string;
  title: string | null;
  tieneImagen: boolean;
  /** Su ficha está publicada en la web: es a donde manda el «Link en bio». */
  publicado: boolean;
  fields: EventFields;
}

export type CarouselSlide =
  | { tipo: "portada"; carteles: string[] }
  | { tipo: "eventos"; eventos: CarouselEvent[] }
  | { tipo: "cierre" };

/** Un carrusel ya repartido en láminas por el servidor (src/server/carrusel.ts). */
export interface Carousel {
  id: string;
  title: string | null;
  tipo: "SEMANA" | "FINDE";
  /** Días sueltos («2026-12-28»), incluidos los dos. */
  desde: string | null;
  hasta: string | null;
  eventos: CarouselEvent[];
  laminas: CarouselSlide[];
  /** Cuántos eventos elegidos no han cabido. */
  sobrantes: number;
}

export interface DesignWithPages extends Design {
  pages: Page[];
}

export interface Template {
  id: string;
  name: string;
  category: string;
  canvas_json: string;
  width: number;
  height: number;
  thumbnail_url: string | null;
  sort_order: number;
}
