import { and, desc, eq, inArray } from "drizzle-orm";
import { catalogOffers, outlets, poDrafts } from "@/db/schema";
import type { Database } from "@/db/types";
import { createForecastRunner, type ForecastHorizon } from "@/lib/ai/forecast";
import type { Forecast, ForecastHorizonKey, IngredientForecast, MenuForecast } from "@/lib/forecast-view";
import { loadPeriodSales } from "./analytics";
import { ApiError, forbidden } from "./errors";
import { addDays, daysBetween, localDate } from "./local-time";
import { DEMAND_DAYS, recordedDays } from "./memory";
import { loadOutletData } from "./outlet-data";
import { OPEN_STATUSES } from "./plans";
import type { ActorScope } from "./session";
import { listOpenOrders, round4 } from "./stock";

const HORIZONS: Record<ForecastHorizonKey, ForecastHorizon> = { "1d": 1, "3d": 3, "7d": 7 };
/** The engine needs this many recorded days before it says anything. */
const MIN_DAYS = 7;
/** Without a sale on any of the last closed days, older ones say nothing about today: closed, or the till is not used. */
const RECENT_DAYS = 7;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const round1 = (n: number) => Math.round(n * 10) / 10;
const add = (map: Map<string, number>, key: string, qty: number) => map.set(key, (map.get(key) ?? 0) + qty);

/**
 * OWNER only: what the outlet will probably sell from today on, and which ingredients run short because of it. It only
 * reads: no sale, stock movement or purchase follows from it. The figures come from the engine the agents use
 * (`createForecastRunner`), without TimesFM, on closed days with a recorded sale (rule of Azfa, PR #9).
 */
