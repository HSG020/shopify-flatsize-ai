/**
 * FlatSize AI — Deterministic Unit Conversion, Multi-Country Size Mapping & Fit Recommender
 *
 * Pure TypeScript (erasable syntax — runs directly on Node 22.18+/24+ and compiles cleanly with tsc).
 * Design rule: LLMs only extract raw printed chart values; ALL conversions and size recommendations
 * run deterministically here with zero token cost, zero hallucination, and zero NaN drift.
 */

export type LengthUnit = "cm" | "in";
export type WeightUnit = "kg" | "lbs";
export type ColumnUnit = "none" | LengthUnit | WeightUnit;
export type UnitSystem = "metric" | "imperial";
export type FitPreference = "slim" | "regular" | "loose";

export type ColumnKind =
  | "size_label"
  | "chest"
  | "waist"
  | "hip"
  | "shoulder"
  | "sleeve"
  | "length"
  | "inseam"
  | "thigh"
  | "foot_length"
  | "height"
  | "weight"
  | "other";

export type ChartCategory =
  | "tops"
  | "bottoms"
  | "dresses"
  | "outerwear"
  | "shoes"
  | "kids"
  | "accessories"
  | "other";

export interface ChartColumn {
  key: string;
  label: string;
  kind: ColumnKind;
  unit: ColumnUnit;
}

export interface ChartRow {
  sizeLabel: string;
  /** Strictly aligned 1:1 with non-`size_label` measurement columns. */
  values: Array<string | null>;
}

export interface NormalizedSizeChart {
  chartTitle: string;
  category: ChartCategory;
  sourceUnit: "cm" | "in" | "mixed" | "unknown";
  columns: ChartColumn[];
  rows: ChartRow[];
  fitNote: string;
}

export interface FitInput {
  heightCm?: number;
  weightKg?: number;
  chestCm?: number;
  waistCm?: number;
  hipCm?: number;
  footLengthCm?: number;
  /** Optional imperial inputs (automatically normalized to metric before matching). */
  heightIn?: number;
  weightLbs?: number;
  chestIn?: number;
  waistIn?: number;
  hipIn?: number;
  footLengthIn?: number;
  preference: FitPreference;
}

export interface SizeRecommendation {
  recommendedSize: string;
  alternativeSize: string | null;
  confidence: number;
  matchedDimensions: ColumnKind[];
}

export type SizeRegion = "US" | "UK" | "EU";

export interface MultiCountrySizeEntry {
  intl: string;
  us: string;
  uk: string;
  eu: string;
  chestCm: string;
  chestIn: string;
  waistCm: string;
  waistIn: string;
}

export interface ShoeSizeEntry {
  usMen: string;
  usWomen: string;
  uk: string;
  eu: string;
  footCm: number;
  footIn: number;
}

export const CM_PER_IN = 2.54;
export const LBS_PER_KG = 2.20462262;

const UNIT_SUFFIX_PATTERN = /\s*(cm|in|inch|inches|kg|lbs)\s*$/i;
const NUMBER_PATTERN = /(\d+(?:\.\d+)?)/g;

const DIMENSION_WEIGHTS: Record<string, number> = {
  chest: 0.4,
  waist: 0.35,
  hip: 0.3,
  foot_length: 0.45,
  weight: 0.25,
  height: 0.2,
};

function roundTo(value: number, precision: number): number {
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function formatNumber(value: number, precision: number): string {
  const rounded = roundTo(value, precision);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(precision);
}

export function cmToIn(cm: number, precision = 1): number {
  if (!Number.isFinite(cm)) return NaN;
  return roundTo(cm / CM_PER_IN, precision);
}

export function inToCm(inches: number, precision = 1): number {
  if (!Number.isFinite(inches)) return NaN;
  return roundTo(inches * CM_PER_IN, precision);
}

export function kgToLbs(kg: number, precision = 1): number {
  if (!Number.isFinite(kg)) return NaN;
  return roundTo(kg * LBS_PER_KG, precision);
}

export function lbsToKg(lbs: number, precision = 1): number {
  if (!Number.isFinite(lbs)) return NaN;
  return roundTo(lbs / LBS_PER_KG, precision);
}

/**
 * Convert a single measurement or range string (e.g. "92-96", "36~38", "92 to 96 cm", "<60", "100+")
 * between metric (cm/kg) and imperial (in/lbs). Returns "-" for null/blank cells.
 */
export function convertMeasurement(
  raw: string | null | undefined,
  from: ColumnUnit,
  targetSystem: UnitSystem,
  precision = 1,
): string {
  if (raw == null) return "-";
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "-") return "-";
  if (from === "none") return trimmed;

  const shouldConvertLength =
    (from === "cm" && targetSystem === "imperial") ||
    (from === "in" && targetSystem === "metric");
  const shouldConvertWeight =
    (from === "kg" && targetSystem === "imperial") ||
    (from === "lbs" && targetSystem === "metric");

  const stripped = trimmed.replace(UNIT_SUFFIX_PATTERN, "").trim();
  if (!shouldConvertLength && !shouldConvertWeight) {
    return stripped;
  }

  const factor =
    from === "cm"
      ? 1 / CM_PER_IN
      : from === "in"
        ? CM_PER_IN
        : from === "kg"
          ? LBS_PER_KG
          : 1 / LBS_PER_KG;

  return stripped.replace(NUMBER_PATTERN, (match) => {
    const parsed = Number.parseFloat(match);
    return Number.isFinite(parsed) ? formatNumber(parsed * factor, precision) : match;
  });
}

