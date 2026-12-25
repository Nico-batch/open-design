import { useCallback, useEffect, useState } from "preact/hooks";
import { Check, RefreshCw, TriangleAlert } from "lucide-preact";
import { useEditor } from "../context";
import { eventWarnings, readCarousel } from "../lib/carousel";
import { formatCarouselEventDate, formatCarouselRange } from "../lib/event-fields";
import type { Carousel } from "../types";

/**
 * Controles de un carrusel: qué eventos lleva, qué conviene mirar de cada uno y rehacerlo.
 *
 * Los avisos no bloquean nada. Un evento sin publicar en la web puede ir a propósito porque se
 * publica esta tarde; lo que no puede pasar es que vaya sin que nadie lo sepa.
 */
export function CarouselPanel() {
  const { activeDesign, pages, pendingSlides, rebuildCarousel, setActiveCanvas, saving } = useEditor();
  const recordId = activeDesign?.twenty_record_id ?? null;

  const [carousel, setCarousel] = useState<Carousel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (fresh = false) => {
      if (recordId) setCarousel(await readCarousel(recordId, { fresh }));
    },
    [recordId]
  );

  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : "No se pudo leer el carrusel."));
  }, [load]);

  const rebuild = async () => {
    if (!confirm("Se volverán a montar todas las láminas con los eventos que hay ahora en Twenty. Se perderán los cambios hechos a mano en ellas; las páginas que hayas añadido tú se quedan. ¿Continuar?")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Antes que nada: las páginas nuevas leen la copia compartida al montarse.
      await load(true);
      const first = await rebuildCarousel();
      if (first) setActiveCanvas(first);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo rehacer el carrusel.");
    } finally {
      setBusy(false);
    }
  };

  const failed = pages.filter((p) => pendingSlides[p.id]);
  const composing = pages.filter((p) => p.id in pendingSlides && !pendingSlides[p.id]).length;
  const range = carousel && formatCarouselRange(carousel.desde, carousel.hasta);
  const withWarnings = carousel?.eventos.filter((e) => eventWarnings(e, carousel).length).length ?? 0;

  return (
    <div>
      <p class="text-zinc-400 text-[10px] mb-3 leading-snug">
        Las láminas se montan con los eventos elegidos en Twenty. Si cambias la selección allí,
        rehaz el carrusel para verla aquí.
      </p>

      <button
        class="w-full flex items-center justify-center gap-1.5 py-2 mb-3 rounded-md border border-accent/60 bg-accent/10 text-[11px] font-semibold text-accent cursor-pointer transition-all hover:bg-accent/20 disabled:opacity-50"
        disabled={busy || saving || composing > 0}
        onClick={rebuild}
      >
        {busy ? <span class="spinner !w-3 !h-3 !border-accent/30 !border-t-accent" /> : <RefreshCw size={13} />}
        {busy ? "Rehaciendo..." : "Rehacer con la selección actual"}
      </button>

      {composing > 0 && (
        <p class="text-zinc-400 text-[10px] mb-3">Montando láminas: quedan {composing}…</p>
      )}

      {(error || failed.length > 0) && (
        <div class="px-2.5 py-1.5 mb-3 rounded-md bg-red-950 border border-red-900 text-[10px] text-red-300">
          {error && <p>{error}</p>}
          {failed.map((p) => (
            <p key={p.id}>
              {p.title}: {pendingSlides[p.id]}
            </p>
          ))}
        </div>
      )}

      {carousel && (
        <>
          <p class="text-zinc-400 text-[11px] font-semibold mb-1">
            {carousel.tipo === "FINDE" ? "Finde" : "Semana"} · {range ?? "sin fechas"}
          </p>
          {!range && (
            <p class="text-amber-400 text-[10px] mb-2">
              Faltan «Desde» y «Hasta» en Twenty: la portada sale sin fechas.
            </p>
          )}
          {carousel.sobrantes > 0 && (
            <p class="text-amber-400 text-[10px] mb-2">
              Solo caben {carousel.eventos.length} eventos. Se quedan fuera los {carousel.sobrantes} últimos.
            </p>
          )}
          <p class="text-zinc-500 text-[10px] mb-1">
            {carousel.eventos.length} eventos
            {withWarnings > 0 && ` · ${withWarnings} con avisos`}
          </p>
          <ul>
            {carousel.eventos.map((event) => {
              const warnings = eventWarnings(event, carousel);
              return (
                <li key={event.id} class="flex items-start gap-1.5 py-1 text-[10px]">
                  {warnings.length ? (
                    <TriangleAlert size={11} class="text-amber-400 shrink-0 mt-0.5" />
                  ) : (
                    <Check size={11} class="text-emerald-500 shrink-0 mt-0.5" />
                  )}
                  <span class="min-w-0">
                    <span class="text-zinc-300 block break-words">{event.title ?? "Sin título"}</span>
                    <span class="text-zinc-500 block">
                      {formatCarouselEventDate(event.fields, carousel.desde) ?? "Sin fecha"}
                      {event.fields.patrocinado && " · Patrocinado"}
                    </span>
                    {warnings.length > 0 && (
                      <span class="text-amber-400 block">{warnings.join(", ")}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
