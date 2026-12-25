import type { Carrusel, EventoDeCarrusel } from "./fuentes/index.js";

/**
 * Qué va en cada lámina de un carrusel.
 *
 * Vive en el servidor y no en el cliente porque aquí hace falta saber **cuántas** páginas
 * crear, y allí **qué** pintar en cada una: con la regla en los dos lados, el día que se
 * separasen sobraría una lámina en blanco. El cliente recibe las láminas ya repartidas.
 */

export const EVENTOS_POR_LAMINA = 2;

/** Dos por lámina, más portada y cierre, son 10 láminas. Meta admite 20, pero nadie llega. */
export const MAX_EVENTOS = 16;

export type Lamina =
  | { tipo: "portada"; carteles: string[] }
  | { tipo: "eventos"; eventos: EventoDeCarrusel[] }
  | { tipo: "cierre" };

export interface CarruselMontado extends Carrusel {
  laminas: Lamina[];
  /** Los que no han cabido, para que el panel lo diga. */
  sobrantes: number;
}

/**
 * Cronológico, contando lo que ya había empezado como si empezara el primer día: una
 * exposición abierta en octubre no va «antes» que el concierto del lunes, está en cartel.
 *
 * `desde` es un día («2026-12-28») y la fecha del evento un instante en UTC; comparados como
 * cadenas, todo lo anterior a ese día queda por debajo, que es justo lo que se busca.
 */
function ordenar(eventos: EventoDeCarrusel[], desde: string | null): EventoDeCarrusel[] {
  const inicio = (e: EventoDeCarrusel) => {
    const f = String(e.fields.fechaDeInicio ?? "9999");
    return desde && f < desde ? desde : f;
  };
  const fin = (e: EventoDeCarrusel) => String(e.fields.fechaDeFin ?? e.fields.fechaDeInicio ?? "");
  // El id al final para que dos eventos idénticos no cambien de sitio entre una lectura y otra:
  // cada lámina se pinta con su propia petición y tienen que coincidir todas en el reparto.
  const clave = (e: EventoDeCarrusel) => [inicio(e), fin(e), e.id].join("|");
  return [...eventos].sort((a, b) => (clave(a) < clave(b) ? -1 : 1));
}

export function montarCarrusel(carrusel: Carrusel): CarruselMontado {
  const ordenados = ordenar(carrusel.eventos, carrusel.desde);
  const eventos = ordenados.slice(0, MAX_EVENTOS);

  const laminas: Lamina[] = [
    {
      tipo: "portada",
      // Sin patrocinados: su cartel en la portada sería publicidad sin la etiqueta que exige la
      // LSSI, y ahí no hay sitio para ponerla. En su lámina sí la llevan.
      carteles: eventos
        .filter((e) => e.tieneImagen && e.fields.patrocinado !== true)
        .slice(0, 3)
        .map((e) => e.id),
    },
  ];
  for (let i = 0; i < eventos.length; i += EVENTOS_POR_LAMINA) {
    laminas.push({ tipo: "eventos", eventos: eventos.slice(i, i + EVENTOS_POR_LAMINA) });
  }
  laminas.push({ tipo: "cierre" });

  return { ...carrusel, eventos, laminas, sobrantes: ordenados.length - eventos.length };
}

/** Cómo se llama cada página en la barra de abajo. */
export function tituloDeLamina(lamina: Lamina, indice: number): string {
  if (lamina.tipo === "portada") return "Portada";
  if (lamina.tipo === "cierre") return "Cierre";
  return `Eventos ${indice}`;
}