/**
 * Parse a cell into its numeric midpoint (e.g. "92-96" -> 94, "60+" -> 60, "<50" -> 50).
 * Returns null if no finite number exists.
 */
export function parseRangeCenter(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const matches = String(raw).match(NUMBER_PATTERN);
  if (!matches || matches.length === 0) return null;
  const nums = matches.map((m) => Number.parseFloat(m)).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return null;
  const first = nums[0]!;
  const second = nums[1];
  return second !== undefined ? (first + second) / 2 : first;
}

/**
 * Strip any leading/embedded `size_label` column so measurement columns and `row.values`
 * stay strictly aligned 1:1 across Liquid SSR, storefront JS, and server matching.
 */
export function normalizeMeasurementColumns(chart: NormalizedSizeChart): NormalizedSizeChart {
  const keepIndices: number[] = [];
  const columns: ChartColumn[] = [];

  for (let i = 0; i < chart.columns.length; i++) {
    const col = chart.columns[i]!;
    if (col.kind === "size_label") continue;
    keepIndices.push(i);
    columns.push(col);
  }

  const hadSizeLabelCol = columns.length !== chart.columns.length;
  const rows: ChartRow[] = chart.rows.map((row) => {
    if (hadSizeLabelCol && row.values.length === chart.columns.length) {
      return {
        sizeLabel: row.sizeLabel,
        values: keepIndices.map((idx) => row.values[idx] ?? null),
      };
    }
    return {
      sizeLabel: row.sizeLabel,
      values: columns.map((_, idx) => row.values[idx] ?? null),
    };
  });

  return { ...chart, columns, rows };
}

function toMetricUnitValue(value: number | null, unit: ColumnUnit): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (unit === "in") return value * CM_PER_IN;
  if (unit === "lbs") return value / LBS_PER_KG;
  return value;
}

function normalizeFitInput(input: FitInput): {
  chestCm?: number;
  waistCm?: number;
  hipCm?: number;
  footLengthCm?: number;
  heightCm?: number;
  weightKg?: number;
} {
  const positive = (n: number | undefined): number | undefined =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;

  return {
    chestCm: positive(input.chestCm) ?? (positive(input.chestIn) ? positive(input.chestIn)! * CM_PER_IN : undefined),
    waistCm: positive(input.waistCm) ?? (positive(input.waistIn) ? positive(input.waistIn)! * CM_PER_IN : undefined),
    hipCm: positive(input.hipCm) ?? (positive(input.hipIn) ? positive(input.hipIn)! * CM_PER_IN : undefined),
    footLengthCm:
      positive(input.footLengthCm) ??
      (positive(input.footLengthIn) ? positive(input.footLengthIn)! * CM_PER_IN : undefined),
    heightCm: positive(input.heightCm) ?? (positive(input.heightIn) ? positive(input.heightIn)! * CM_PER_IN : undefined),
    weightKg: positive(input.weightKg) ?? (positive(input.weightLbs) ? positive(input.weightLbs)! / LBS_PER_KG : undefined),
  };
}

/**
 * Deterministic weighted asymmetric distance matcher.
 * - Body measurements (chest/waist/hip/foot_length) automatically take precedence over height/weight.
 * - Slightly penalizes undersized fits (1.35x) more than slightly relaxed fits (0.9x) to reduce returns.
 * - Returns null when the chart is empty or no valid user inputs overlap with chart columns.
 */
