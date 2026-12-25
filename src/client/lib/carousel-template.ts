import * as fabric from "fabric";
import type { Carousel, CarouselEvent } from "../types";
import { downscaleOversizedSource } from "./background";
// Solo por su orden de evaluación: `effects.ts` asigna los `customProperties` de Rect con un
// literal, y si corriera después de este módulo borraría la marca que se registra abajo.
import "./effects";
import { formatCarouselEventDate, formatCarouselRange, titleFromName } from "./event-fields";
import { containsEmoji, ensureFontLoaded, EMOJI_FONT_FAMILY } from "./fonts";
import { BRAND } from "./palette";

/**
 * Las láminas de un carrusel de eventos: portada, dos eventos por lámina y cierre.
 *
 * Fondo azul noche liso, sin foto: con dos carteles por lámina, cualquier imagen detrás
 * compite con ellos. Y sin foto no hacen falta ni velo ni sombras de texto.
 *
 * El servidor decide **qué** va en cada lámina (`src/server/carrusel.ts`); aquí solo se decide
 * dónde se pone. Al rehacer se crean páginas nuevas, así que esto siempre compone en blanco.
 */

// La marca hace dos cosas: `logo.ts` sabe por ella dónde va el logo, y `background.ts` no
// confunde un cartel con el fondo. Clase por clase, por lo que se cuenta en `event-template.ts`.
for (const klass of [fabric.Textbox, fabric.Rect, fabric.FabricImage] as unknown as Array<{
  customProperties?: string[];
}>) {
  klass.customProperties = [...(klass.customProperties ?? []), "_crRole"];
}

const { navy: NAVY, amber: AMBER, cream: CREAM } = BRAND;
const CREAM_MUTED = "rgba(251,247,240,0.78)";
const RULE = "rgba(251,247,240,0.22)";

/** Todas las medidas de abajo son píxeles de una página de 1080×1350, la única que hay. */
const PAGE = { width: 1080, height: 1350 };
const MARGIN = 64;
/** Por debajo de la cabecera y del logo (48 + 96 px, ver `logo.ts`). */
const CONTENT_TOP = 184;
const CONTENT_BOTTOM = PAGE.height - 56;

const HEADLINE = { SEMANA: "Planes de la semana", FINDE: "Planes del finde" } as const;
/** El mismo titular con el corte puesto a mano: solo se deja «Planes de la / semana». */
const COVER_HEADLINE = { SEMANA: "Planes de\nla semana", FINDE: "Planes\ndel finde" } as const;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function mark<T extends fabric.FabricObject>(obj: T): T {
  (obj as any)._crRole = "slide";
  return obj;
}

function text(
  content: string,
  opts: {
    left: number;
    width: number;
    size: number;
    weight: string;
    fill: string;
    family?: string;
    align?: "left" | "center";
    lineHeight?: number;
    charSpacing?: number;
  }
): fabric.Textbox {
  return mark(
    new fabric.Textbox(content, {
      left: opts.left,
      top: 0,
      width: opts.width,
      fontSize: opts.size,
      fontFamily: opts.family ?? "Montserrat",
      fontWeight: opts.weight,
      fill: opts.fill,
      textAlign: opts.align ?? "left",
      lineHeight: opts.lineHeight ?? 1.15,
      charSpacing: opts.charSpacing ?? 0,
      editable: true,
    })
  );
}

/**
 * Encoge el texto hasta que quepa en `maxLines` y, si ni así, lo corta por palabras con puntos
 * suspensivos. Un título cortado se ve y se retoca; uno que se mete en el evento de abajo
 * estropea los dos.
 *
 * `width` se pasa y se vuelve a fijar en cada vuelta porque `Textbox` **se ensancha solo**
 * cuando una palabra no cabe, ya desde el constructor: un hashtag largo se salía de la página
 * y para Fabric medía lo correcto.
 */
