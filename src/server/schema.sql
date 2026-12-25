CREATE TABLE IF NOT EXISTS designs (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))),
  name TEXT DEFAULT 'Untitled Design',
  canvas_json TEXT DEFAULT '{}',
  width INTEGER DEFAULT 1080,
  height INTEGER DEFAULT 1350,
  thumbnail_url TEXT,
  twenty_record_id TEXT,
  twenty_object_type TEXT,
  publication_format TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- La identidad de un borrador es la terna (objeto, registro, formato), no el id del
-- registro suelto: el mismo editor sirve a varios objetos del CRM (News, Events) y de cada
-- registro se maquetan dos piezas independientes, el post y la story. Los dos COALESCE son
-- para los diseños anteriores a cada uno de esos dos cambios, que tienen la columna a NULL:
-- sin tipo son de News, y sin formato son posts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_designs_twenty_record
  ON designs(
    COALESCE(twenty_object_type, 'news'),
    twenty_record_id,
    COALESCE(publication_format, 'post')
  )
  WHERE twenty_record_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  canvas_json TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  thumbnail_url TEXT,
  sort_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))),
  design_id TEXT NOT NULL,
  title TEXT DEFAULT 'Page 1',
  canvas_json TEXT DEFAULT '{}',
  sort_order INTEGER DEFAULT 0,
  -- Qué lámina del carrusel es (0 = portada). NULL en todo lo demás, incluidas las páginas que
  -- el operador añada a mano a un carrusel: son suyas y "Rehacer" no las toca.
  lamina INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (design_id) REFERENCES designs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pages_design ON pages(design_id);

CREATE INDEX IF NOT EXISTS idx_templates_category ON templates(category);