export function recommendSize(rawChart: NormalizedSizeChart, input: FitInput): SizeRecommendation | null {
  const chart = normalizeMeasurementColumns(rawChart);
  if (chart.rows.length === 0 || chart.columns.length === 0) return null;

  const metric = normalizeFitInput(input);
  const hasBodyMeasurements =
    metric.chestCm !== undefined ||
    metric.waistCm !== undefined ||
    metric.hipCm !== undefined ||
    metric.footLengthCm !== undefined;

  const prefShift = input.preference === "slim" ? -0.35 : input.preference === "loose" ? 0.45 : 0;

  let best: { idx: number; sizeLabel: string; distance: number; matched: ColumnKind[] } | null = null;

  for (let rowIdx = 0; rowIdx < chart.rows.length; rowIdx++) {
    const row = chart.rows[rowIdx]!;
    let score = 0;
    let totalWeight = 0;
    const matched: ColumnKind[] = [];

    for (let colIdx = 0; colIdx < chart.columns.length; colIdx++) {
      const col = chart.columns[colIdx]!;
      const target =
        col.kind === "chest"
          ? metric.chestCm
          : col.kind === "waist"
            ? metric.waistCm
            : col.kind === "hip"
              ? metric.hipCm
              : col.kind === "foot_length"
                ? metric.footLengthCm
                : col.kind === "height" && !hasBodyMeasurements
                  ? metric.heightCm
                  : col.kind === "weight" && !hasBodyMeasurements
                    ? metric.weightKg
                    : undefined;

      if (target === undefined) continue;
      const cellMetric = toMetricUnitValue(parseRangeCenter(row.values[colIdx]), col.unit);
      if (cellMetric === null || cellMetric <= 0) continue;

      const weight = DIMENSION_WEIGHTS[col.kind] ?? 0.1;
      const relativeDiff = (cellMetric - target) / target;
      const asymmetricPenalty = relativeDiff < 0 ? relativeDiff * 1.35 : relativeDiff * 0.9;

      score += weight * Math.abs(asymmetricPenalty);
      totalWeight += weight;
      matched.push(col.kind);
    }

    const distance = totalWeight > 0 ? score / totalWeight : Number.POSITIVE_INFINITY;
    if (!best || distance < best.distance) {
      best = { idx: rowIdx, sizeLabel: row.sizeLabel, distance, matched };
    }
  }

  if (!best || !Number.isFinite(best.distance)) return null;

  const shiftedIdx = Math.min(chart.rows.length - 1, Math.max(0, Math.round(best.idx + prefShift)));
  const finalRow = chart.rows[shiftedIdx]!;
  const confidence = roundTo(Math.max(0.45, Math.min(0.98, 1 - best.distance * 4)), 2);

  return {
    recommendedSize: finalRow.sizeLabel,
    alternativeSize: shiftedIdx !== best.idx ? best.sizeLabel : null,
    confidence,
    matchedDimensions: best.matched,
  };
}

/**
 * Render an entire chart table converted into the requested unit system (`metric` or `imperial`).
 */
export function convertChart(rawChart: NormalizedSizeChart, targetSystem: UnitSystem, precision = 1): NormalizedSizeChart {
  const chart = normalizeMeasurementColumns(rawChart);
  const columns: ChartColumn[] = chart.columns.map((col) => {
    const nextUnit: ColumnUnit =
      col.unit === "cm" || col.unit === "in"
        ? targetSystem === "imperial"
          ? "in"
          : "cm"
        : col.unit === "kg" || col.unit === "lbs"
          ? targetSystem === "imperial"
            ? "lbs"
            : "kg"
          : "none";
    return { ...col, unit: nextUnit };
  });

  const rows: ChartRow[] = chart.rows.map((row) => ({
    sizeLabel: row.sizeLabel,
    values: chart.columns.map((col, idx) => convertMeasurement(row.values[idx], col.unit, targetSystem, precision)),
  }));

  return { ...chart, columns, rows };
}