function fitText(box: fabric.Textbox, width: number, maxLines: number, minScale: number): void {
  const floor = box.fontSize * minScale;
  const measure = () => {
    box.set({ width });
    box.initDimensions();
  };
  const tooWide = () => box.width > width + 1;

  measure();
  while ((tooWide() || box.textLines.length > maxLines) && box.fontSize - 1 >= floor) {
    box.set({ fontSize: box.fontSize - 1 });
    measure();
  }
  if (tooWide()) {
    box.set({ splitByGrapheme: true });
    measure();
  }
  let words = (box.text ?? "").split(" ");
  while (box.textLines.length > maxLines && words.length > 1) {
    words = words.slice(0, -1);
    box.set({ text: `${words.join(" ").replace(/[\s,.;:·–—-]+$/, "")}…` });
    measure();
  }
}

// ── Bloques apilados ────────────────────────────────────────────────

interface Block {
  obj: fabric.Textbox;
  /** Hueco por encima; el del primero no cuenta. */
  gap: number;
  /** Las etiquetas llevan un rectángulo detrás, hermano y no grupo (ver `event-template.ts`). */
  pill?: fabric.Rect;
}

const PILL_PAD = { x: 22, y: 11 };

function pill(
  label: string,
  left: number,
  width: number,
  gap: number,
  colors: { fill: string; ink: string; stroke?: string },
  size = 24
): Block {
  const obj = text(label, {
    left,
    width,
    size,
    weight: "800",
    fill: colors.ink,
    charSpacing: 80,
  });
  const back = mark(
    new fabric.Rect({
      fill: colors.fill,
      stroke: colors.stroke ?? null,
      strokeWidth: colors.stroke ? 3 : 0,
    })
  );
  return { obj, gap, pill: back };
}

const FREE = { fill: AMBER, ink: NAVY };
// Los colores de la etiqueta de la web (`../DESIGN.md`): opaca y distinta de «Gratis», que es
// un dato del evento mientras que esta es la advertencia de que es publicidad.
const SPONSORED = { fill: NAVY, ink: "#ffffff", stroke: AMBER };

const blockHeight = (b: Block) => b.obj.height + (b.pill ? PILL_PAD.y * 2 : 0);
const stackHeight = (blocks: Block[]) =>
  blocks.reduce((sum, b, i) => sum + (i ? b.gap : 0) + blockHeight(b), 0);

/** Coloca los bloques uno debajo de otro y los añade al lienzo. */
function placeStack(canvas: fabric.Canvas, blocks: Block[], top: number): void {
  let y = top;
  blocks.forEach((b, i) => {
    if (i) y += b.gap;
    if (b.pill) {
      const lineWidth = b.obj.getLineWidth(0);
      const pillWidth = lineWidth + PILL_PAD.x * 2;
      const pillHeight = blockHeight(b);
      const centered = b.obj.textAlign === "center";
      const pillLeft = centered ? b.obj.left + (b.obj.width - pillWidth) / 2 : b.obj.left;
      const stroke = b.pill.strokeWidth;
      b.pill.set({
        left: pillLeft,
        top: y,
        width: pillWidth - stroke,
        height: pillHeight - stroke,
        rx: pillHeight / 2,
        ry: pillHeight / 2,
      });
      // La caja del texto se ciñe a la palabra: si midiera toda la columna, pinchar en vacío a
      // la derecha de la etiqueta seleccionaría la etiqueta.
      b.obj.set({ left: pillLeft + PILL_PAD.x, top: y + PILL_PAD.y, width: lineWidth + 2 });
      canvas.add(b.pill);
      b.pill.setCoords();
    } else {
      b.obj.set({ top: y });
    }
    canvas.add(b.obj);
    b.obj.setCoords();
    y += blockHeight(b);
  });
}

// ── Carteles ────────────────────────────────────────────────────────

async function loadPoster(eventId: string, name: string | null): Promise<fabric.FabricImage> {
  try {
    const img = await fabric.FabricImage.fromURL(`/api/twenty/event/${eventId}/image`);
    if (!img.width || !img.height) throw new Error("imagen vacía");
    downscaleOversizedSource(img);
    return mark(img);
  } catch {
    // Se dice de quién es: componer sin el cartel dejaría un hueco que parece intencionado.
    throw new Error(`No se pudo cargar el cartel de «${name ?? eventId}»`);
  }
}