export async function getForecast(db: Database, actor: ActorScope, input: { horizon?: string } = {}, now = new Date()): Promise<Forecast> {
  if (actor.role !== "OWNER") throw forbidden();
  const horizon = (input.horizon ?? "7d") as ForecastHorizonKey;
  if (!Object.hasOwn(HORIZONS, horizon)) throw new ApiError(400, "INVALID_INPUT", "Jangka prakiraan harus 1d, 3d, atau 7d.", { fieldErrors: { horizon: "Pilih 1d, 3d, atau 7d." } });
  const days = HORIZONS[horizon];
  const { outletId, workspaceId } = actor;

  // One snapshot, so a sale committed halfway is either in the sales and out of the stock, or neither.
  return db.transaction(
    async (tx) => {
      const [{ timezone }] = await tx.select({ timezone: outlets.timezone }).from(outlets).where(eq(outlets.id, outletId));
      const today = localDate(now, timezone);
      const cutoff = addDays(today, -1);
      const from = addDays(today, -DEMAND_DAYS);
      const { rows, actual } = await loadPeriodSales(tx, outletId, timezone, from, today);
      const recorded = [...(await recordedDays(tx, { id: outletId, timezone }, from))].filter((date) => date < today).sort();
      const sold = new Map<string, number>(); // "date:offerId"
      for (const row of rows) if (row.offerId) add(sold, `${row.hour.slice(0, 10)}:${row.offerId}`, row.units);

      const base = {
        asOf: now.toISOString(),
        sourceKind: "forecast" as const,
        inputSourceKind: actual.sourceKind,
        horizon,
        cutoff,
        period: { from: today, to: addDays(today, days - 1), timezone },
        observedDays: recorded.length,
        minDays: MIN_DAYS,
        coverage: recorded.length ? recorded.length / (daysBetween(recorded[0], cutoff) + 1) : 0,
        nextCursor: null,
      };
      const unavailableReason = recorded.length < MIN_DAYS ? ("TOO_FEW_DAYS" as const) : recorded.at(-1)! < addDays(today, -RECENT_DAYS) ? ("NO_RECENT_SALES" as const) : null;
      if (unavailableReason) return { ...base, status: "UNAVAILABLE" as const, unavailableReason, totals: { units: 0, revenueIdr: 0 }, daily: [], items: [], ingredients: [] };

      const data = await loadOutletData(tx, outletId);
      const prices = new Map((await tx.select({ id: catalogOffers.id, priceIdr: catalogOffers.priceIdr }).from(catalogOffers).where(eq(catalogOffers.outletId, outletId))).map((o) => [o.id, o.priceIdr ?? 0]));
      const run = createForecastRunner();
      const menus = await Promise.all(
        data.offers
          .filter((offer) => offer.isActive)
          .map(async (offer) => {
            const { predictions, modelUsed } = await run({
              workspaceId, outletId, entityType: "offer", entityId: offer.id, unit: "pcs", actualCutoff: cutoff, horizon: days,
              series: recorded.map((date) => ({ date, qty: sold.get(`${date}:${offer.id}`) ?? 0 })),
              sourceKind: actual.sourceKind ?? "actual",
            });
            const previous = Array.from({ length: days }, (_, i) => sold.get(`${addDays(cutoff, -i)}:${offer.id}`) ?? 0);
            return { offer, model: modelUsed, values: predictions.map((p) => p.point), previousUnits: sum(previous) };
          })
      );

      const need = new Map<string, number>();
      for (const { offer, values } of menus) {
        const ahead = Math.max(0, values[0] - (sold.get(`${today}:${offer.id}`) ?? 0)) + sum(values.slice(1));
        for (const { itemId, qty } of offer.components) add(need, itemId, qty * ahead);
      }
      const incoming = new Map<string, number>();
      for (const line of (await listOpenOrders(tx, actor)).items.flatMap((order) => order.lines)) if (line.remaining > 0) add(incoming, line.itemId, line.remaining);
      const drafts = await tx
        .select({ id: poDrafts.id, itemsJson: poDrafts.itemsJson })
        .from(poDrafts)
        .where(and(eq(poDrafts.outletId, outletId), inArray(poDrafts.status, [...OPEN_STATUSES])))
        .orderBy(desc(poDrafts.createdAt));
      const draftOf = (itemId: string) => drafts.find((d) => (d.itemsJson as { items: { itemId: string }[] }).items.some((i) => i.itemId === itemId))?.id ?? null;

      const ingredients = data.items
        .filter((item) => (need.get(item.id) ?? 0) > 0)
        .map((item): IngredientForecast => {
          const [needed, coming] = [round4(need.get(item.id)!), round4(incoming.get(item.id) ?? 0)];
          return {
            itemId: item.id, name: item.name, unit: item.baseUnit, need: needed, incoming: coming, stock: item.stock,
            shortage: item.stock === null ? null : round4(Math.max(0, needed - coming - item.stock)),
            hasSupplier: data.quotes.some((q) => q.itemId === item.id && q.isActive),
            openDraftId: draftOf(item.id),
          };
        })
        // Shortages first, by the share of the need that is missing; then what was never counted.
        .sort((a, b) => (b.shortage ?? 0) / b.need - (a.shortage ?? 0) / a.need || Number(b.shortage === null) - Number(a.shortage === null) || a.name.localeCompare(b.name));

      return {
        ...base,
        status: "BASELINE" as const,
        unavailableReason: null,
        // Added up before rounding, so the parts may differ from the total by one.
        totals: { units: Math.round(sum(menus.flatMap((m) => m.values))), revenueIdr: Math.round(sum(menus.map((m) => sum(m.values) * prices.get(m.offer.id)!))) },
        daily: Array.from({ length: days }, (_, i) => ({ date: addDays(today, i), units: Math.round(sum(menus.map((m) => m.values[i]))) })),
        items: menus
          .map(({ offer, model, values, previousUnits }): MenuForecast => ({
            id: `${offer.id}:${cutoff}:${horizon}`, entityId: offer.id, name: offer.name, unit: "pcs", model,
            points: values.map((value, i) => ({ date: addDays(today, i), value: round1(value) })),
            units: Math.round(sum(values)), previousUnits,
          }))
          .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)),
        ingredients,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
