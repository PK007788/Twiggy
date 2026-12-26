import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadLocalEnv } from "./env-loader";
import { getPool, withTransaction } from "./index";
import { runMigrations } from "./migrate";

const restaurantRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishRowSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});

export async function seedDatabase(): Promise<{
  restaurants: number;
  dishes: number;
}> {
  await runMigrations();

  const dataDir = path.resolve(process.cwd(), "data/twiggy_genie_v1");
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf-8")
  );
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf-8")
  );

  const restaurants = z.array(restaurantRowSchema).parse(restaurantsRaw);
  const dishes = z.array(dishRowSchema).parse(dishesRaw);

  await withTransaction(async (client) => {
    await client.query(
      `
      INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
      SELECT * FROM UNNEST (
        $1::text[],
        $2::text[],
        $3::text[],
        $4::text[],
        $5::text[],
        $6::double precision[],
        $7::double precision[],
        $8::numeric[],
        $9::text[],
        $10::boolean[],
        $11::smallint[]
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        city = EXCLUDED.city,
        cuisine = EXCLUDED.cuisine,
        description = EXCLUDED.description,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        rating = EXCLUDED.rating,
        open_hours = EXCLUDED.open_hours,
        is_open = EXCLUDED.is_open,
        price_band = EXCLUDED.price_band
      `,
      [
        restaurants.map((r) => r.id),
        restaurants.map((r) => r.name),
        restaurants.map((r) => r.city),
        restaurants.map((r) => r.cuisine),
        restaurants.map((r) => r.description),
        restaurants.map((r) => r.lat),
        restaurants.map((r) => r.lng),
        restaurants.map((r) => r.rating),
        restaurants.map((r) => r.open_hours),
        restaurants.map((r) => r.is_open),
        restaurants.map((r) => r.price_band),
      ]
    );

    const chunkSize = 500;
    for (let i = 0; i < dishes.length; i += chunkSize) {
      const chunk = dishes.slice(i, i + chunkSize);
      await client.query(
        `
        INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
        SELECT
          t.id,
          t.restaurant_id,
          t.name,
          t.veg_type,
          t.jain_friendly,
          t.spice_level,
          ARRAY(SELECT jsonb_array_elements_text(t.allergens_json)),
          t.price,
          t.prep_minutes,
          t.rating
        FROM UNNEST (
          $1::text[],
          $2::text[],
          $3::text[],
          $4::text[],
          $5::boolean[],
          $6::smallint[],
          $7::jsonb[],
          $8::integer[],
          $9::smallint[],
          $10::numeric[]
        ) AS t(id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
        ON CONFLICT (id) DO UPDATE SET
          restaurant_id = EXCLUDED.restaurant_id,
          name = EXCLUDED.name,
          veg_type = EXCLUDED.veg_type,
          jain_friendly = EXCLUDED.jain_friendly,
          spice_level = EXCLUDED.spice_level,
          allergens = EXCLUDED.allergens,
          price = EXCLUDED.price,
          prep_minutes = EXCLUDED.prep_minutes,
          rating = EXCLUDED.rating
        `,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => d.restaurant_id),
          chunk.map((d) => d.name),
          chunk.map((d) => d.veg_type),
          chunk.map((d) => d.jain_friendly),
          chunk.map((d) => d.spice_level),
          chunk.map((d) => JSON.stringify(d.allergens)),
          chunk.map((d) => d.price),
          chunk.map((d) => d.prep_minutes),
          chunk.map((d) => d.rating),
        ]
      );
    }
  });

  return { restaurants: restaurants.length, dishes: dishes.length };
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  loadLocalEnv();
  seedDatabase()
    .then(async (counts) => {
      console.log(
        `Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`
      );
      await getPool().end();
    })
    .catch(async (err) => {
      console.error("Seed failed:", err);
      await getPool().end().catch(() => {});
      process.exit(1);
    });
}