/** El cartel entero y centrado en su hueco: suele llevar impresos el nombre y la fecha, así que
 *  recortarlo se los come. */
function fitInside(img: fabric.FabricImage, box: Box): void {
  const scale = Math.min(box.width / img.width, box.height / img.height);
  img.set({
    scaleX: scale,
    scaleY: scale,
    left: box.left + (box.width - img.width * scale) / 2,
    top: box.top + (box.height - img.height * scale) / 2,
  });
  img.setCoords();
}

// ── Láminas ─────────────────────────────────────────────────────────

function eventBlocks(
  event: CarouselEvent,
  carousel: Carousel,
  column: { left: number; width: number },
  maxHeight: number,
  sizes: { title: number; titleLines: number; date: number; place: number }
): Block[] {
  const { left, width } = column;
  const blocks: Block[] = [];
  const { fields } = event;

  if (fields.patrocinado) blocks.push(pill("PATROCINADO", left, width, 0, SPONSORED));

  const date = formatCarouselEventDate(fields, carousel.desde);
  if (date) {
    // Espacios duros en la hora: si la línea parte, que baje «· 17:30 h» entera y no la «h».
    const obj = text(date.replace(/ · (\S+) h$/, " ·\u00a0$1\u00a0h"), {
      left,
      width,
      size: sizes.date,
      weight: "700",
      fill: AMBER,
    });
    fitText(obj, width, 1, 0.84);
    blocks.push({ obj, gap: 22 });
  }

  const title = text(titleFromName(event.title ?? "Sin título"), {
    left,
    width,
    size: sizes.title,
    weight: "800",
    fill: CREAM,
    lineHeight: 1.06,
    charSpacing: -10,
  });
  fitText(title, width, sizes.titleLines, 0.7);
  blocks.push({ obj: title, gap: 14 });

  // El municipio en su propia línea y primero: es lo que decide si alguien va, y con la
  // dirección delante sería lo que se corta cuando no cabe.
  if (fields.municipio || fields.direccion) {
    const both = fields.municipio && fields.direccion && fields.municipio !== fields.direccion;
    const obj = text(both ? `${fields.municipio}\n${fields.direccion}` : (fields.municipio ?? fields.direccion)!, {
      left,
      width,
      size: sizes.place,
      weight: "500",
      family: "Inter",
      fill: CREAM_MUTED,
      lineHeight: 1.25,
    });
    fitText(obj, width, 3, 1);
    blocks.push({ obj, gap: 18 });
  }

  if (fields.precio === "GRATIS") blocks.push(pill("GRATIS", left, width, 24, FREE));

  // Con todo puesto y todo largo, lo que cede es el título, que es lo único a cuerpo grande.
  while (stackHeight(blocks) > maxHeight && title.fontSize > 26) {
    title.set({ fontSize: title.fontSize - 2 });
    title.initDimensions();
  }
  return blocks;
}

