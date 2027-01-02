import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  numeric,
  timestamp,
  jsonb,
  bigserial,
  uniqueIndex,
  index,
  date,
  doublePrecision,
} from "drizzle-orm/pg-core";

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  presetKey: text("preset_key"), // e.g., 'kedai-kopi-senja' | 'kedai-kopi-pagi' | 'toko-ritel-karya-lokal' | 'custom' (made by the visitor)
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
  policyVersion: integer("policy_version").notNull().default(1), // +1 per margin or spending limit edit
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
    inboxSeenAt: timestamp("inbox_seen_at", { withTimezone: true }), // inbox entries up to here are read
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
  version: integer("version").notNull().default(1), // +1 per Data Usaha edit; stock has its own version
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
  priceIdr: integer("price_idr"), // POS menu price; null = not priced yet, cannot be sold
  isActive: boolean("is_active").notNull().default(true),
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
    version: integer("version").notNull().default(1), // +1 per stock movement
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
  version: integer("version").notNull().default(1),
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
  budgetIdr: integer("budget_idr"), // spending cap for this plan only; null = the outlet policy applies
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

/** One message to the AI chat, from its reservation before the first model call to its result. */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // OWNER | STAFF, as it was when the run began
    clientMessageId: text("client_message_id").notNull(),
    requestHash: text("request_hash").notNull(),
    promoPlanId: uuid("promo_plan_id").references(() => promoPlans.id, { onDelete: "set null" }),
    prompt: text("prompt").notNull(),
    modelId: text("model_id"), // null until a model answered
    status: text("status").notNull().default("RUNNING"), // RUNNING | AWAITING_INPUT | COMPLETED | FAILED
    leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(), // still RUNNING after this = its server is gone
    eventsJson: jsonb("events_json").notNull().default([]), // the SSE events, for a replay
    traceJson: jsonb("trace_json").notNull().default([]),
    resultRefsJson: jsonb("result_refs_json").notNull().default([]),
    pendingJson: jsonb("pending_json"), // the price choice that is still open, with what is needed to calculate it again
    stepCount: integer("step_count").notNull().default(0),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("agent_runs_message_unique").on(table.outletId, table.userId, table.clientMessageId),
    index("agent_runs_conversation_idx").on(table.conversationId, table.createdAt),
  ]
);

