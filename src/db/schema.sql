DO $$ BEGIN
  CREATE TYPE diet_type AS ENUM ('veg', 'jain', 'eggetarian', 'nonveg');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE order_status AS ENUM (
    'PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT UNIQUE,
  password_hash   TEXT,
  name            TEXT NOT NULL DEFAULT 'Guest',
  is_eval         BOOLEAN NOT NULL DEFAULT false,
  diet            diet_type NOT NULL DEFAULT 'veg',
  allergens       TEXT[] NOT NULL DEFAULT '{}',
  city            TEXT NOT NULL DEFAULT 'Bengaluru',
  address         TEXT NOT NULL DEFAULT '',
  lat             DOUBLE PRECISION NOT NULL,
  lng             DOUBLE PRECISION NOT NULL,
  default_budget  INTEGER NOT NULL DEFAULT 500 CHECK (default_budget > 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash      CHAR(64) NOT NULL UNIQUE,
  label           TEXT NOT NULL DEFAULT 'default',
  expires_at      TIMESTAMPTZ,
  last_used_at    TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  city            TEXT NOT NULL,
  cuisine         TEXT NOT NULL,
  description     TEXT NOT NULL,
  lat             DOUBLE PRECISION NOT NULL,
  lng             DOUBLE PRECISION NOT NULL,
  rating          NUMERIC(2,1) NOT NULL,
  open_hours      TEXT NOT NULL,
  is_open         BOOLEAN NOT NULL,
  price_band      SMALLINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);

CREATE TABLE IF NOT EXISTS dishes (
  id              TEXT PRIMARY KEY,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  veg_type        TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly   BOOLEAN NOT NULL,
  spice_level     SMALLINT NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens       TEXT[] NOT NULL DEFAULT '{}',
  price           INTEGER NOT NULL CHECK (price > 0),
  prep_minutes    SMALLINT NOT NULL CHECK (prep_minutes > 0),
  rating          NUMERIC(2,1) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_allergens_gin ON dishes USING GIN (allergens);

CREATE TABLE IF NOT EXISTS carts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT REFERENCES restaurants(id),
  max_total_cap   INTEGER CHECK (max_total_cap IS NULL OR max_total_cap > 0),
  extra_allergens TEXT[] NOT NULL DEFAULT '{}',
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id         UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id         TEXT NOT NULL REFERENCES dishes(id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  unit_price      INTEGER NOT NULL,
  UNIQUE (cart_id, dish_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id        TEXT NOT NULL REFERENCES restaurants(id),
  cart_hash            CHAR(64) NOT NULL,
  cart_snapshot        JSONB NOT NULL,
  total_amount         INTEGER NOT NULL,
  estimated_eta        INTEGER NOT NULL,
  over_limit_warned_at TIMESTAMPTZ,
  expires_at           TIMESTAMPTZ NOT NULL,
  consumed_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE confirmations ADD COLUMN IF NOT EXISTS over_limit_warned_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_confirmations_user_active
  ON confirmations(user_id, expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id    TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id  UUID NOT NULL UNIQUE REFERENCES confirmations(id),
  status           order_status NOT NULL DEFAULT 'PLACED',
  total_amount     INTEGER NOT NULL,
  estimated_eta    INTEGER NOT NULL,
  delivery_city    TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  placed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id         TEXT NOT NULL REFERENCES dishes(id),
  dish_name       TEXT NOT NULL,
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  unit_price      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_rate_limits (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  window_start  TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_count INTEGER NOT NULL DEFAULT 1
);
