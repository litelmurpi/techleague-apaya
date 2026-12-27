import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  numeric,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  presetKey: text("preset_key"), // e.g., 'kedai-kopi-senja' | 'toko-ritel-karya-lokal'
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const outlets = pgTable("outlets", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  businessType: text("business_type").notNull().default("FNB"), // FNB | RETAIL | BAKERY | OTHER
  timezone: text("timezone").notNull().default("Asia/Jakarta"),
  marginThresholdPct: numeric("margin_threshold_pct", { precision: 5, scale: 2 })
    .notNull()
    .default("35.00"),
  spendingLimitIdr: integer("spending_limit_idr"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("OWNER"), // OWNER | STAFF
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("memberships_user_outlet_unique").on(table.userId, table.outletId)]
);

export const inventoryItems = pgTable("inventory_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  itemKind: text("item_kind").notNull().default("RAW_MATERIAL"), // RAW_MATERIAL | SKU_PRODUCT | PACKAGING
  baseUnit: text("base_unit").notNull(), // g | ml | pcs
  unitCostIdr: numeric("unit_cost_idr", { precision: 12, scale: 4 }), // nullable for AT-02
  isPerishable: boolean("is_perishable").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const unitConversions = pgTable("unit_conversions", {
  id: uuid("id").defaultRandom().primaryKey(),
  inventoryItemId: uuid("inventory_item_id")
    .notNull()
    .references(() => inventoryItems.id, { onDelete: "cascade" }),
  fromUnit: text("from_unit").notNull(),
  toBaseFactor: numeric("to_base_factor", { precision: 12, scale: 4 }).notNull(),
});

export const catalogOffers = pgTable("catalog_offers", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  isBundle: boolean("is_bundle").notNull().default(false),
  offerVersion: integer("offer_version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const offerComponents = pgTable("offer_components", {
  id: uuid("id").defaultRandom().primaryKey(),
  offerId: uuid("offer_id")
    .notNull()
    .references(() => catalogOffers.id, { onDelete: "cascade" }),
  inventoryItemId: uuid("inventory_item_id")
    .notNull()
    .references(() => inventoryItems.id, { onDelete: "cascade" }),
  qtyBaseUnit: numeric("qty_base_unit", { precision: 12, scale: 4 }).notNull(),
});

export const inventorySnapshots = pgTable(
  "inventory_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    inventoryItemId: uuid("inventory_item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "cascade" }),
    stockBaseUnit: numeric("stock_base_unit", { precision: 12, scale: 4 }), // nullable if unknown
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("inventory_snapshots_item_unique").on(table.inventoryItemId)]
);