/** Reference international apparel conversion maps (CM base converted via exact 2.54 factor). */
export const APPAREL_SIZE_MAP: Readonly<Record<"women" | "men", readonly MultiCountrySizeEntry[]>> = {
  women: [
    { intl: "XS", us: "0-2", uk: "4-6", eu: "32-34", chestCm: "78-82", chestIn: convertMeasurement("78-82", "cm", "imperial"), waistCm: "60-64", waistIn: convertMeasurement("60-64", "cm", "imperial") },
    { intl: "S", us: "4-6", uk: "8-10", eu: "36-38", chestCm: "84-88", chestIn: convertMeasurement("84-88", "cm", "imperial"), waistCm: "66-70", waistIn: convertMeasurement("66-70", "cm", "imperial") },
    { intl: "M", us: "8-10", uk: "12-14", eu: "40-42", chestCm: "90-94", chestIn: convertMeasurement("90-94", "cm", "imperial"), waistCm: "72-76", waistIn: convertMeasurement("72-76", "cm", "imperial") },
    { intl: "L", us: "12-14", uk: "16-18", eu: "44-46", chestCm: "96-102", chestIn: convertMeasurement("96-102", "cm", "imperial"), waistCm: "78-84", waistIn: convertMeasurement("78-84", "cm", "imperial") },
    { intl: "XL", us: "16", uk: "20", eu: "48", chestCm: "104-110", chestIn: convertMeasurement("104-110", "cm", "imperial"), waistCm: "86-92", waistIn: convertMeasurement("86-92", "cm", "imperial") },
    { intl: "XXL", us: "18", uk: "22", eu: "50", chestCm: "112-118", chestIn: convertMeasurement("112-118", "cm", "imperial"), waistCm: "94-100", waistIn: convertMeasurement("94-100", "cm", "imperial") },
  ],
  men: [
    { intl: "XS", us: "34", uk: "34", eu: "44", chestCm: "86-90", chestIn: convertMeasurement("86-90", "cm", "imperial"), waistCm: "71-75", waistIn: convertMeasurement("71-75", "cm", "imperial") },
    { intl: "S", us: "36", uk: "36", eu: "46", chestCm: "91-96", chestIn: convertMeasurement("91-96", "cm", "imperial"), waistCm: "76-81", waistIn: convertMeasurement("76-81", "cm", "imperial") },
    { intl: "M", us: "38-40", uk: "38-40", eu: "48-50", chestCm: "97-102", chestIn: convertMeasurement("97-102", "cm", "imperial"), waistCm: "82-87", waistIn: convertMeasurement("82-87", "cm", "imperial") },
    { intl: "L", us: "42", uk: "42", eu: "52", chestCm: "103-108", chestIn: convertMeasurement("103-108", "cm", "imperial"), waistCm: "88-93", waistIn: convertMeasurement("88-93", "cm", "imperial") },
    { intl: "XL", us: "44", uk: "44", eu: "54", chestCm: "109-114", chestIn: convertMeasurement("109-114", "cm", "imperial"), waistCm: "94-99", waistIn: convertMeasurement("94-99", "cm", "imperial") },
    { intl: "XXL", us: "46", uk: "46", eu: "56", chestCm: "115-122", chestIn: convertMeasurement("115-122", "cm", "imperial"), waistCm: "100-107", waistIn: convertMeasurement("100-107", "cm", "imperial") },
  ],
};

export const SHOE_SIZE_MAP: readonly ShoeSizeEntry[] = [
  { usMen: "6", usWomen: "7.5", uk: "5.5", eu: "38.5", footCm: 24.0, footIn: cmToIn(24.0) },
  { usMen: "7", usWomen: "8.5", uk: "6", eu: "40", footCm: 25.0, footIn: cmToIn(25.0) },
  { usMen: "8", usWomen: "9.5", uk: "7", eu: "41", footCm: 26.0, footIn: cmToIn(26.0) },
  { usMen: "9", usWomen: "10.5", uk: "8", eu: "42.5", footCm: 27.0, footIn: cmToIn(27.0) },
  { usMen: "10", usWomen: "11.5", uk: "9", eu: "44", footCm: 28.0, footIn: cmToIn(28.0) },
  { usMen: "11", usWomen: "12.5", uk: "10", eu: "45", footCm: 29.0, footIn: cmToIn(29.0) },
  { usMen: "12", usWomen: "13.5", uk: "11", eu: "46", footCm: 30.0, footIn: cmToIn(30.0) },
];

/**
 * Look up equivalent US / UK / EU / CM / IN garment size by international label or region label.
 */
export function lookupApparelSize(
  label: string,
  group: "women" | "men" = "men",
): MultiCountrySizeEntry | null {
  const normalized = label.trim().toUpperCase().replace(/\s+/g, "");
  if (!normalized) return null;
  const alias = normalized === "2XL" ? "XXL" : normalized;

  const table = APPAREL_SIZE_MAP[group];
  for (const entry of table) {
    if (
      entry.intl === alias ||
      entry.us === normalized ||
      entry.uk === normalized ||
      entry.eu === normalized
    ) {
      return entry;
    }
  }
  return null;
}

/**
 * Map a foot length in cm or in to the nearest US / UK / EU shoe entry (rounds up when between half sizes).
 */
export function lookupShoeSizeByFootLength(value: number, unit: LengthUnit = "cm"): ShoeSizeEntry | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const cm = unit === "in" ? value * CM_PER_IN : value;
  if (cm < 20 || cm > 34) return null;

  for (const entry of SHOE_SIZE_MAP) {
    if (cm <= entry.footCm + 0.15) return entry;
  }
  return SHOE_SIZE_MAP[SHOE_SIZE_MAP.length - 1] ?? null;
}

/**
 * Convert a single apparel region code (e.g. "M" -> US/UK/EU/CM/IN map) for display tooltips.
 */
export function mapSizeAcrossRegions(
  label: string,
  group: "women" | "men" = "men",
  region?: SizeRegion,
): { US: string; UK: string; EU: string; CM: string; IN: string } | null {
  const entry = lookupApparelSize(label, group);
  if (!entry) return null;
  if (region && !entry[region.toLowerCase() as "us" | "uk" | "eu"]) return null;
  return {
    US: entry.us,
    UK: entry.uk,
    EU: entry.eu,
    CM: entry.chestCm,
    IN: entry.chestIn,
  };
}
