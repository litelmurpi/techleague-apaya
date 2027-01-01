import { createHash, timingSafeEqual } from "node:crypto";
import { createQuotaLimiter } from "@/lib/ai/jobs";
import { createModelResolver } from "@/lib/ai/models";
import { createReportWorker } from "./report-worker";
import { createStockWorker } from "./stock-worker";
import { after } from "next/server";
import { eq } from "drizzle-orm";
import { OWN_BUSINESS, isPresetKey, type PresetKey } from "@/db/presets";
import { getDb } from "@/db";
import { outlets, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { getSalesAnalytics } from "./analytics";
import { approveDraft, createPromoPlan, listAudit, listDrafts, listPlans, listPurchaseOrders, rejectDraft, reviseDraft } from "./approvals";
import { login } from "./auth";
import { createItem, createOffer, createQuote, getPolicy, listQuotes, readNewBusiness, updateItem, updateOffer, updatePolicy, updateQuote } from "./business-data";
import { createDemoSession, createOwnBusiness, findOwnBusiness, purgeExpiredDemos, resetDemo, switchDemoPreset, switchDemoRole, type IssuedSession } from "./demo";
import { dispatchEvents, queueCounts } from "./dispatcher";
import { createEmailSender } from "./email";
import { ApiError, unauthenticated } from "./errors";
import { recordEvaluation } from "./evaluations";
import { getForecast } from "./forecasts";
import { runHqChat } from "./hq-chat";
import { assertSameOrigin, fail, idempotencyKeyOf, ok, readJson, requestId } from "./http";
import { listInbox, markInboxSeen } from "./inbox";
import { createSale, listCatalog, listPromos, listSales, voidSale } from "./pos";
import { addRecipient, confirmRecipient, deliverScheduledReports, listRecipients, removeRecipient, sendLatestReport } from "./report-email";
import { register } from "./register";
import { listAutomations, listReports, runSchedules, startDemoSchedules, updateAutomation } from "./reports";
import { clearSessionCookieHeader, resolveActor, sessionCookieHeader, type ActorScope } from "./session";
import { adjustStock, listInventory, listMovements, listOpenOrders, receiveStock } from "./stock";
import { acceptInvite, cancelInvite, inviteStaff, listStaff, readInvite, removeStaff } from "./staff";
import { completeTask, createTask, listTasks } from "./tasks";

type Ctx = { id: string };
type RouteHandler = (request: Request, ctx?: Ctx) => Promise<Response>;

/** List envelope from docs/api. Lists are short enough to return whole, so there is no next page yet. */
const page = <T,>(items: T[]) => ({ items, nextCursor: null });

function requirePreset(value: unknown): PresetKey {
  if (isPresetKey(value)) return value;
  throw new ApiError(400, "INVALID_INPUT", "Preset tidak dikenal.", { fieldErrors: { presetKey: "Pilih preset yang tersedia." } });
}

/** Public shape of "who am I". STAFF never receives margin or spending policy. */
async function describeSession(db: Database, actor: ActorScope) {
  const [row] = await db
    .select({ outlet: outlets, workspace: workspaces })
    .from(outlets)
    .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
    .where(eq(outlets.id, actor.outletId));
  const isOwner = actor.role === "OWNER";
  return {
    actor: { userId: actor.userId, role: actor.role, workspaceId: actor.workspaceId, outletId: actor.outletId },
    isDemo: actor.isDemo,
    workspace: { name: row.workspace.name, presetKey: row.workspace.presetKey, expiresAt: row.workspace.expiresAt?.toISOString() ?? null },
    /** The business this visitor made, also while they look at another one. */
    ownBusiness: await findOwnBusiness(db, actor),
    outlet: {
      id: row.outlet.id,
      name: row.outlet.name,
      businessType: row.outlet.businessType,
      timezone: row.outlet.timezone,
      ...(isOwner
        ? { marginThresholdPct: Number(row.outlet.marginThresholdPct), spendingLimitIdr: row.outlet.spendingLimitIdr }
        : {}),
    },
  };
}

/** The scheduler sends `Authorization: Bearer <CRON_SECRET>`. Without a configured secret nobody gets in. */
function assertScheduler(request: Request): void {
  const secret = process.env.CRON_SECRET;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!secret || !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) throw unauthenticated();
}