/** Attempts per person and per network address. Tied to no outlet on purpose: "Reset demo" must not give a new quota. */
export const rateLimits = pgTable("rate_limits", {
  bucket: text("bucket").primaryKey(), // e.g. "ai.run:user:<id>"; an address only as a keyed hash
  hitsJson: jsonb("hits_json").$type<string[]>().notNull().default([]), // times inside the window, oldest first
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
    source: text("source").notNull().default("MANUAL"), // POS | MANUAL
    actualUnitsSold: integer("actual_units_sold").notNull(), // the total, including pos_units
    posUnits: integer("pos_units").notNull().default(0), // how many of them the till had recorded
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

// ---------------------------------------------------------------------------
// POS and stock ledger
// ---------------------------------------------------------------------------

export const sales = pgTable(
  "sales",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    cashierId: uuid("cashier_id").references(() => users.id, { onDelete: "set null" }),
    promoPlanId: uuid("promo_plan_id").references(() => promoPlans.id, { onDelete: "set null" }),
    status: text("status").notNull().default("COMMITTED"), // COMMITTED | VOIDED
    version: integer("version").notNull().default(1),
    totalIdr: integer("total_idr").notNull(),
    totalHppIdr: integer("total_hpp_idr").notNull(), // owner-only figure
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(), // same key + different cart = conflict
    isSynthetic: boolean("is_synthetic").notNull().default(false),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by"),
    voidReason: text("void_reason"),
    voidIdempotencyKey: text("void_idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("sales_outlet_idempotency_unique").on(table.outletId, table.idempotencyKey),
    index("sales_outlet_created_idx").on(table.outletId, table.createdAt),
  ]
);

/** One menu line as sold. Name, price, HPP and recipe are copies, so later menu edits never rewrite history. */
export const saleLines = pgTable(
  "sale_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    saleId: uuid("sale_id")
      .notNull()
      .references(() => sales.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id").references(() => catalogOffers.id, { onDelete: "set null" }),
    lineNo: integer("line_no").notNull(),
    offerName: text("offer_name").notNull(),
    offerVersion: integer("offer_version").notNull(),
    qty: integer("qty").notNull(),
    unitPriceIdr: integer("unit_price_idr").notNull(),
    lineTotalIdr: integer("line_total_idr").notNull(),
    unitHppIdr: integer("unit_hpp_idr").notNull(),
    recipeJson: jsonb("recipe_json").notNull(), // HppLine[] per unit sold
  },
  (table) => [
    uniqueIndex("sale_lines_sale_line_unique").on(table.saleId, table.lineNo),
    index("sale_lines_offer_idx").on(table.offerId), // deleting a demo looks up the lines of each menu item
  ]
);

/** A manual stock change (goods received or correction); its rows in stock_movements carry the quantities. */
export const stockOperations = pgTable(
  "stock_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // RECEIPT | ADJUSTMENT
    reason: text("reason").notNull(),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("stock_operations_outlet_idempotency_unique").on(table.outletId, table.idempotencyKey)]
);

/** Append-only ledger. The latest balance_after per item always equals inventory_snapshots.stock_base_unit. */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(), // total order, also inside one transaction
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    inventoryItemId: uuid("inventory_item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // SALE | VOID | RECEIPT | ADJUSTMENT
    deltaBaseUnit: numeric("delta_base_unit", { precision: 12, scale: 4 }).notNull(),
    balanceAfter: numeric("balance_after", { precision: 12, scale: 4 }).notNull(),
    saleId: uuid("sale_id").references(() => sales.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").references(() => stockOperations.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("stock_movements_outlet_seq_idx").on(table.outletId, table.seq),
    index("stock_movements_item_seq_idx").on(table.inventoryItemId, table.seq),
    index("stock_movements_sale_idx").on(table.saleId),
    index("stock_movements_operation_idx").on(table.operationId), // the same for each stock operation
  ]
);

/** Transactional outbox: written with the business change, picked up later by the event dispatcher. */
export const businessEvents = pgTable(
  "business_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // SALE_COMMITTED | SALE_VOIDED | STOCK_RECEIVED | STOCK_ADJUSTED
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    entityVersion: integer("entity_version").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }), // null = not processed yet
  },
  (table) => [
    uniqueIndex("business_events_entity_unique").on(table.type, table.entityId, table.entityVersion),
    index("business_events_pending_idx").on(table.dispatchedAt, table.seq),
  ]
);

/** The stored answer of a write, so a retry with the same key gets that answer instead of a second write. */
export const idempotencyRecords = pgTable(
  "idempotency_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(), // which write, e.g. "plan.create"
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    responseJson: jsonb("response_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("idempotency_records_outlet_scope_key_unique").on(table.outletId, table.scope, table.key)]
);

/** Durable queue between the event dispatcher and the AI job runner (`JobStore` in src/lib/ai/jobs.ts). */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(), // STOCK_CRITICAL | DAILY_REPORT | MONTHLY_REPORT | FORECAST_RISK | PROMO_PLAN
    dedupeKey: text("dedupe_key").notNull(), // the same cause gives the same key, so it never becomes two jobs
    policyVersion: text("policy_version").notNull(),
    state: text("state").notNull().default("QUEUED"), // QUEUED | RUNNING | COMPLETED | RETRY_DELAYED | WAITING_OWNER | BLOCKED | FAILED | CANCELLED
    payloadJson: jsonb("payload_json").notNull(),
    allowedActions: jsonb("allowed_actions").$type<string[]>().notNull(),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    leaseToken: text("lease_token"), // set while RUNNING; only its holder may write results
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    resultRefs: jsonb("result_refs").$type<string[]>().notNull().default([]),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("jobs_outlet_dedupe_unique").on(table.outletId, table.dedupeKey),
    index("jobs_state_due_idx").on(table.state, table.nextAttemptAt),
  ]
);

