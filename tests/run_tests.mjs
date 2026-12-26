import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  APPAREL_SIZE_MAP,
  cmToIn,
  convertChart,
  convertMeasurement,
  inToCm,
  kgToLbs,
  lbsToKg,
  lookupApparelSize,
  lookupShoeSizeByFootLength,
  mapSizeAcrossRegions,
  normalizeMeasurementColumns,
  parseRangeCenter,
  recommendSize,
} from "../server/size-recommender.ts";

import {
  DEFAULT_GEMINI_MODEL,
  createInMemoryChartCache,
  extractSizeChartFromImage,
  validateExtractedPayload,
} from "../server/size-chart-extractor.ts";

import {
  UNINSTALL_RETENTION_MS,
  createInMemoryWebhookStore,
  handleShopifyWebhook,
  verifyShopifyWebhookHmac,
} from "../server/webhooks.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JS_PATH = path.join(ROOT, "extensions/flatsize-theme-ext/assets/flatsize-widget.js");
const CSS_PATH = path.join(ROOT, "extensions/flatsize-theme-ext/assets/flatsize-widget.css");
const LIQUID_PATH = path.join(ROOT, "extensions/flatsize-theme-ext/blocks/flatsize_chart.liquid");
const TOML_PATH = path.join(ROOT, "shopify.app.toml");
const DEMO_PATH = path.join(ROOT, "preview/demo.html");

const SIZE_ONLY = process.argv.includes("--size-only");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

function signBody(rawBody, secret) {
  return createHmac("sha256", secret).update(rawBody).digest("base64");
}

function makeWebhookRequest({ topic, shop, webhookId, body, secret, hmacOverride }) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers = new Headers({
    "content-type": "application/json",
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": shop,
    "x-shopify-webhook-id": webhookId,
  });
  if (hmacOverride === undefined) {
    headers.set("x-shopify-hmac-sha256", signBody(raw, secret));
  } else if (hmacOverride !== null) {
    headers.set("x-shopify-hmac-sha256", hmacOverride);
  }
  return new Request("https://app.flatsize.example.com/webhooks/compliance", {
    method: "POST",
    headers,
    body: raw,
  });
}

await test("Asset gzip budget: flatsize-widget.js < 6KB & flatsize-widget.css < 3KB", () => {
  const jsBuf = readFileSync(JS_PATH);
  const cssBuf = readFileSync(CSS_PATH);
  const jsGzip = gzipSync(jsBuf, { level: 9 }).byteLength;
  const cssGzip = gzipSync(cssBuf, { level: 9 }).byteLength;

  console.log(`      JS  raw=${jsBuf.byteLength}B  gzip=${jsGzip}B  (limit 6144B)`);
  console.log(`      CSS raw=${cssBuf.byteLength}B  gzip=${cssGzip}B  (limit 3072B)`);

  assert.ok(jsGzip < 6144, `flatsize-widget.js gzip ${jsGzip}B exceeded 6KB limit`);
  assert.ok(cssGzip < 3072, `flatsize-widget.css gzip ${cssGzip}B exceeded 3KB limit`);
});

