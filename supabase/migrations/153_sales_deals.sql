-- 153_sales_deals.sql
-- Ventas unificadas, fase 1 (roadmap/ventas-unificadas.md): una sola ficha por
-- venta, sin importar si llegó por campaña (GHL), WhatsApp, Instagram o
-- recomendación. Las cotizaciones (quote_leads) y los chats (whatsapp_chats)
-- se ligan a su venta; una venta puede tener varias cotizaciones.
--
-- Solo agrega tablas y columnas: no mueve ni cambia datos existentes.
-- Idempotente.

CREATE TABLE IF NOT EXISTS sales_deals (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by          UUID REFERENCES profiles(id) ON DELETE SET NULL,

  -- Quién es. Nada es obligatorio salvo un nombre para reconocerla.
  name                TEXT NOT NULL,
  company             TEXT,
  phone               TEXT,
  -- Llave para reconocer a la misma persona: últimos 10 dígitos, para que
  -- +52 449…, +521 449… y 449… sean el mismo número. No es única: alguien
  -- puede tener más de una venta. Misma regla que phoneKey (lib/sales/core.ts).
  phone_key           TEXT GENERATED ALWAYS AS (
                        CASE WHEN length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 10
                             THEN right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) END
                      ) STORED,
  email               TEXT,

  -- Embudo: las mismas etapas que "aM Lead Pipeline" en GHL.
  stage               TEXT NOT NULL DEFAULT 'nuevo',
  stage_changed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  value               NUMERIC,
  next_step           TEXT,
  follow_up_at        DATE,
  lost_reason         TEXT,
  closed_at           TIMESTAMPTZ,

  -- Lo que se va sabiendo.
  origin              TEXT,           -- campana | recomendacion | instagram | directo | otro
  referred_by         TEXT,
  giro                TEXT,
  need                TEXT,
  budget              TEXT,
  socials             TEXT,
  website             TEXT,
  business_size       TEXT,
  notes               TEXT,
  -- De dónde salió cada dato: { "need": "prospecto", "giro": "ia", … }.
  -- persona | prospecto | formulario | ia. Lo de una persona nunca se pisa solo.
  field_sources       JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- Ligas.
  ghl_contact_id      TEXT,
  ghl_opportunity_id  TEXT UNIQUE,
  customer_id         UUID REFERENCES customers(id) ON DELETE SET NULL,
  project_id          UUID REFERENCES projects(id) ON DELETE SET NULL,

  CONSTRAINT sales_deals_stage_check CHECK (stage IN
    ('nuevo', 'contactado', 'respondio', 'por_cotizar', 'enviada', 'considerando', 'diferida', 'perdida', 'ganada'))
);
CREATE INDEX IF NOT EXISTS sales_deals_stage_idx ON sales_deals(stage, follow_up_at);
CREATE INDEX IF NOT EXISTS sales_deals_phone_idx ON sales_deals(phone_key) WHERE phone_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_deals_contact_idx ON sales_deals(ghl_contact_id) WHERE ghl_contact_id IS NOT NULL;

-- Historial: qué cambió, quién lo cambió y desde dónde. Sirve para deshacer lo
-- que la IA guardó sola.
CREATE TABLE IF NOT EXISTS sales_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deal_id     UUID NOT NULL REFERENCES sales_deals(id) ON DELETE CASCADE,
  actor       TEXT NOT NULL,          -- persona | ia | sistema
  profile_id  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  via         TEXT NOT NULL,          -- dashboard | ghl | extension | arturo | mcp | make
  field       TEXT NOT NULL,          -- columna que cambió, o 'creada'
  old_value   TEXT,
  new_value   TEXT,
  undone_at   TIMESTAMPTZ,
  CONSTRAINT sales_events_actor_check CHECK (actor IN ('persona', 'ia', 'sistema'))
);
CREATE INDEX IF NOT EXISTS sales_events_deal_idx ON sales_events(deal_id, created_at DESC);

ALTER TABLE quote_leads ADD COLUMN IF NOT EXISTS deal_id UUID REFERENCES sales_deals(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS quote_leads_deal_idx ON quote_leads(deal_id);

ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS deal_id UUID REFERENCES sales_deals(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS whatsapp_chats_deal_idx ON whatsapp_chats(deal_id);

ALTER TABLE sales_deals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_deals_admin ON sales_deals;
CREATE POLICY sales_deals_admin ON sales_deals FOR ALL USING (is_admin()) WITH CHECK (is_admin());

ALTER TABLE sales_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_events_admin ON sales_events;
CREATE POLICY sales_events_admin ON sales_events FOR ALL USING (is_admin()) WITH CHECK (is_admin());

NOTIFY pgrst, 'reload schema';
