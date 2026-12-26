/**
 * FlatSize AI — Image-to-Size-Chart AI Extractor
 *
 * Model note (2026 Gemini API standard):
 * - Replaces legacy deprecated `gemini-2.5-flash-lite` with `gemini-3.1-flash-lite`
 *   (or `gemini-3.5-flash-lite` via `model` option) on the official `@google/genai` Interactions API.
 * - SHA-256 image hashing guarantees identical factory chart uploads hit cache at $0 API cost.
 * - Defaults safely to offline `mock` mode when no `GEMINI_API_KEY` is provided or `mode: "mock"`
 *   is requested, so local tests and CI never trigger paid external requests.
 */

import { createHash } from "node:crypto";
import {
  normalizeMeasurementColumns,
  type ChartCategory,
  type ColumnKind,
  type ColumnUnit,
  type NormalizedSizeChart,
} from "./size-recommender.ts";

export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
export const ESTIMATED_COST_USD_PER_IMAGE = 0.00031;

export const SIZE_CHART_SYSTEM_PROMPT = `You are a precision garment size-chart extractor for e-commerce stores.
Your ONLY job is to read the uploaded size chart image and transcribe the exact table values into the required JSON schema.

Rules:
1. Transcribe numbers EXACTLY as printed in the image. DO NOT convert cm to inches or inches to cm yourself.
2. Detect the original unit printed in the image: "cm", "in", "mixed", or "unknown". Put each column's unit in \`unit\`.
3. Preserve numeric ranges verbatim (e.g. "92-96", "55-65") as strings; use null for unreadable cells and set \`confidence\` < 0.7.
4. Normalize size labels in row order (e.g. XS, S, M, L, XL, XXL).
5. Classify each column's semantic \`kind\` from the allowed enum and omit size_label from \`columns\`.
6. Ignore watermarks, decorative icons, supplier phone numbers, and WeChat IDs. Put genuine fit advice in \`fitNote\`.
7. If the image is NOT a readable size chart, return \`isValidChart: false\` with a concise \`warning\`.
8. Output valid JSON strictly matching the schema. No markdown fences.`;

export const SIZE_CHART_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "isValidChart",
    "confidence",
    "chartTitle",
    "category",
    "sourceUnit",
    "columns",
    "rows",
    "fitNote",
    "warning",
  ],
  properties: {
    isValidChart: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    chartTitle: { type: "string" },
    category: {
      type: "string",
      enum: ["tops", "bottoms", "dresses", "outerwear", "shoes", "kids", "accessories", "other"],
    },
    sourceUnit: { type: "string", enum: ["cm", "in", "mixed", "unknown"] },
    columns: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "kind", "unit"],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "size_label",
              "chest",
              "waist",
              "hip",
              "shoulder",
              "sleeve",
              "length",
              "inseam",
              "thigh",
              "foot_length",
              "height",
              "weight",
              "other",
            ],
          },
          unit: { type: "string", enum: ["none", "cm", "in", "kg", "lbs"] },
        },
      },
    },
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["sizeLabel", "values"],
        properties: {
          sizeLabel: { type: "string" },
          values: { type: "array", items: { type: ["string", "null"] } },
        },
      },
    },
    fitNote: { type: "string" },
    warning: { type: ["string", "null"] },
  },
} as const;

export interface ExtractedSizeChart extends NormalizedSizeChart {
  isValidChart: boolean;
  confidence: number;
  warning: string | null;
}

export interface ExtractionResult {
  imageHash: string;
  cacheHit: boolean;
  mode: "mock" | "gemini";
  model: string;
  estimatedCostUsd: number;
  needsReview: boolean;
  data: ExtractedSizeChart;
}

export interface ExtractionCacheStore {
  get(hash: string): ExtractedSizeChart | undefined;
  set(hash: string, value: ExtractedSizeChart): void;
}

export interface GeminiClientLike {
  interactions: {
    create(params: Record<string, unknown>): Promise<{ output_text?: string | null }>;
  };
}

export interface ExtractSizeChartOptions {
  imageBytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  mode?: "auto" | "mock" | "gemini";
  model?: string;
  apiKey?: string;
  cache?: ExtractionCacheStore;
  geminiClient?: GeminiClientLike;
  mockPreset?: "tops" | "bottoms" | "blurry" | "invalid";
}

const VALID_CATEGORIES = new Set<ChartCategory>([
  "tops",
  "bottoms",
  "dresses",
  "outerwear",
  "shoes",
  "kids",
  "accessories",
  "other",
]);

const VALID_UNITS = new Set<ColumnUnit>(["none", "cm", "in", "kg", "lbs"]);

const VALID_KINDS = new Set<ColumnKind>([
  "size_label",
  "chest",
  "waist",
  "hip",
  "shoulder",
  "sleeve",
  "length",
  "inseam",
  "thigh",
  "foot_length",
  "height",
  "weight",
  "other",
]);

export function createInMemoryChartCache(): ExtractionCacheStore {
  const store = new Map<string, ExtractedSizeChart>();
  return {
    get: (hash) => store.get(hash),
    set: (hash, value) => {
      store.set(hash, structuredClone(value));
    },
  };
}

