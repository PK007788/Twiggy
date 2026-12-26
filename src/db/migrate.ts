import fs from "node:fs";
import path from "node:path";
import { loadLocalEnv } from "./env-loader";
import { getPool } from "./index";

export async function runMigrations(): Promise<void> {
  const schemaPath = path.resolve(process.cwd(), "src/db/schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf-8");
  await getPool().query(sql);
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  loadLocalEnv();
  runMigrations()
    .then(async () => {
      console.log("Migrations applied successfully.");
      await getPool().end();
    })
    .catch(async (err) => {
      console.error("Migration failed:", err);
      await getPool().end().catch(() => {});
      process.exit(1);
    });
}