if (!SIZE_ONLY) {
  await test("Unit conversions: CM/IN & KG/LBS precision, ranges, suffixes, and null safety", () => {
    assert.equal(cmToIn(2.54, 1), 1);
    assert.equal(inToCm(1, 2), 2.54);
    assert.equal(cmToIn(100, 1), 39.4);
    assert.equal(kgToLbs(60, 1), 132.3);
    assert.equal(lbsToKg(132.3, 1), 60);
    assert.ok(Number.isNaN(cmToIn(Number.NaN)));

    assert.equal(convertMeasurement("92-96", "cm", "imperial", 1), "36.2-37.8");
    assert.equal(convertMeasurement("36~38 in", "in", "metric", 1), "91.4~96.5");
    assert.equal(convertMeasurement("<60 kg", "kg", "imperial", 1), "<132.3");
    assert.equal(convertMeasurement("100+ cm", "cm", "imperial", 1), "39.4+");
    assert.equal(convertMeasurement("92 - 96 cm", "cm", "metric", 1), "92 - 96");
    assert.equal(convertMeasurement(null, "cm", "imperial"), "-");
    assert.equal(convertMeasurement("   ", "cm", "imperial"), "-");
    assert.equal(convertMeasurement("38-40", "none", "imperial"), "38-40");

    assert.equal(parseRangeCenter("92-96"), 94);
    assert.equal(parseRangeCenter("100+"), 100);
    assert.equal(parseRangeCenter("N/A"), null);
  });

  await test("Multi-country size mapping: US / UK / EU / CM / IN & shoe lookup", () => {
    const menM = lookupApparelSize("m", "men");
    assert.ok(menM);
    assert.equal(menM.us, "38-40");
    assert.equal(menM.eu, "48-50");
    assert.equal(menM.chestIn, "38.2-40.2");

    const women2xl = lookupApparelSize("2XL", "women");
    assert.ok(women2xl);
    assert.equal(women2xl.intl, "XXL");
    assert.equal(women2xl.uk, "22");

    const regionMap = mapSizeAcrossRegions("L", "men");
    assert.deepEqual(regionMap, {
      US: "42",
      UK: "42",
      EU: "52",
      CM: "103-108",
      IN: "40.6-42.5",
    });

    assert.equal(APPAREL_SIZE_MAP.women.length, 6);
    assert.equal(lookupApparelSize("UNKNOWN", "men"), null);

    const shoe = lookupShoeSizeByFootLength(27.0, "cm");
    assert.ok(shoe);
    assert.equal(shoe.usMen, "9");
    assert.equal(shoe.eu, "42.5");

    const shoeFromIn = lookupShoeSizeByFootLength(10.63, "in");
    assert.ok(shoeFromIn);
    assert.equal(shoeFromIn.usMen, "9");
    assert.equal(lookupShoeSizeByFootLength(12, "cm"), null);
  });

  await test("Recommender: deterministic matching, fit bias, precedence & imperial equivalence", () => {
    const topsChart = {
      chartTitle: "Core Tee",
      category: "tops",
      sourceUnit: "mixed",
      columns: [
        { key: "size", label: "Size", kind: "size_label", unit: "none" },
        { key: "chest", label: "Chest", kind: "chest", unit: "cm" },
        { key: "height", label: "Height", kind: "height", unit: "cm" },
        { key: "weight", label: "Weight", kind: "weight", unit: "kg" },
      ],
      rows: [
        { sizeLabel: "S", values: ["S", "94-98", "162-169", "52-60"] },
        { sizeLabel: "M", values: ["M", "100-104", "169-176", "61-70"] },
        { sizeLabel: "L", values: ["L", "106-112", "176-183", "71-82"] },
        { sizeLabel: "XL", values: ["XL", "114-120", "183-190", "83-94"] },
      ],
      fitNote: "",
    };

    const normalized = normalizeMeasurementColumns(topsChart);
    assert.equal(normalized.columns.length, 3);
    assert.equal(normalized.rows[1].values[0], "100-104");

    const recRegular = recommendSize(topsChart, { heightCm: 173, weightKg: 66, preference: "regular" });
    assert.ok(recRegular);
    assert.equal(recRegular.recommendedSize, "M");
    assert.ok(recRegular.confidence >= 0.45 && recRegular.confidence <= 0.98);
    assert.deepEqual(recRegular.matchedDimensions, ["height", "weight"]);

    // Imperial equivalent should match the exact same size
    const recImperial = recommendSize(topsChart, {
      heightIn: 173 / 2.54,
      weightLbs: 66 * 2.20462262,
      preference: "regular",
    });
    assert.equal(recImperial?.recommendedSize, "M");

    // Loose fit shifts upward
    const recLoose = recommendSize(topsChart, { heightCm: 173, weightKg: 66, preference: "loose" });
    assert.ok(recLoose);
    assert.ok(recLoose.recommendedSize === "M" || recLoose.recommendedSize === "L");

    // Extreme loose bias on XL caps safely at XL
    const recMax = recommendSize(topsChart, { heightCm: 205, weightKg: 120, preference: "loose" });
    assert.equal(recMax?.recommendedSize, "XL");

    // Body chest measurement takes priority over height/weight
    const recChest = recommendSize(topsChart, {
      chestCm: 117,
      heightCm: 165,
      weightKg: 55,
      preference: "regular",
    });
    assert.equal(recChest?.recommendedSize, "XL");
    assert.deepEqual(recChest?.matchedDimensions, ["chest"]);

    // Empty input / empty chart return null safely
    assert.equal(recommendSize(topsChart, { preference: "regular" }), null);
    assert.equal(
      recommendSize({ ...topsChart, rows: [] }, { heightCm: 170, preference: "regular" }),
      null,
    );

    const convertedChart = convertChart(topsChart, "imperial", 1);
    assert.equal(convertedChart.columns[0].unit, "in");
    assert.equal(convertedChart.columns[2].unit, "lbs");
    assert.equal(convertedChart.rows[0].values[0], "37-38.6");
  });

  await test("AI extractor: offline mock, SHA-256 caching, schema validation & injected Gemini contract", async () => {
    const cache = createInMemoryChartCache();
    const imgA = Buffer.from("fake-factory-size-chart-png-bytes-A");
    const imgB = Buffer.from("fake-factory-size-chart-png-bytes-B");

    const first = await extractSizeChartFromImage({
      imageBytes: imgA,
      mimeType: "image/png",
      mode: "mock",
      cache,
      mockPreset: "tops",
    });
    assert.equal(first.mode, "mock");
    assert.equal(first.cacheHit, false);
    assert.equal(first.estimatedCostUsd, 0);
    assert.equal(first.data.isValidChart, true);
    assert.equal(first.needsReview, false);

    // Same bytes hit SHA-256 cache
    const second = await extractSizeChartFromImage({
      imageBytes: imgA,
      mimeType: "image/png",
      mode: "mock",
      cache,
      mockPreset: "bottoms",
    });
    assert.equal(second.cacheHit, true);
    assert.equal(second.imageHash, first.imageHash);
    assert.equal(second.data.chartTitle, first.data.chartTitle);

    // Blurry chart flags needsReview
    const blurry = await extractSizeChartFromImage({
      imageBytes: imgB,
      mimeType: "image/jpeg",
      mode: "mock",
      mockPreset: "blurry",
    });
    assert.equal(blurry.needsReview, true);
    assert.ok(blurry.data.warning);

    // Invalid chart flags needsReview
    const invalid = await extractSizeChartFromImage({
      imageBytes: Buffer.from("cat-photo"),
      mimeType: "image/jpeg",
      mode: "mock",
      mockPreset: "invalid",
    });
    assert.equal(invalid.data.isValidChart, false);
    assert.equal(invalid.needsReview, true);

    // Injected Gemini client verifies exact Interactions API contract & cache prevents 2nd call
    let providerCalls = 0;
    const fakeGemini = {
      interactions: {
        async create(params) {
          providerCalls += 1;
          assert.equal(params.model, DEFAULT_GEMINI_MODEL);
          assert.equal(params.store, false);
          return {
            output_text: JSON.stringify({
              isValidChart: true,
              confidence: 0.91,
              chartTitle: "Gemini Mock Chart",
              category: "tops",
              sourceUnit: "cm",
              columns: [{ key: "chest", label: "Chest", kind: "chest", unit: "cm" }],
              rows: [{ sizeLabel: "M", values: ["100-104"] }],
              fitNote: "",
              warning: null,
            }),
          };
        },
      },
    };
    const geminiCache = createInMemoryChartCache();
    const imgC = Buffer.from("gemini-contract-test-image");
    const g1 = await extractSizeChartFromImage({
      imageBytes: imgC,
      mimeType: "image/png",
      mode: "gemini",
      geminiClient: fakeGemini,
      cache: geminiCache,
    });
    const g2 = await extractSizeChartFromImage({
      imageBytes: imgC,
      mimeType: "image/png",
      mode: "gemini",
      geminiClient: fakeGemini,
      cache: geminiCache,
    });
    assert.equal(providerCalls, 1);
    assert.equal(g1.mode, "gemini");
    assert.equal(g1.cacheHit, false);
    assert.equal(g2.cacheHit, true);
    assert.equal(g2.estimatedCostUsd, 0);

    // Malformed payload rejected
    assert.throws(() => validateExtractedPayload({ bad: true }));
    assert.throws(() =>
      validateExtractedPayload({
        isValidChart: true,
        confidence: 0.9,
        chartTitle: "Bad",
        category: "tops",
        sourceUnit: "cm",
        columns: [{ key: "c", label: "C", kind: "INVALID_KIND", unit: "cm" }],
        rows: [],
        fitNote: "",
        warning: null,
      }),
    );
  });

  await test("Webhooks: HMAC-SHA256 verification blocks forged/tampered/missing signatures (401)", async () => {
    const secret = "shpss_test_secret_flatsize";
    const store = createInMemoryWebhookStore();
    const body = JSON.stringify({ shop_domain: "demo.myshopify.com" });

    assert.equal(verifyShopifyWebhookHmac(Buffer.from(body), signBody(body, secret), secret), true);
    assert.equal(verifyShopifyWebhookHmac(Buffer.from(body + " "), signBody(body, secret), secret), false);
    assert.equal(verifyShopifyWebhookHmac(Buffer.from(body), "short", secret), false);
    assert.equal(verifyShopifyWebhookHmac(Buffer.from(body), null, secret), false);
    assert.equal(verifyShopifyWebhookHmac(Buffer.from(body), signBody(body, "wrong"), secret), false);

    const missingHmacRes = await handleShopifyWebhook(
      makeWebhookRequest({
        topic: "app/uninstalled",
        shop: "demo.myshopify.com",
        webhookId: "wh_missing",
        body,
        secret,
        hmacOverride: null,
      }),
      { clientSecret: secret, store },
    );
    assert.equal(missingHmacRes.status, 401);

    const tamperedRes = await handleShopifyWebhook(
      makeWebhookRequest({
        topic: "app/uninstalled",
        shop: "demo.myshopify.com",
        webhookId: "wh_tampered",
        body: body + "!",
        secret,
        hmacOverride: signBody(body, secret),
      }),
      { clientSecret: secret, store },
    );
    assert.equal(tamperedRes.status, 401);
  });

  await test("Webhooks: idempotent app/uninstalled cleanup & all 3 mandatory GDPR webhooks", async () => {
    const secret = "shpss_gdpr_secret_2026";
    const store = createInMemoryWebhookStore();
    const fixedNow = new Date("2026-12-25T10:00:00.000Z");

    store.shops.set("acme.myshopify.com", {
      shopDomain: "acme.myshopify.com",
      installed: true,
      uninstalledAt: null,
      purgeAfter: null,
      planHandle: "pro-monthly",
      subscriptionId: "gid://shopify/AppSubscription/123",
      subscriptionStatus: "ACTIVE",
    });
    store.sessions.set("acme.myshopify.com", new Set(["sess_1", "sess_2"]));
    store.charts.set("acme.myshopify.com", ["chart_1", "chart_2"]);

    // 1. Uninstall
    const uninstallReq1 = makeWebhookRequest({
      topic: "app/uninstalled",
      shop: "acme.myshopify.com",
      webhookId: "wh_uninstall_1",
      body: { id: 1 },
      secret,
    });
    const res1 = await handleShopifyWebhook(uninstallReq1, {
      clientSecret: secret,
      store,
      now: () => fixedNow,
    });
    assert.equal(res1.status, 200);
    const json1 = await res1.json();
    assert.equal(json1.detail.adminApiCalled, false);
    assert.equal(json1.detail.purgedSessions, 2);

    const shopAfter = store.shops.get("acme.myshopify.com");
    assert.equal(shopAfter?.installed, false);
    assert.equal(shopAfter?.subscriptionStatus, "CANCELLED");
    assert.equal(shopAfter?.subscriptionId, null);
    assert.equal(shopAfter?.planHandle, "cancelled");
    assert.equal(shopAfter?.purgeAfter?.getTime(), fixedNow.getTime() + UNINSTALL_RETENTION_MS);
    assert.equal(store.sessions.has("acme.myshopify.com"), false);
    // Chart kept for 48h reinstall recovery until shop/redact
    assert.equal(store.charts.get("acme.myshopify.com")?.length, 2);

    // Retry same webhookId -> idempotent 200
    const uninstallRetry = makeWebhookRequest({
      topic: "app/uninstalled",
      shop: "acme.myshopify.com",
      webhookId: "wh_uninstall_1",
      body: { id: 1 },
      secret,
    });
    const resRetry = await handleShopifyWebhook(uninstallRetry, {
      clientSecret: secret,
      store,
      now: () => new Date("2026-12-25T10:05:00.000Z"),
    });
    assert.equal(resRetry.status, 200);
    const retryJson = await resRetry.json();
    assert.equal(retryJson.status, "already_processed");
    assert.equal(store.auditLogs.length, 1);

    // 2. GDPR customers/data_request
    const drRes = await handleShopifyWebhook(
      makeWebhookRequest({
        topic: "customers/data_request",
        shop: "acme.myshopify.com",
        webhookId: "wh_dr_1",
        body: { customer: { id: 42 } },
        secret,
      }),
      { clientSecret: secret, store, now: () => fixedNow },
    );
    assert.equal(drRes.status, 200);
    assert.equal((await drRes.json()).detail.storedCustomerPii, false);

    // 3. GDPR customers/redact
    const crRes = await handleShopifyWebhook(
      makeWebhookRequest({
        topic: "customers/redact",
        shop: "acme.myshopify.com",
        webhookId: "wh_cr_1",
        body: { customer: { id: 42 } },
        secret,
      }),
      { clientSecret: secret, store, now: () => fixedNow },
    );
    assert.equal(crRes.status, 200);
    assert.equal((await crRes.json()).detail.deletedCustomerRecords, 0);

    // 4. GDPR shop/redact physically deletes all shop data
    const srRes = await handleShopifyWebhook(
      makeWebhookRequest({
        topic: "shop/redact",
        shop: "acme.myshopify.com",
        webhookId: "wh_sr_1",
        body: { shop_domain: "acme.myshopify.com" },
        secret,
      }),
      { clientSecret: secret, store, now: () => fixedNow },
    );
    assert.equal(srRes.status, 200);
    const srJson = await srRes.json();
    assert.equal(srJson.detail.deletedShopRecord, true);
    assert.equal(srJson.detail.deletedCharts, 2);
    assert.equal(store.shops.has("acme.myshopify.com"), false);
    assert.equal(store.charts.has("acme.myshopify.com"), false);
  });

  await test("Storefront JS runtime logic executes cleanly in sandbox", () => {
    const jsCode = readFileSync(JS_PATH, "utf8");
    const sandbox = { globalThis: {}, Math, Number, String, Array, JSON, parseFloat, isFinite };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(jsCode, sandbox);

    const widget = sandbox.__FlatSizeWidget;
    assert.ok(widget, "FlatSizeWidget API should register");
    assert.equal(widget.convertValue("92-96", "cm", "in", 1), "36.2-37.8");
    assert.equal(widget.convertValue("54-62", "kg", "in", 1), "119-136.7");
    assert.equal(widget.convertValue("36", "in", "cm", 1), "91.4");
    assert.equal(widget.convertValue(null, "cm", "in", 1), "-");

    const rec = widget.recommendSize(
      {
        columns: [
          { key: "height", label: "Height", kind: "height", unit: "cm" },
          { key: "weight", label: "Weight", kind: "weight", unit: "kg" },
        ],
        rows: [
          { sizeLabel: "S", values: ["162-169", "52-60"] },
          { sizeLabel: "M", values: ["170-177", "62-71"] },
          { sizeLabel: "L", values: ["178-185", "72-82"] },
        ],
      },
      { heightCm: 174, weightKg: 67, preference: "regular" },
    );
    assert.equal(rec.recommendedSize, "M");
  });

  await test("Static Shopify 2026 compliance contracts (TOML, Liquid, Demo HTML)", () => {
    const tomlRaw = readFileSync(TOML_PATH, "utf8");
    const tomlActive = tomlRaw
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    assert.match(tomlActive, /api_version\s*=\s*"2026-10"/);
    assert.match(
      tomlActive,
      /^scopes\s*=\s*"read_products,write_products,read_metaobjects,write_metaobjects"$/m,
    );
    assert.doesNotMatch(tomlActive, /read_customers|read_orders|write_themes/);
    assert.match(tomlActive, /customers\/data_request/);
    assert.match(tomlActive, /customers\/redact/);
    assert.match(tomlActive, /shop\/redact/);
    assert.match(tomlActive, /app\/uninstalled/);
    assert.match(tomlActive, /\[metaobjects\.app\.size_chart\]/);
    assert.match(tomlActive, /\[product\.metafields\.app\.size_chart_ref\]/);

    const liquidRaw = readFileSync(LIQUID_PATH, "utf8");
    const liquidActive = liquidRaw.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, "");
    assert.match(liquidActive, /product\.metafields\['\$app'\]\.size_chart_ref\.value/);
    assert.match(liquidActive, /<dialog/);
    assert.match(liquidActive, /closedby="any"/);
    assert.doesNotMatch(liquidActive, /theme\.liquid|ScriptTag|fetch\(/i);

    const js = readFileSync(JS_PATH, "utf8");
    assert.doesNotMatch(js, /\bfetch\s*\(|\beval\s*\(|new\s+Function/);

    const demo = readFileSync(DEMO_PATH, "utf8");
    assert.match(demo, /\.\.\/extensions\/flatsize-theme-ext\/assets\/flatsize-widget\.js/);
    assert.match(demo, /\.\.\/extensions\/flatsize-theme-ext\/assets\/flatsize-widget\.css/);
    const jsonBlocks = [...demo.matchAll(/<script\s+type="application\/json"\s+data-fs-json>([\s\S]*?)<\/script>/g)];
    assert.equal(jsonBlocks.length, 2, "demo.html should embed 2 valid chart JSON payloads");
    for (const match of jsonBlocks) {
      const parsed = JSON.parse(match[1]);
      assert.ok(Array.isArray(parsed.columns) && parsed.columns.length > 0);
      assert.ok(Array.isArray(parsed.rows) && parsed.rows.length > 0);
      for (const row of parsed.rows) {
        assert.equal(row.values.length, parsed.columns.length, `row ${row.sizeLabel} values must align with columns`);
      }
    }
  });
}

console.log(`\nALL ${passed} TESTS PASSED`);