export function computeImageSha256(imageBytes: Uint8Array): string {
  return createHash("sha256").update(imageBytes).digest("hex");
}

/**
 * Validate and normalize untrusted JSON returned by Gemini or a mock preset.
 * Throws if structural invariants fail so malformed outputs never enter Shopify Metaobjects.
 */
export function validateExtractedPayload(raw: unknown): ExtractedSizeChart {
  if (!raw || typeof raw !== "object") {
    throw new Error("Extractor returned non-object payload.");
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.isValidChart !== "boolean") {
    throw new Error("Missing boolean field `isValidChart`.");
  }
  if (typeof obj.confidence !== "number" || !Number.isFinite(obj.confidence)) {
    throw new Error("Invalid numeric field `confidence`.");
  }

  const category = VALID_CATEGORIES.has(obj.category as ChartCategory)
    ? (obj.category as ChartCategory)
    : "other";
  const sourceUnit =
    obj.sourceUnit === "cm" || obj.sourceUnit === "in" || obj.sourceUnit === "mixed"
      ? obj.sourceUnit
      : "unknown";

  if (!Array.isArray(obj.columns) || !Array.isArray(obj.rows)) {
    throw new Error("Fields `columns` and `rows` must be arrays.");
  }

  const columns = obj.columns.map((entry, idx) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`Column at index ${idx} is not an object.`);
    }
    const c = entry as Record<string, unknown>;
    if (typeof c.key !== "string" || typeof c.label !== "string") {
      throw new Error(`Column at index ${idx} requires string key and label.`);
    }
    if (!VALID_KINDS.has(c.kind as ColumnKind)) {
      throw new Error(`Invalid column kind: ${String(c.kind)}`);
    }
    if (!VALID_UNITS.has(c.unit as ColumnUnit)) {
      throw new Error(`Invalid column unit: ${String(c.unit)}`);
    }
    return {
      key: c.key.trim(),
      label: c.label.trim(),
      kind: c.kind as ColumnKind,
      unit: c.unit as ColumnUnit,
    };
  });

  const rows = obj.rows.map((entry, idx) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`Row at index ${idx} is not an object.`);
    }
    const r = entry as Record<string, unknown>;
    if (typeof r.sizeLabel !== "string" || !Array.isArray(r.values)) {
      throw new Error(`Row at index ${idx} requires sizeLabel and values array.`);
    }
    return {
      sizeLabel: r.sizeLabel.trim(),
      values: r.values.map((v) => (v == null ? null : String(v).trim())),
    };
  });

  const normalized = normalizeMeasurementColumns({
    chartTitle: typeof obj.chartTitle === "string" ? obj.chartTitle.trim() : "Size Chart",
    category,
    sourceUnit,
    columns,
    rows,
    fitNote: typeof obj.fitNote === "string" ? obj.fitNote.trim() : "",
  });

  return {
    ...normalized,
    isValidChart: obj.isValidChart,
    confidence: Math.max(0, Math.min(1, obj.confidence)),
    warning: typeof obj.warning === "string" && obj.warning.trim() ? obj.warning.trim() : null,
  };
}