/**
 * HTTP adapters over the transactional services. All the rules (role, outlet scope, staleness, idempotency)
 * live in the services; this layer only parses input, sets the cookie and wraps responses in the contract envelope.
 */
export function createHandlers(
  getDatabase: () => Promise<Database> = getDb,
  /** Runs work after the response is sent. Tests leave it out and dispatch themselves. */
  afterResponse: (task: () => Promise<unknown>) => void = () => {},
  reportResolver = process.env.AI_REPORT_WORKER_ENABLED === "true" ? createModelResolver() : undefined,
  stockResolver = process.env.AI_STOCK_WORKER_ENABLED === "true" ? createModelResolver() : undefined,
  sendEmail = createEmailSender()
) {
  const reportLimiter = createQuotaLimiter();
  let financeBusy = false;
  const route =
    (opts: { write: boolean }, fn: (c: { request: Request; db: Database; rid: string; ctx?: Ctx }) => Promise<Response>): RouteHandler =>
    async (request, ctx) => {
      const rid = requestId(request);
      try {
        if (opts.write) assertSameOrigin(request);
        return await fn({ request, db: await getDatabase(), rid, ctx });
      } catch (error) {
        return fail(error, rid);
      }
    };

  /** Runs `fn` as the authenticated caller. */
  const authed =
    (opts: { write: boolean }, fn: (c: { request: Request; db: Database; rid: string; actor: ActorScope; ctx?: Ctx }) => Promise<Response>) =>
    route(opts, async (c) => fn({ ...c, actor: await resolveActor(c.db, c.request) }));

  /** The stock write is already committed with its event; if this run is lost, the scheduler picks the event up. */
  const dispatchLater = (db: Database, actor: ActorScope) =>
    afterResponse(() => dispatchEvents(db, { outletId: actor.outletId }).catch((error) => console.error("Event dispatch failed", error)));

  const withSession = async (db: Database, issued: IssuedSession, rid: string) =>
    ok(await describeSession(db, issued.actor), rid, { headers: { "set-cookie": sessionCookieHeader(issued.token) } });

  const withDemo = async (db: Database, issued: IssuedSession, rid: string) => {
    await startDemoSchedules(db, issued.actor.outletId);
    return withSession(db, issued, rid);
  };

  return {
    sessionGet: authed({ write: false }, async ({ db, rid, actor }) => ok(await describeSession(db, actor), rid)),

    demoCreate: route({ write: true }, async ({ request, db, rid }) => {
      const body = await readJson(request);
      return withDemo(db, await createDemoSession(db, requirePreset(body.presetKey ?? "kedai-kopi-senja")), rid);
    }),

    demoPreset: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const { presetKey } = await readJson(request);
      const { created, ...issued } = await switchDemoPreset(db, actor, presetKey === OWN_BUSINESS ? presetKey : requirePreset(presetKey));
      return (created ? withDemo : withSession)(db, issued, rid);
    }),

    /** Also without a session: the visitor then starts with their own business. */
    demoBusiness: route({ write: true }, async ({ request, db, rid }) => {
      const input = readNewBusiness(await readJson(request));
      const actor = await resolveActor(db, request).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      });
      return withSession(db, await createOwnBusiness(db, actor, input), rid);
    }),

    demoReset: authed({ write: true }, async ({ db, rid, actor }) => {
      const { created, ...issued } = await resetDemo(db, actor);
      return (created ? withDemo : withSession)(db, issued, rid);
    }),

    demoRole: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const { role } = await readJson(request);
      if (role !== "OWNER" && role !== "STAFF") {
        throw new ApiError(400, "INVALID_INPUT", "Peran harus OWNER atau STAFF.", { fieldErrors: { role: "OWNER atau STAFF." } });
      }
      return withSession(db, await switchDemoRole(db, actor, role), rid);
    }),

    authLogin: route({ write: true }, async ({ request, db, rid }) => {
      const body = await readJson(request);
      if (typeof body.email !== "string" || typeof body.password !== "string") {
        throw new ApiError(400, "INVALID_INPUT", "Email dan kata sandi wajib diisi.");
      }
      const outletId = typeof body.outletId === "string" ? body.outletId : undefined;
      return withSession(db, await login(db, request, { email: body.email, password: body.password, outletId }), rid);
    }),

    authRegister: route({ write: true }, async ({ request, db, rid }) => withSession(db, await register(db, request, await readJson(request)), rid)),

    inviteRead: route({ write: true }, async ({ request, db, rid }) => ok(await readInvite(db, await readJson(request)), rid)),

    inviteAccept: route({ write: true }, async ({ request, db, rid }) => withSession(db, await acceptInvite(db, request, await readJson(request)), rid)),

    staffList: authed({ write: false }, async ({ db, rid, actor }) => ok(await listStaff(db, actor), rid)),

    staffInvite: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await inviteStaff(db, actor, await readJson(request)), rid)),

    staffInviteCancel: authed({ write: true }, async ({ db, rid, actor, ctx }) => ok(await cancelInvite(db, actor, ctx!.id), rid)),

    staffRemove: authed({ write: true }, async ({ db, rid, actor, ctx }) => ok(await removeStaff(db, actor, ctx!.id), rid)),

    authLogout: route({ write: true }, async ({ rid }) => ok({ signedOut: true }, rid, { headers: { "set-cookie": clearSessionCookieHeader() } })),

    planCreate: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const body = await readJson(request);
      const { offerId, targetQty, priceIdr } = body;
      return ok(await createPromoPlan(db, actor, { offerId, targetQty, priceIdr, idempotencyKey: idempotencyKeyOf(request, body) }), rid, { status: 201 });
    }),

    plansList: authed({ write: false }, async ({ db, rid, actor }) => ok(page(await listPlans(db, actor)), rid)),

    hqChat: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const { clientMessageId, route, message, action } = await readJson(request);
      return ok(await runHqChat(db, actor, { clientMessageId, route, message, action }), rid);
    }),

    draftsList: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const status = new URL(request.url).searchParams.get("status") ?? undefined;
      return ok(page(await listDrafts(db, actor, { status })), rid);
    }),

    purchaseOrdersList: authed({ write: false }, async ({ db, rid, actor }) => ok(page(await listPurchaseOrders(db, actor)), rid)),

    auditList: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const query = new URL(request.url).searchParams;
      const limit = Number(query.get("limit") ?? 100);
      return ok(await listAudit(db, actor, { limit: Number.isFinite(limit) ? limit : 100, cursor: query.get("cursor") ?? undefined }), rid);
    }),

    analyticsGet: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const params = new URL(request.url).searchParams;
      return ok(await getSalesAnalytics(db, actor, { from: params.get("from") ?? undefined, to: params.get("to") ?? undefined }), rid);
    }),

    forecastsGet: authed({ write: false }, async ({ request, db, rid, actor }) =>
      ok(await getForecast(db, actor, { horizon: new URL(request.url).searchParams.get("horizon") ?? undefined }), rid)
    ),

    draftApprove: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      const { replayed, po } = await approveDraft(db, actor, ctx!.id, { idempotencyKey: idempotencyKeyOf(request, body), version: body.version });
      return ok({ ...po, replayed }, rid);
    }),

    draftReject: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      return ok(await rejectDraft(db, actor, ctx!.id, { reason: body.reason, version: body.version }), rid);
    }),

    draftRevise: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      const { priceIdr, targetQty, supplierOverrides } = body;
      return ok(await reviseDraft(db, actor, ctx!.id, { priceIdr, targetQty, supplierOverrides }), rid);
    }),

    planEvaluation: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      const { replayed, evaluation } = await recordEvaluation(db, actor, ctx!.id, {
        source: body.source,
        actualUnitsSold: body.actualUnitsSold,
        posRef: body.posRef,
        idempotencyKey: idempotencyKeyOf(request, body),
        notes: body.notes,
      });
      return ok({ ...evaluation, replayed }, rid);
    }),

    catalogList: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const includeInactive = actor.role === "OWNER" && new URL(request.url).searchParams.get("include") === "inactive";
      return ok(await listCatalog(db, actor, { includeInactive }), rid);
    }),

    offerCreate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await createOffer(db, actor, await readJson(request)), rid, { status: 201 })),
    offerUpdate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await updateOffer(db, actor, await readJson(request)), rid)),
    itemCreate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await createItem(db, actor, await readJson(request)), rid, { status: 201 })),
    itemUpdate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await updateItem(db, actor, await readJson(request)), rid)),
    quotesList: authed({ write: false }, async ({ request, db, rid, actor }) =>
      ok(await listQuotes(db, actor, { itemId: new URL(request.url).searchParams.get("itemId") ?? undefined }), rid)
    ),
    quoteCreate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await createQuote(db, actor, await readJson(request)), rid, { status: 201 })),
    quoteUpdate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await updateQuote(db, actor, await readJson(request)), rid)),
    policyGet: authed({ write: false }, async ({ db, rid, actor }) => ok(await getPolicy(db, actor), rid)),
    policyUpdate: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await updatePolicy(db, actor, await readJson(request)), rid)),

    promosList: authed({ write: false }, async ({ db, rid, actor }) => ok(await listPromos(db, actor), rid)),

    salesList: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const limit = Number(new URL(request.url).searchParams.get("limit") ?? 50);
      return ok(await listSales(db, actor, Number.isFinite(limit) ? limit : 50), rid);
    }),

    saleCreate: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const body = await readJson(request);
      const { replayed, receipt } = await createSale(db, actor, {
        cart: body.cart,
        promoRef: body.promoRef,
        idempotencyKey: idempotencyKeyOf(request, body),
      });
      dispatchLater(db, actor);
      return ok({ ...receipt, replayed }, rid, { status: 201 });
    }),

    saleVoid: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      const { replayed, receipt } = await voidSale(db, actor, ctx!.id, {
        reason: body.reason,
        version: body.version,
        idempotencyKey: idempotencyKeyOf(request, body),
      });
      dispatchLater(db, actor);
      return ok({ ...receipt, replayed }, rid);
    }),

    inventoryList: authed({ write: false }, async ({ db, rid, actor }) => ok(await listInventory(db, actor), rid)),

    movementsList: authed({ write: false }, async ({ request, db, rid, actor }) => {
      const query = new URL(request.url).searchParams;
      const limit = Number(query.get("limit") ?? 50);
      return ok(
        await listMovements(db, actor, { itemId: query.get("itemId") ?? undefined, limit: Number.isFinite(limit) ? limit : 50 }),
        rid
      );
    }),

    openOrders: authed({ write: false }, async ({ db, rid, actor }) => ok(await listOpenOrders(db, actor), rid)),

    stockReceive: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const body = await readJson(request);
      const { items, reason, poRef } = body;
      const result = await receiveStock(db, actor, { items, reason, poRef, idempotencyKey: idempotencyKeyOf(request, body) });
      dispatchLater(db, actor);
      return ok(result, rid, { status: 201 });
    }),

    stockAdjust: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const body = await readJson(request);
      const { items, reason } = body;
      const result = await adjustStock(db, actor, { items, reason, idempotencyKey: idempotencyKeyOf(request, body) });
      dispatchLater(db, actor);
      return ok(result, rid, { status: 201 });
    }),

    inboxList: authed({ write: false }, async ({ db, rid, actor }) => ok(page(await listInbox(db, actor)), rid)),

    inboxSeen: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const { seenAt } = await readJson(request);
      return ok(await markInboxSeen(db, actor, { seenAt }), rid);
    }),

    tasksList: authed({ write: false }, async ({ request, db, rid, actor }) =>
      ok(page(await listTasks(db, actor, { status: new URL(request.url).searchParams.get("status") ?? undefined })), rid)
    ),

    taskCreate: authed({ write: true }, async ({ request, db, rid, actor }) => {
      const body = await readJson(request);
      return ok(await createTask(db, actor, { title: body.title, itemId: body.itemId, idempotencyKey: idempotencyKeyOf(request, body) }), rid, { status: 201 });
    }),

    taskComplete: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => {
      const body = await readJson(request);
      const { version, note, observedQty, unit } = body;
      return ok(await completeTask(db, actor, ctx!.id, { version, note, observedQty, unit, idempotencyKey: idempotencyKeyOf(request, body) }), rid);
    }),

    cronDispatch: route({ write: false }, async ({ request, db, rid }) => {
      assertScheduler(request);
      // Leave time for a worker’s 15-second model timeout and to persist its result.
      const startJobsUntil = performance.now() + 40_000;
      const events = await dispatchEvents(db);
      const schedules = await runSchedules(db);
      const emails = await deliverScheduledReports(db, sendEmail);
      const drain = (worker: ReturnType<typeof createStockWorker>, cooldownUntil?: () => number) => afterResponse(async () => {
        while (performance.now() < startJobsUntil) {
          const wait = (cooldownUntil?.() ?? 0) - Date.now();
          if (wait > 0) {
            if (wait >= startJobsUntil - performance.now()) break;
            await new Promise<void>(resolve => setTimeout(resolve, wait));
            continue;
          }
          // Reserve Finance before the claim increments the attempt counter.
          if (cooldownUntil && financeBusy) break;
          if (cooldownUntil) financeBusy = true;
          const result = await worker.runOnce().finally(() => {
            if (cooldownUntil) financeBusy = false;
          });
          if (result.state === "IDLE" || result.state === "BUSY") break;
        }
      });
      const reportWorker = reportResolver && createReportWorker(db, reportResolver, reportLimiter);
      if (reportWorker) drain(reportWorker, reportWorker.cooldownUntil);
      if (stockResolver) drain(createStockWorker(db, stockResolver));
      const demos = await purgeExpiredDemos(db); // last: the work of outlets in use does not wait for it
      return ok({ ...events, ...schedules, ...emails, ...demos, failedOutlets: events.failedOutlets + schedules.failedOutlets, queue: await queueCounts(db) }, rid);
    }),

    automationsList: authed({ write: false }, async ({ db, rid, actor }) => {
      const { items, stockFindings } = await listAutomations(db, actor);
      return ok({ ...page(items), stockFindings }, rid);
    }),

    automationUpdate: authed({ write: true }, async ({ request, db, rid, actor, ctx }) =>
      ok(await updateAutomation(db, actor, ctx!.id, await readJson(request)), rid)
    ),

    recipientsList: authed({ write: false }, async ({ db, rid, actor }) => ok(await listRecipients(db, actor, sendEmail), rid)),

    recipientAdd: authed({ write: true }, async ({ request, db, rid, actor }) => ok(await addRecipient(db, actor, await readJson(request), sendEmail), rid)),

    recipientConfirm: authed({ write: true }, async ({ request, db, rid, actor, ctx }) => ok(await confirmRecipient(db, actor, ctx!.id, await readJson(request)), rid)),

    recipientSend: authed({ write: true }, async ({ db, rid, actor, ctx }) => ok(await sendLatestReport(db, actor, ctx!.id, sendEmail), rid)),

    recipientRemove: authed({ write: true }, async ({ db, rid, actor, ctx }) => ok(await removeRecipient(db, actor, ctx!.id), rid)),

    reportsList: authed({ write: false }, async ({ request, db, rid, actor }) =>
      ok(page(await listReports(db, actor, Number(new URL(request.url).searchParams.get("limit")))), rid)
    ),
  };
}

export const handlers = createHandlers(getDb, after);
