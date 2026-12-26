/**
 * FlatSize AI — Shopify Webhook HMAC Verification, Idempotent Uninstall & GDPR Handlers
 *
 * Security & 2026 Shopify compliance rules:
 * 1. Verify `X-Shopify-Hmac-Sha256` against the raw byte payload using `crypto.timingSafeEqual`.
 *    Missing/invalid signatures MUST return HTTP 401 Unauthorized.
 * 2. On `app/uninstalled`, NEVER call Shopify Admin API (the shop token is already revoked).
 *    Mark the subscription `CANCELLED` locally, delete active sessions, and schedule data purge.
 * 3. Enforce idempotency via `X-Shopify-Webhook-Id` so retries return 200 without duplicate side effects.
 * 4. Support all 3 mandatory GDPR compliance topics:
 *    - `customers/data_request`
 *    - `customers/redact`
 *    - `shop/redact`
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const UNINSTALL_RETENTION_MS = 48 * 60 * 60 * 1000;

export type SupportedWebhookTopic =
  | "app/uninstalled"
  | "customers/data_request"
  | "customers/redact"
  | "shop/redact";

export interface ShopRecord {
  shopDomain: string;
  installed: boolean;
  uninstalledAt: Date | null;
  purgeAfter: Date | null;
  planHandle: string;
  subscriptionId: string | null;
  subscriptionStatus: "ACTIVE" | "TRIAL" | "CANCELLED" | "FREE";
}

export interface WebhookEventRecord {
  webhookId: string;
  shop: string;
  topic: string;
  processedAt: Date;
}

export interface WebhookStore {
  processedEvents: Map<string, WebhookEventRecord>;
  shops: Map<string, ShopRecord>;
  sessions: Map<string, Set<string>>;
  charts: Map<string, string[]>;
  auditLogs: Array<{
    topic: SupportedWebhookTopic;
    shop: string;
    webhookId: string;
    detail: Record<string, unknown>;
    recordedAt: Date;
  }>;
}

export function createInMemoryWebhookStore(): WebhookStore {
  return {
    processedEvents: new Map(),
    shops: new Map(),
    sessions: new Map(),
    charts: new Map(),
    auditLogs: [],
  };
}

/**
 * Strictly verify Shopify's base64-encoded HMAC-SHA256 header against raw request bytes.
 */
export function verifyShopifyWebhookHmac(
  rawBody: Uint8Array,
  hmacHeader: string | null | undefined,
  clientSecret: string,
): boolean {
  if (!hmacHeader || !clientSecret) return false;
  const trimmedHeader = hmacHeader.trim();
  if (!trimmedHeader) return false;

  const expectedDigest = createHmac("sha256", clientSecret).update(rawBody).digest("base64");
  const expectedBuf = Buffer.from(expectedDigest, "utf8");
  const receivedBuf = Buffer.from(trimmedHeader, "utf8");

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, receivedBuf);
}

function normalizeTopic(rawTopic: string | null): SupportedWebhookTopic | null {
  if (!rawTopic) return null;
  const normalized = rawTopic.trim().toLowerCase();
  if (
    normalized === "app/uninstalled" ||
    normalized === "customers/data_request" ||
    normalized === "customers/redact" ||
    normalized === "shop/redact"
  ) {
    return normalized;
  }
  return null;
}

export interface WebhookHandlerOptions {
  clientSecret: string;
  store: WebhookStore;
  now?: () => Date;
}

/**
 * Framework-agnostic Web Standard Request -> Response handler compatible with
 * React Router v7 actions, Cloudflare Workers, and Node.js HTTP adapters.
 */
export async function handleShopifyWebhook(
  request: Request,
  options: WebhookHandlerOptions,
): Promise<Response> {
  const now = options.now ?? (() => new Date());
  const rawBody = new Uint8Array(await request.arrayBuffer());
  const hmacHeader = request.headers.get("x-shopify-hmac-sha256");

  if (!verifyShopifyWebhookHmac(rawBody, hmacHeader, options.clientSecret)) {
    return new Response(JSON.stringify({ error: "Invalid webhook HMAC signature" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const topic = normalizeTopic(request.headers.get("x-shopify-topic"));
  const shopDomain = (request.headers.get("x-shopify-shop-domain") ?? "").trim().toLowerCase();
  const webhookId = (request.headers.get("x-shopify-webhook-id") ?? "").trim();

  if (!topic || !shopDomain || !webhookId) {
    return new Response(JSON.stringify({ error: "Missing or unsupported webhook metadata headers" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  if (options.store.processedEvents.has(webhookId)) {
    return new Response(JSON.stringify({ ok: true, status: "already_processed", webhookId }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  let payload: Record<string, unknown> = {};
  if (rawBody.byteLength > 0) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(rawBody).toString("utf8"));
      if (parsed && typeof parsed === "object") {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      return new Response(JSON.stringify({ error: "Malformed JSON webhook body" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
  }

  const timestamp = now();
  let detail: Record<string, unknown> = {};

  switch (topic) {
    case "app/uninstalled": {
      const existingShop = options.store.shops.get(shopDomain);
      const purgedSessions = options.store.sessions.get(shopDomain)?.size ?? 0;
      options.store.sessions.delete(shopDomain);

      const purgeAfter = new Date(timestamp.getTime() + UNINSTALL_RETENTION_MS);
      options.store.shops.set(shopDomain, {
        shopDomain,
        installed: false,
        uninstalledAt: existingShop?.uninstalledAt ?? timestamp,
        purgeAfter,
        planHandle: "cancelled",
        subscriptionId: null,
        subscriptionStatus: "CANCELLED",
      });

      detail = {
        action: "uninstall_cleanup",
        purgedSessions,
        subscriptionStatus: "CANCELLED",
        adminApiCalled: false,
        purgeAfter: purgeAfter.toISOString(),
      };
      break;
    }

    case "customers/data_request": {
      // FlatSize AI requests no `read_customers` / `read_orders` scopes and stores zero customer PII.
      const customer =
        payload.customer && typeof payload.customer === "object"
          ? (payload.customer as Record<string, unknown>)
          : {};
      detail = {
        action: "data_request_acknowledged",
        customerId: customer.id ?? null,
        storedCustomerPii: false,
        exportedRecords: [],
      };
      break;
    }

    case "customers/redact": {
      const customer =
        payload.customer && typeof payload.customer === "object"
          ? (payload.customer as Record<string, unknown>)
          : {};
      detail = {
        action: "customer_redact_acknowledged",
        customerId: customer.id ?? null,
        deletedCustomerRecords: 0,
      };
      break;
    }

    case "shop/redact": {
      const hadShop = options.store.shops.delete(shopDomain);
      const deletedSessions = options.store.sessions.get(shopDomain)?.size ?? 0;
      options.store.sessions.delete(shopDomain);
      const deletedCharts = options.store.charts.get(shopDomain)?.length ?? 0;
      options.store.charts.delete(shopDomain);

      detail = {
        action: "shop_redact_completed",
        deletedShopRecord: hadShop,
        deletedSessions,
        deletedCharts,
      };
      break;
    }
  }

  options.store.processedEvents.set(webhookId, {
    webhookId,
    shop: shopDomain,
    topic,
    processedAt: timestamp,
  });

  options.store.auditLogs.push({
    topic,
    shop: shopDomain,
    webhookId,
    detail,
    recordedAt: timestamp,
  });

  return new Response(JSON.stringify({ ok: true, topic, shop: shopDomain, webhookId, detail }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