/** What a job produced, written once per key. */
export const jobArtifacts = pgTable(
  "job_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    artifactKey: text("artifact_key").notNull(),
    artifactType: text("artifact_type").notNull(), // ops_finding | finance_report | promo_brief
    contentJson: jsonb("content_json").notNull(),
    sourceRefs: jsonb("source_refs").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("job_artifacts_outlet_key_unique").on(table.outletId, table.artifactKey)]
);

/** From the moment an item runs low until its stock is healthy again. One open episode per item, one finding per episode. */
export const stockEpisodes = pgTable(
  "stock_episodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    inventoryItemId: uuid("inventory_item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("OPEN"), // OPEN | CLOSED
    availableBaseUnit: numeric("available_base_unit", { precision: 14, scale: 4 }).notNull(), // when it opened
    requiredBaseUnit: numeric("required_base_unit", { precision: 14, scale: 4 }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // The balance that ended it and the line it had to pass, which moves with the recent use.
    closedAvailableBaseUnit: numeric("closed_available_base_unit", { precision: 14, scale: 4 }),
    closedThresholdBaseUnit: numeric("closed_threshold_base_unit", { precision: 14, scale: 4 }),
    // The last event of the check that opened or closed it.
    openedByEventId: uuid("opened_by_event_id").references(() => businessEvents.id, { onDelete: "set null" }),
    closedByEventId: uuid("closed_by_event_id").references(() => businessEvents.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("stock_episodes_open_item_unique")
      .on(table.inventoryItemId)
      .where(sql`${table.status} = 'OPEN'`),
    index("stock_episodes_outlet_idx").on(table.outletId, table.openedAt),
  ]
);

/** Work for the staff of an outlet, from the stock watch or from the owner. Completing one never changes stock. */
export const staffTasks = pgTable(
  "staff_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "cascade" }), // the item to check
    episodeId: uuid("episode_id").references(() => stockEpisodes.id, { onDelete: "set null" }), // set when the stock watch made it
    createdBy: uuid("created_by"), // null = the stock watch
    status: text("status").notNull().default("OPEN"), // OPEN | DONE
    version: integer("version").notNull().default(1),
    note: text("note"),
    observedBaseUnit: numeric("observed_base_unit", { precision: 14, scale: 4 }), // counted by the staff member
    recordedBaseUnit: numeric("recorded_base_unit", { precision: 14, scale: 4 }), // on record at that moment
    completedBy: uuid("completed_by"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("staff_tasks_outlet_idx").on(table.outletId, table.status, table.createdAt),
    // While a check is open, a new shortage of the same item adds no second one.
    uniqueIndex("staff_tasks_open_check_unique")
      .on(table.inventoryItemId)
      .where(sql`${table.status} = 'OPEN' and ${table.createdBy} is null`),
  ]
);

/** The report schedules of an outlet, one per kind. */
export const automations = pgTable(
  "automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(), // DAILY_REPORT | MONTHLY_REPORT
    runAt: text("run_at").notNull(), // HH:MM on the clock of the outlet
    enabled: boolean("enabled").notNull(),
    nextDueAt: timestamp("next_due_at", { withTimezone: true }).notNull(), // only counts while enabled
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastResult: text("last_result"), // REPORTED | NO_DATA
    version: integer("version").notNull().default(1), // of the settings, not of the runs
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("automations_outlet_type_unique").on(table.outletId, table.jobType),
    index("automations_due_idx").on(table.enabled, table.nextDueAt),
  ]
);

/** Actual sales of a closed day or month. Never edited: when the figures of the period change, a new revision is added. */
export const reports = pgTable(
  "reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(), // DAILY_REPORT | MONTHLY_REPORT
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEndExclusive: date("period_end_exclusive", { mode: "string" }).notNull(),
    revision: integer("revision").notNull(),
    trigger: text("trigger").notNull(), // SCHEDULE | MANUAL | CORRECTION
    metricsJson: jsonb("metrics_json").notNull(),
    jobId: uuid("job_id") // the job that adds the AI summary
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("reports_period_revision_unique").on(table.outletId, table.jobType, table.periodStart, table.revision)]
);

