import "dotenv/config";
import { getDb } from "./index";
import { insertPreset } from "./presets";

/** Seeds both demo presets into the configured database (`DATABASE_URL`, else embedded PGlite). */
export async function seedPresets() {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const kopi = await insertPreset(tx, "kedai-kopi-senja", { isDemo: true });
    const ritel = await insertPreset(tx, "toko-ritel-karya-lokal", { isDemo: true });
    return { kopi, ritel };
  });
}

if (require.main === module) {
  seedPresets()
    .then((res) => {
      console.log("Seeded presets:", res.kopi.presetKey, "&", res.ritel.presetKey);
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