export const supplierQuotes = pgTable("supplier_quotes", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  inventoryItemId: uuid("inventory_item_id")
    .notNull()
    .references(() => inventoryItems.id, { onDelete: "cascade" }),
  supplierName: text("supplier_name").notNull(),
  packSizeBaseUnit: numeric("pack_size_base_unit", { precision: 12, scale: 4 }).notNull(),
  packUnitLabel: text("pack_unit_label").notNull(),
  pricePerPackIdr: integer("price_per_pack_idr").notNull(),
  moqPacks: integer("moq_packs").notNull().default(1),
  leadTimeDays: integer("lead_time_days").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const promoPlans = pgTable("promo_plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(1),
  title: text("title").notNull(),
  eventDate: text("event_date"),
  offerId: uuid("offer_id").references(() => catalogOffers.id, { onDelete: "set null" }),
  targetQty: integer("target_qty").notNull(),
  proposedPriceIdr: integer("proposed_price_idr").notNull(),
  hppIdr: integer("hpp_idr").notNull(),
  marginPct: numeric("margin_pct", { precision: 5, scale: 2 }).notNull(),
  status: text("status").notNull().default("DRAFT"), // DRAFT | READY | EXECUTED | COMPLETED | SUPERSEDED | REJECTED | STALE
  supersedesPlanId: uuid("supersedes_plan_id"), // previous version in the revision lineage
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const promoArtifacts = pgTable("promo_artifacts", {
  id: uuid("id").defaultRandom().primaryKey(),
  promoPlanId: uuid("promo_plan_id")
    .notNull()
    .references(() => promoPlans.id, { onDelete: "cascade" }),
  planVersion: integer("plan_version").notNull(),
  posterPayloadJson: jsonb("poster_payload_json").notNull(),
  copyWa: text("copy_wa").notNull(),
  copyIg: text("copy_ig").notNull(),
  status: text("status").notNull().default("CURRENT"), // CURRENT | OUTDATED
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const agentRuns = pgTable("agent_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  promoPlanId: uuid("promo_plan_id").references(() => promoPlans.id, { onDelete: "set null" }),
  prompt: text("prompt").notNull(),
  modelId: text("model_id").notNull(),
  status: text("status").notNull().default("RUNNING"), // RUNNING | AWAITING_INPUT | COMPLETED | FAILED
  stepCount: integer("step_count").notNull().default(0),
  latencyMs: integer("latency_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const agentToolTraces = pgTable("agent_tool_traces", {
  id: uuid("id").defaultRandom().primaryKey(),
  runId: uuid("run_id")
    .notNull()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // HQ | FINANCE | OPS | CREATIVE
  toolName: text("tool_name").notNull(),
  inputSummary: jsonb("input_summary"),
  outputSummary: jsonb("output_summary"),
  status: text("status").notNull().default("SUCCESS"), // SUCCESS | ERROR
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const poDrafts = pgTable(
  "po_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    promoPlanId: uuid("promo_plan_id")
      .notNull()
      .references(() => promoPlans.id, { onDelete: "cascade" }),
    planVersion: integer("plan_version").notNull(),
    supplierName: text("supplier_name").notNull(),
    itemsJson: jsonb("items_json").notNull(),
    totalIdr: integer("total_idr").notNull(),
    status: text("status").notNull().default("PENDING"), // BLOCKED | PENDING | REJECTED | SUPERSEDED | STALE | EXECUTED
    blockReasonsJson: jsonb("block_reasons_json"), // string[] while BLOCKED
    sourceDataHash: text("source_data_hash").notNull(),
    sourceSnapshotJson: jsonb("source_snapshot_json").notNull(), // SourceSnapshot, used to explain a STALE diff
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by"),
    reason: text("reason"), // rejection reason
    staleDiffJson: jsonb("stale_diff_json"), // string[] once STALE
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("po_drafts_outlet_status_idx").on(table.outletId, table.status)]
);

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    poNumber: text("po_number").notNull(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    // NO ACTION rather than RESTRICT, so deleting an outlet can cascade to its drafts and POs together.
    draftId: uuid("draft_id")
      .notNull()
      .references(() => poDrafts.id),
    idempotencyKey: text("idempotency_key").notNull(),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    totalIdr: integer("total_idr").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("purchase_orders_draft_id_unique").on(table.draftId),
    uniqueIndex("purchase_orders_outlet_idempotency_unique").on(table.outletId, table.idempotencyKey),
    uniqueIndex("purchase_orders_outlet_po_number_unique").on(table.outletId, table.poNumber),
  ]
);

export const campaignEvaluations = pgTable(
  "campaign_evaluations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    promoPlanId: uuid("promo_plan_id")
      .notNull()
      .references(() => promoPlans.id, { onDelete: "cascade" }),
    planVersion: integer("plan_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    actualUnitsSold: integer("actual_units_sold").notNull(),
    actualRevenueIdr: integer("actual_revenue_idr").notNull(),
    actualCogsIdr: integer("actual_cogs_idr").notNull(),
    actualGrossProfitIdr: integer("actual_gross_profit_idr").notNull(),
    revenueVarianceIdr: integer("revenue_variance_idr").notNull(),
    notes: text("notes"),
    isSynthetic: boolean("is_synthetic").notNull().default(true),
    recordedBy: uuid("recorded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("campaign_evaluations_plan_key_unique").on(table.promoPlanId, table.idempotencyKey)]
);

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  actorId: uuid("actor_id"),
  actorRole: text("actor_role").notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  payloadJson: jsonb("payload_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
