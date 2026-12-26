import "dotenv/config";
import { getDb } from "./index";
import { PRESET_KEYS, insertPreset } from "./presets";

/** Seeds the demo presets into the configured database (`DATABASE_URL`, else embedded PGlite). */
export async function seedPresets() {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const seeded = [];
    for (const key of PRESET_KEYS) seeded.push(await insertPreset(tx, key, { isDemo: true }));
    return seeded;
  });
}

if (require.main === module) {
  seedPresets()
    .then((res) => {
      console.log("Seeded presets:", res.map((p) => p.presetKey).join(", "));
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