function buildMockExtraction(preset: NonNullable<ExtractSizeChartOptions["mockPreset"]>): ExtractedSizeChart {
  if (preset === "invalid") {
    return {
      isValidChart: false,
      confidence: 0.94,
      chartTitle: "",
      category: "other",
      sourceUnit: "unknown",
      columns: [],
      rows: [],
      fitNote: "",
      warning: "Uploaded image does not appear to contain a readable size chart table.",
    };
  }

  if (preset === "bottoms") {
    return {
      isValidChart: true,
      confidence: 0.93,
      chartTitle: "Relaxed Tapered Trousers",
      category: "bottoms",
      sourceUnit: "mixed",
      columns: [
        { key: "waist", label: "Waist", kind: "waist", unit: "cm" },
        { key: "hip", label: "Hip", kind: "hip", unit: "cm" },
        { key: "inseam", label: "Inseam", kind: "inseam", unit: "cm" },
        { key: "weight", label: "Weight", kind: "weight", unit: "kg" },
      ],
      rows: [
        { sizeLabel: "28", values: ["71-74", "92-95", "74", "52-58"] },
        { sizeLabel: "30", values: ["76-79", "97-100", "75", "59-67"] },
        { sizeLabel: "32", values: ["81-84", "102-105", "76", "68-76"] },
        { sizeLabel: "34", values: ["86-89", "107-110", "77", "77-85"] },
        { sizeLabel: "36", values: ["91-95", "112-116", "78", "86-95"] },
      ],
      fitNote: "Mid-rise tapered fit. Size up if between waist measurements.",
      warning: null,
    };
  }

  if (preset === "blurry") {
    return {
      isValidChart: true,
      confidence: 0.62,
      chartTitle: "Factory Knit Sweater",
      category: "tops",
      sourceUnit: "cm",
      columns: [
        { key: "chest", label: "Chest", kind: "chest", unit: "cm" },
        { key: "length", label: "Length", kind: "length", unit: "cm" },
      ],
      rows: [
        { sizeLabel: "S", values: ["96", "64"] },
        { sizeLabel: "M", values: [null, "66"] },
        { sizeLabel: "L", values: ["106", "68"] },
      ],
      fitNote: "",
      warning: "One cell was unreadable due to low contrast. Please review before publishing.",
    };
  }

  return {
    isValidChart: true,
    confidence: 0.96,
    chartTitle: "Heavyweight Organic Cotton Tee",
    category: "tops",
    sourceUnit: "mixed",
    columns: [
      { key: "chest", label: "Chest", kind: "chest", unit: "cm" },
      { key: "shoulder", label: "Shoulder", kind: "shoulder", unit: "cm" },
      { key: "length", label: "Length", kind: "length", unit: "cm" },
      { key: "height", label: "Height", kind: "height", unit: "cm" },
      { key: "weight", label: "Weight", kind: "weight", unit: "kg" },
    ],
    rows: [
      { sizeLabel: "XS", values: ["92-96", "44", "65", "158-165", "45-54"] },
      { sizeLabel: "S", values: ["97-101", "46", "67", "164-171", "54-62"] },
      { sizeLabel: "M", values: ["102-106", "48", "69", "170-177", "62-71"] },
      { sizeLabel: "L", values: ["107-112", "50", "71", "176-183", "71-82"] },
      { sizeLabel: "XL", values: ["113-118", "52", "73", "182-189", "82-93"] },
      { sizeLabel: "XXL", values: ["119-125", "54", "75", "187-195", "93-106"] },
    ],
    fitNote: "Relaxed boxy silhouette. True to size for an everyday drape; size down for a closer fit.",
    warning: null,
  };
}

/**
 * Extract structured size chart JSON from an uploaded image buffer.
 * - Uses SHA-256 content hashing to deduplicate repeat uploads at $0 cost.
 * - Defaults to offline mock mode unless `mode: "gemini"` (or `mode: "auto"` with `apiKey`/`geminiClient`).
 */
export async function extractSizeChartFromImage(
  options: ExtractSizeChartOptions,
): Promise<ExtractionResult> {
  if (!options.imageBytes || options.imageBytes.byteLength === 0) {
    throw new Error("Image buffer cannot be empty.");
  }

  const imageHash = computeImageSha256(options.imageBytes);
  const model = options.model ?? DEFAULT_GEMINI_MODEL;

  const cached = options.cache?.get(imageHash);
  if (cached) {
    return {
      imageHash,
      cacheHit: true,
      mode: options.mode === "gemini" ? "gemini" : "mock",
      model,
      estimatedCostUsd: 0,
      needsReview: !cached.isValidChart || cached.confidence < 0.75,
      data: structuredClone(cached),
    };
  }

  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
  const shouldUseGemini =
    options.mode === "gemini" ||
    (options.mode === "auto" && (Boolean(options.geminiClient) || Boolean(apiKey)));

  let parsed: ExtractedSizeChart;
  let actualMode: "mock" | "gemini";
  let estimatedCostUsd = 0;

  if (shouldUseGemini) {
    let client = options.geminiClient;
    if (!client) {
      if (!apiKey) {
        throw new Error("GEMINI_API_KEY is required when extraction mode is 'gemini'.");
      }
      // Dynamic import keeps offline tests and environments without @google/genai installed working.
      const sdk = (await import("@google/genai")) as {
        GoogleGenAI: new (opts: { apiKey: string }) => GeminiClientLike;
      };
      client = new sdk.GoogleGenAI({ apiKey });
    }

    const base64Data = Buffer.from(options.imageBytes).toString("base64");
    const interaction = await client.interactions.create({
      model,
      store: false,
      system_instruction: SIZE_CHART_SYSTEM_PROMPT,
      input: [
        { type: "image", mime_type: options.mimeType, data: base64Data },
        { type: "text", text: "Extract the size chart table verbatim into the required JSON schema." },
      ],
      response_format: SIZE_CHART_JSON_SCHEMA,
      generation_config: { temperature: 0 },
    });

    if (!interaction.output_text) {
      throw new Error("Gemini returned empty output_text for size chart extraction.");
    }
    parsed = validateExtractedPayload(JSON.parse(interaction.output_text));
    actualMode = "gemini";
    estimatedCostUsd = ESTIMATED_COST_USD_PER_IMAGE;
  } else {
    parsed = validateExtractedPayload(buildMockExtraction(options.mockPreset ?? "tops"));
    actualMode = "mock";
    estimatedCostUsd = 0;
  }

  options.cache?.set(imageHash, parsed);

  return {
    imageHash,
    cacheHit: false,
    mode: actualMode,
    model: actualMode === "gemini" ? model : "mock-offline-v1",
    estimatedCostUsd,
    needsReview: !parsed.isValidChart || parsed.confidence < 0.75,
    data: structuredClone(parsed),
  };
}
