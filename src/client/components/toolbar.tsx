import { useState } from "preact/hooks";
import {
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Maximize,
  Crosshair,
  Download,
  Images,
  Save,
  Send,
  ChevronDown,
  Home,
} from "lucide-preact";
import { useEditor, CANVAS_SIZES } from "../context";
import { useFuente } from "../lib/fuente";

/**
 * Cómo se lee, en cristiano, el destino que devuelve el servidor. Lo que no esté aquí se
 * pinta tal cual: es preferible un nombre técnico a callarse dónde ha ido el arte.
 */
const ETIQUETAS_DESTINO: Record<string, string> = {
  imagenStory: "Guardado en Imagen Story",
  imagenEditada: "Guardado en Imagen Editada",
  arte_post: "Guardado en Directus (arte_post)",
  arte_story: "Guardado en Directus (arte_story)",
};

/** El tope de elementos de un carrusel en la API de Meta. */
const MAX_SLIDES = 20;

export function Toolbar() {
  const {
    canvasWidth,
    canvasHeight,
    setCanvasSize,
    scheduleSave,
    undo,
    redo,
    canUndo,
    canRedo,
    zoom,
    fitScale,
    zoomToFit,
    zoomIn,
    zoomOut,
    exportPNG,
    exportUploadBlob,
    saveDesign,
    exportPageBlob,
    publishToTwenty,
    publishCarousel,
    pages,
    pendingSlides,
    saving,
    activeDesign,
    renameDesign,
    navigate,
    showGuides,
    toggleGuides,
  } = useEditor();

  const [showSizeDropdown, setShowSizeDropdown] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameValue, setNameValue] = useState("");
  const fuente = useFuente();
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishOk, setPublishOk] = useState<string | null>(null);

  const isCarousel = activeDesign?.twenty_object_type === "carrusel";
  const [downloading, setDownloading] = useState(false);

  /** Todas las páginas, en el orden de la barra de abajo, que es el del carrusel. */
  const exportCarousel = async (): Promise<Blob[]> => {
    if (Object.keys(pendingSlides).length) {
      throw new Error("Hay láminas sin montar. Espera a que terminen o mira el error en el panel Carrusel.");
    }
    if (pages.length > MAX_SLIDES) {
      throw new Error(`Instagram admite ${MAX_SLIDES} láminas como máximo y hay ${pages.length}.`);
    }
    const blobs: Blob[] = [];
    // De una en una: cada exportación pinta un lienzo de 2160×2700.
    for (const page of pages) {
      const blob = await exportPageBlob(page.id);
      if (!blob) throw new Error(`No se pudo exportar «${page.title}»`);
      blobs.push(blob);
    }
    return blobs;
  };

  const handleDownloadAll = async () => {
    setDownloading(true);
    setPublishError(null);
    try {
      const blobs = await exportCarousel();
      for (const [i, blob] of blobs.entries()) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        // Con el número a dos cifras se ordenan solas en la galería del móvil.
        link.download = `carrusel-${String(i + 1).padStart(2, "0")}.jpg`;
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        // Chrome se salta descargas si se le piden todas en el mismo instante.
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (e) {
      setPublishError(e instanceof Error ? e.message : "Error al descargar las láminas");
    } finally {
      setDownloading(false);
    }
  };

  const handlePublish = async () => {
    setPublishing(true);
    setPublishError(null);
    try {
      if (isCarousel) {
        const { total } = await publishCarousel(await exportCarousel());
        setPublishOk(`${total} láminas guardadas en Imágenes`);
        setTimeout(() => setPublishOk(null), 4000);
        return;
      }
      const blob = await exportUploadBlob();
      if (!blob) throw new Error("No se pudo exportar la imagen");
      const { field } = await publishToTwenty(blob);
      // Decir dónde ha ido no es cosmético: con tres formatos disponibles, la diferencia
      // entre una pieza y otra es lo único que distingue una subida correcta de haber
      // exportado el formato equivocado. El nombre lo devuelve el servidor —un campo del CRM
      // o el campo de `contenidos`, según la fuente— y se pinta tal cual.
      setPublishOk(field ? ETIQUETAS_DESTINO[field] ?? `Guardado en ${field}` : "Guardado");
      setTimeout(() => setPublishOk(null), 4000);
    } catch (e) {
      setPublishOk(null);
      setPublishError(e instanceof Error ? e.message : "Error al guardar el arte");
    } finally {
      setPublishing(false);
    }
  };

  const currentSize = CANVAS_SIZES.find(
    (s) => s.width === canvasWidth && s.height === canvasHeight
  );
  const sizeLabel = currentSize ? currentSize.label : `${canvasWidth} x ${canvasHeight}`;

  const startRename = () => {
    if (!activeDesign) return;
    setNameValue(activeDesign.name);
    setEditingName(true);
  };

  const finishRename = () => {
    if (activeDesign && nameValue.trim()) {
      renameDesign(activeDesign.id, nameValue.trim());
    }
    setEditingName(false);
  };

  return (
    <div class="relative flex items-center justify-between px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 shrink-0">
      {/* Left: Home + Design name + Canvas size */}
      <div class="flex items-center gap-3">
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50"
          onClick={() => navigate("/")}
          title="Back to designs"
        >
          <Home size={16} />
        </button>
        {activeDesign && (
          editingName ? (
            <input
              class="bg-zinc-800 border border-accent rounded px-2 py-0.5 text-xs text-zinc-50 outline-none w-40"
              value={nameValue}
              onInput={(e) => setNameValue((e.target as HTMLInputElement).value)}
              onBlur={finishRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") finishRename();
                if (e.key === "Escape") setEditingName(false);
              }}
              autoFocus
            />
          ) : (
            <span
              class="text-xs font-semibold text-zinc-300 cursor-pointer hover:text-zinc-50 transition-colors"
              onDblClick={startRename}
            >
              {activeDesign.name}
            </span>
          )
        )}

        <div class="relative">
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium text-zinc-400 bg-zinc-800 border border-zinc-700 cursor-pointer hover:text-zinc-50 hover:border-zinc-500 transition-all"
            onClick={() => setShowSizeDropdown(!showSizeDropdown)}
            // La plantilla del carrusel está maquetada para 1080×1350 y no se re-apila.
            disabled={isCarousel}
          >
            {sizeLabel}
            {!isCarousel && <ChevronDown size={12} />}
          </button>
          {showSizeDropdown && (
            <>
              <div class="fixed inset-0 z-10" onClick={() => setShowSizeDropdown(false)} />
              <div class="absolute top-full left-0 mt-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl z-20 min-w-[200px] py-1">
                {CANVAS_SIZES.map((s) => (
                  <button
                    key={s.label}
                    class={`w-full text-left px-3 py-1.5 text-xs cursor-pointer border-none transition-colors ${
                      s.width === canvasWidth && s.height === canvasHeight
                        ? "bg-accent/20 text-accent"
                        : "text-zinc-300 bg-transparent hover:bg-zinc-800"
                    }`}
                    onClick={() => {
                      setCanvasSize(s.width, s.height);
                      // El tamaño ahora se persiste con el diseño (y la plantilla de
                      // eventos se re-apila para él), así que hay que guardarlo o al
                      // recargar volvería el formato anterior con la maqueta del nuevo.
                      scheduleSave();
                      setShowSizeDropdown(false);
                    }}
                  >
                    <span class="font-medium">{s.label}</span>
                    <span class="text-zinc-400 ml-2">
                      {s.width} x {s.height}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Center: Undo / Redo */}
      <div class="flex items-center gap-1">
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50 disabled:opacity-30 disabled:cursor-not-allowed"
          onClick={undo}
          disabled={!canUndo}
          title="Undo (Cmd+Z)"
        >
          <Undo2 size={16} />
        </button>
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50 disabled:opacity-30 disabled:cursor-not-allowed"
          onClick={redo}
          disabled={!canRedo}
          title="Redo (Cmd+Shift+Z)"
        >
          <Redo2 size={16} />
        </button>
      </div>

      {/* Right: Zoom + Export + Save */}
      <div class="flex items-center gap-1.5">
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50"
          onClick={zoomOut}
          title="Zoom out"
        >
          <ZoomOut size={15} />
        </button>
        <span class="text-[11px] text-zinc-400 font-mono w-10 text-center">
          {Math.round((zoom / (fitScale || 1)) * 100)}%
        </span>
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50"
          onClick={zoomIn}
          title="Zoom in"
        >
          <ZoomIn size={15} />
        </button>
        <button
          class="p-1.5 rounded-md text-zinc-400 bg-transparent border-none cursor-pointer transition-all hover:bg-zinc-800 hover:text-zinc-50"
          onClick={zoomToFit}
          title="Fit to screen"
        >
          <Maximize size={15} />
        </button>
        <button
          class={`p-1.5 rounded-md bg-transparent border-none cursor-pointer transition-all ${
            showGuides
              ? "text-accent bg-accent/15 hover:bg-accent/25"
              : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-50"
          }`}
          onClick={toggleGuides}
          title="Guías de centro — imantadas al arrastrar, mantén Ctrl para desactivar el imán. No salen en la imagen exportada"
        >
          <Crosshair size={15} />
        </button>

        <div class="w-px h-5 bg-zinc-600 mx-1" />

        <button
          class="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold border border-zinc-700 cursor-pointer transition-all bg-transparent text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50"
          onClick={exportPNG}
          title="Export as PNG"
        >
          <Download size={13} />
          Export
        </button>
        {isCarousel && (
          <button
            class="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold border border-zinc-700 cursor-pointer transition-all bg-transparent text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50 disabled:opacity-50"
            onClick={handleDownloadAll}
            disabled={downloading || publishing}
            title="Descarga todas las láminas en JPEG, numeradas en orden"
          >
            {downloading ? <span class="spinner" /> : <Images size={13} />}
            {downloading ? "Descargando..." : "Descargar todas"}
          </button>
        )}
        <button
          class="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-md text-[11px] font-semibold border-none cursor-pointer transition-all bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          onClick={saveDesign}
          disabled={saving || !activeDesign}
        >
          {saving ? <span class="spinner !border-white/30 !border-t-white" /> : <Save size={13} />}
          {saving ? "Saving..." : "Save"}
        </button>
        {activeDesign?.twenty_record_id && (
          <button
            class="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-md text-[11px] font-semibold border-none cursor-pointer transition-all bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            onClick={handlePublish}
            disabled={publishing}
            title={
              isCarousel
                ? "Sube todas las láminas y las apunta en el campo Imágenes del carrusel en Twenty (no publica en redes)"
                : "Sube la imagen exportada y actualiza el campo Imagen Editada del registro en Twenty (no publica en redes)"
            }
          >
            {publishing ? <span class="spinner !border-white/30 !border-t-white" /> : <Send size={13} />}
            {publishing ? "Enviando..." : fuente === "directus" ? "Guardar en Directus" : "Guardar en Twenty"}
          </button>
        )}
      </div>
      {publishOk && !publishError && (
        <div class="absolute top-full right-3 mt-1 px-2.5 py-1.5 rounded-md bg-emerald-950 border border-emerald-900 text-[11px] text-emerald-300 shadow-md z-30">
          {publishOk}
        </div>
      )}
      {publishError && (
        <div class="absolute top-full right-3 mt-1 px-2.5 py-1.5 rounded-md bg-red-950 border border-red-900 text-[11px] text-red-300 shadow-md z-30">
          {publishError}
        </div>
      )}
    </div>
  );
}