async function composeEvents(
  canvas: fabric.Canvas,
  carousel: Carousel,
  events: CarouselEvent[]
): Promise<void> {
  const range = formatCarouselRange(carousel.desde, carousel.hasta);
  const header = text(HEADLINE[carousel.tipo], {
    left: MARGIN,
    width: 760,
    size: 34,
    weight: "800",
    fill: CREAM,
  });
  const headerBlocks: Block[] = [{ obj: header, gap: 0 }];
  if (range) {
    headerBlocks.push({
      obj: text(range, { left: MARGIN, width: 760, size: 26, weight: "500", family: "Inter", fill: CREAM_MUTED }),
      gap: 6,
    });
  }
  placeStack(canvas, headerBlocks, 62);

  const posters = await Promise.all(
    events.map((e) => (e.tieneImagen ? loadPoster(e.id, e.title) : Promise.resolve(null)))
  );
  const fullWidth = PAGE.width - MARGIN * 2;

  if (events.length === 1) {
    // Solo: el cartel arriba y los datos debajo, a todo el ancho.
    const blocks = eventBlocks(events[0], carousel, { left: MARGIN, width: fullWidth }, 420, {
      title: 60,
      titleLines: 3,
      date: 38,
      place: 32,
    });
    const height = stackHeight(blocks);
    const poster = posters[0];
    if (poster) {
      const top = CONTENT_BOTTOM - height;
      fitInside(poster, { left: MARGIN, top: CONTENT_TOP, width: fullWidth, height: top - 44 - CONTENT_TOP });
      canvas.add(poster);
      placeStack(canvas, blocks, top);
    } else {
      placeStack(canvas, blocks, CONTENT_TOP + (CONTENT_BOTTOM - CONTENT_TOP - height) / 2);
    }
    return;
  }

  const gap = 56;
  const rowHeight = (CONTENT_BOTTOM - CONTENT_TOP - gap) / 2;
  const posterWidth = 410;

  events.forEach((event, i) => {
    const top = CONTENT_TOP + i * (rowHeight + gap);
    const poster = posters[i];
    const left = poster ? MARGIN + posterWidth + 42 : MARGIN;
    const blocks = eventBlocks(event, carousel, { left, width: PAGE.width - MARGIN - left }, rowHeight, {
      title: 46,
      titleLines: 4,
      date: 31,
      place: 27,
    });
    if (poster) {
      fitInside(poster, { left: MARGIN, top, width: posterWidth, height: rowHeight });
      canvas.add(poster);
    }
    placeStack(canvas, blocks, top + (rowHeight - stackHeight(blocks)) / 2);
  });

  canvas.add(
    mark(
      new fabric.Rect({
        left: MARGIN,
        top: CONTENT_TOP + rowHeight + gap / 2 - 1,
        width: fullWidth,
        height: 2,
        fill: RULE,
      })
    )
  );
}

/**
 * Un cartel de la portada, recortado a 4:5 en un marco crema.
 *
 * Aquí **sí** se recorta, al revés que en su lámina: es un reclamo y no la información, y con
 * proporciones distintas el abanico quedaba descompensado (una foto apaisada salía diminuta).
 *
 * El recorte es un `clipPath` en coordenadas de página y no `cropX`/`cropY`: estos van en
 * píxeles del bitmap, y al reabrir un diseño con una foto de más de 4096 px el bitmap vuelve a
 * otro tamaño (§9.18). De paso, arrastrar la foto la reencuadra dentro del marco.
 */
function addCard(
  canvas: fabric.Canvas,
  img: fabric.FabricImage,
  slot: { x: number; y: number; w: number; angle: number }
): void {
  const h = slot.w * 1.25;
  const center = new fabric.Point(slot.x, slot.y);
  const place = (obj: fabric.FabricObject) => {
    obj.set({ angle: slot.angle });
    obj.setPositionByOrigin(center, "center", "center");
    obj.setCoords();
  };
  const frame = mark(
    new fabric.Rect({
      width: slot.w + 16,
      height: h + 16,
      strokeWidth: 0,
      fill: CREAM,
      shadow: new fabric.Shadow({ color: "rgba(0,0,0,0.45)", blur: 36, offsetX: 0, offsetY: 10 }),
    })
  );
  const window = new fabric.Rect({ width: slot.w, height: h, strokeWidth: 0, absolutePositioned: true });
  const scale = Math.max(slot.w / img.width, h / img.height);
  img.set({ scaleX: scale, scaleY: scale, clipPath: window });
  [frame, window, img].forEach(place);
  canvas.add(frame, img);
}