/** A link that lets one person in as staff. Only the hash of its token is kept. */
export const staffInvites = pgTable(
  "staff_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("staff_invites_token_unique").on(table.tokenHash), index("staff_invites_outlet_idx").on(table.outletId)]
);

/** An address the owner wants the reports sent to. Nothing goes there until the code from the first email was typed back. */
export const reportRecipients = pgTable(
  "report_recipients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    email: text("email").notNull(), // lower case
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    codeAttempts: integer("code_attempts").notNull().default(0),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("report_recipients_outlet_email_unique").on(table.outletId, table.email)]
);

/** One row per report and address, written before the email is sent, so two runs never send the same report. Failed ones are tried again. */
export const reportDeliveries = pgTable(
  "report_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => reportRecipients.id, { onDelete: "cascade" }),
    status: text("status").notNull(), // SENDING | SENT | FAILED
    attempts: integer("attempts").notNull().default(1),
    providerId: text("provider_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("report_deliveries_unique").on(table.reportId, table.recipientId), index("report_deliveries_recipient_idx").on(table.recipientId, table.updatedAt)]
);

/**
 * What the outlet's own data taught, as calculated evidence (`BusinessInsight` in src/lib/ai/memory.ts). A row is never
 * rewritten: other figures or a later period give a new row, and only `status` and `staleBy` of the old one change.
 * Promo outcomes and stock episodes are not copied here, campaign_evaluations and stock_episodes already hold them.
 */
export const businessInsights = pgTable(
  "business_insights",
  {
    id: text("id").primaryKey(), // from the scope, identity and revision
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // WEEKDAY_WEEKEND_DEMAND
    subjectType: text("subject_type").notNull(), // workspace | offer
    subjectId: text("subject_id").notNull(),
    periodStart: date("period_start").notNull(),
    periodEndExclusive: date("period_end_exclusive").notNull(),
    metricVersion: text("metric_version").notNull(),
    revision: integer("revision").notNull(),
    status: text("status").notNull(), // CURRENT | INSUFFICIENT_DATA | SUPERSEDED | STALE
    method: text("method").notNull(),
    valueJson: jsonb("value_json"), // null = too little data, never a guess
    unit: text("unit").notNull(),
    sampleCount: integer("sample_count").notNull(),
    coverage: doublePrecision("coverage").notNull(),
    sourceKind: text("source_kind").notNull(), // actual | synthetic
    sourceRefs: jsonb("source_refs").notNull(),
    sourceHash: text("source_hash").notNull(), // the same figures give the same hash
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    supersedesId: text("supersedes_id"),
    staleBy: jsonb("stale_by"), // the correction that made it wrong
    producerRunId: text("producer_run_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("business_insights_revision_unique").on(
      table.outletId, table.kind, table.subjectType, table.subjectId, table.metricVersion, table.periodStart, table.periodEndExclusive, table.revision
    ),
    uniqueIndex("business_insights_current_unique")
      .on(table.outletId, table.kind, table.subjectType, table.subjectId, table.metricVersion)
      .where(sql`${table.status} in ('CURRENT', 'INSUFFICIENT_DATA')`),
  ]
);

/** One thread of one user with one agent. Nobody else reads it. */
export const chatConversations = pgTable(
  "chat_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    route: text("route").notNull(), // HQ | FINANCE | OPS | CREATIVE
    source: text("source").notNull(), // RULES = Chat HQ without a model; AI = /api/chat
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("chat_conversations_user_idx").on(table.outletId, table.userId),
    // The rule-based chat keeps one thread per agent; the AI chat may open as many as it likes.
    uniqueIndex("chat_conversations_rules_unique")
      .on(table.outletId, table.userId, table.route)
      .where(sql`${table.source} = 'RULES'`),
  ]
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(), // the turn: a message and its replies
    agent: text("agent"), // null = written by the user
    text: text("text").notNull(),
    status: text("status"), // COMPLETED | AWAITING_INPUT | FAILED; null for the user
    contentJson: jsonb("content_json").notNull(), // cards and steps as they were shown
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("chat_messages_conversation_idx").on(table.conversationId, table.seq)]
);