async function composeCover(canvas: fabric.Canvas, carousel: Carousel, posterIds: string[]): Promise<void> {
  const nameOf = (id: string) => carousel.eventos.find((e) => e.id === id)?.title ?? null;
  const posters = await Promise.all(posterIds.map((id) => loadPoster(id, nameOf(id))));

  const width = PAGE.width - MARGIN * 2;
  const center = { left: MARGIN, width, align: "center" as const };
  const title = text(COVER_HEADLINE[carousel.tipo], {
    ...center,
    size: 124,
    weight: "800",
    fill: CREAM,
    lineHeight: 1,
    charSpacing: -20,
  });
  fitText(title, center.width, 2, 0.7);
  const blocks: Block[] = [{ obj: title, gap: 0 }];
  const range = formatCarouselRange(carousel.desde, carousel.hasta);
  if (range) {
    const obj = text(range, { ...center, size: 46, weight: "700", fill: AMBER });
    fitText(obj, width, 1, 0.7);
    blocks.push({ obj, gap: 26 });
  }
  blocks.push({
    obj: text("En la provincia de Alicante", {
      ...center,
      size: 36,
      weight: "500",
      family: "Inter",
      fill: CREAM_MUTED,
    }),
    gap: 16,
  });

  const height = stackHeight(blocks);
  if (!posters.length) {
    placeStack(canvas, blocks, (PAGE.height - height) / 2);
    return;
  }

  const top = CONTENT_BOTTOM - 30 - height;
  const middle = CONTENT_TOP + (top - 50 - CONTENT_TOP) / 2;
  // En abanico, con el primero en el centro y encima.
  const layout = [
    [{ x: 540, angle: 0, w: 460 }],
    [{ x: 330, angle: -4, w: 390 }, { x: 750, angle: 4, w: 390 }],
    [{ x: 540, angle: 0, w: 430 }, { x: 246, angle: -7, w: 340 }, { x: 834, angle: 7, w: 340 }],
  ][posters.length - 1];
  posters
    .map((img, i) => () => addCard(canvas, img, { ...layout[i], y: middle }))
    .reverse()
    .forEach((add) => add());
  placeStack(canvas, blocks, top);
}

function composeClosing(canvas: fabric.Canvas): void {
  const center = { left: MARGIN, width: PAGE.width - MARGIN * 2, align: "center" as const };
  const title = text("Toda la agenda,\nen la web", {
    ...center,
    size: 96,
    weight: "800",
    fill: CREAM,
    lineHeight: 1.02,
    charSpacing: -20,
  });
  fitText(title, center.width, 2, 0.7);
  const link = pill("LINK EN BIO", center.left, center.width, 56, FREE, 40);
  link.obj.set({ textAlign: "center" });
  const blocks: Block[] = [
    { obj: title, gap: 0 },
    { obj: text("elfarodealicante.com", { ...center, size: 46, weight: "700", fill: AMBER }), gap: 34 },
    link,
    {
      obj: text("Guarda este post y pásaselo a quien te vaya a acompañar.", {
        ...center,
        left: 170,
        width: 740,
        size: 34,
        weight: "500",
        family: "Inter",
        fill: CREAM_MUTED,
        lineHeight: 1.3,
      }),
      gap: 64,
    },
  ];
  placeStack(canvas, blocks, (PAGE.height - stackHeight(blocks)) / 2);
}

/** Compone la lámina `index` del carrusel en un lienzo en blanco. */
export async function composeCarouselSlide(
  canvas: fabric.Canvas,
  carousel: Carousel,
  index: number
): Promise<void> {
  const slide = carousel.laminas[index];
  if (!slide) {
    throw new Error("La selección de eventos ha cambiado en Twenty mientras se montaba. Rehaz el carrusel.");
  }

  // Aquí se conocen de antemano las fuentes, así que se esperan **antes** de medir, y basta una
  // pasada. Las otras plantillas miden dos veces porque parten de lo que haya en el lienzo.
  const content = carousel.eventos.map((e) => `${e.title ?? ""}${e.fields.direccion ?? ""}`).join("");
  await Promise.all([
    ensureFontLoaded("Montserrat", "700"),
    ensureFontLoaded("Montserrat", "800"),
    ensureFontLoaded("Inter", "500"),
    containsEmoji(content) ? ensureFontLoaded(EMOJI_FONT_FAMILY, 400, content) : null,
  ]);
  fabric.cache.clearFontCache("Montserrat");
  fabric.cache.clearFontCache("Inter");

  canvas.backgroundColor = NAVY;
  if (slide.tipo === "portada") await composeCover(canvas, carousel, slide.carteles);
  else if (slide.tipo === "eventos") await composeEvents(canvas, carousel, slide.eventos);
  else composeClosing(canvas);
  canvas.requestRenderAll();
}
