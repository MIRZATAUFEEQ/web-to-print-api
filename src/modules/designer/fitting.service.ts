/**
 * Shared deterministic placeholder fitting solver.
 *
 * Pure TypeScript module (zero Node built-ins) designed so the backend API and
 * Next.js interactive designer can compute identical font-size shrink-to-fit,
 * tracking compression, line wrapping, and overflow detection.
 */

export interface FitPlaceholderInput {
  text: string;
  width_mm: number;
  height_mm: number;
  font_family: string;
  shrink_to_fit: boolean;
  min_font_size_pt: number;
  max_font_size_pt: number;
  tracking_min_em: number;
  tracking_max_em: number;
  max_lines: number;
  preferred_font_size_pt?: number | undefined;
  preferred_tracking_em?: number | undefined;
}

export interface FitPlaceholderResult {
  fits: boolean;
  resolved_font_size_pt: number;
  resolved_tracking_em: number;
  lines: string[];
  measured_width_mm: number;
  measured_height_mm: number;
  overflow_reason?: string | undefined;
}

interface FontMetricsProfile {
  averageAdvanceRatio: number;
  lineHeightRatio: number;
  isMonospace: boolean;
}

const MM_PER_PT = 25.4 / 72;
const FLOAT_EPSILON_MM = 0.01;
const FONT_STEP_PT = 0.25;
const TRACKING_STEP_EM = 0.005;

const FONT_METRICS_TABLE: Record<string, FontMetricsProfile> = {
  inter: { averageAdvanceRatio: 0.56, lineHeightRatio: 1.18, isMonospace: false },
  "barlow condensed": {
    averageAdvanceRatio: 0.44,
    lineHeightRatio: 1.12,
    isMonospace: false,
  },
  "jetbrains mono": {
    averageAdvanceRatio: 0.6,
    lineHeightRatio: 1.2,
    isMonospace: true,
  },
  "space grotesk": {
    averageAdvanceRatio: 0.57,
    lineHeightRatio: 1.18,
    isMonospace: false,
  },
  roboto: { averageAdvanceRatio: 0.55, lineHeightRatio: 1.18, isMonospace: false },
  helvetica: { averageAdvanceRatio: 0.55, lineHeightRatio: 1.16, isMonospace: false },
};

const DEFAULT_FONT_METRICS: FontMetricsProfile = {
  averageAdvanceRatio: 0.56,
  lineHeightRatio: 1.18,
  isMonospace: false,
};

function roundMetric(value: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function resolveFontMetrics(fontFamily: string): FontMetricsProfile {
  const primary = fontFamily.split(",")[0]?.trim().toLowerCase().replace(/["']/g, "") ?? "";
  return FONT_METRICS_TABLE[primary] ?? DEFAULT_FONT_METRICS;
}

function getCharacterAdvanceFactor(char: string, profile: FontMetricsProfile): number {
  if (profile.isMonospace) {
    return profile.averageAdvanceRatio;
  }
  if (char === " ") {
    return profile.averageAdvanceRatio * 0.52;
  }
  if ("il1|.,:;'!`".includes(char)) {
    return profile.averageAdvanceRatio * 0.54;
  }
  if ("ftjr()[]{}".includes(char)) {
    return profile.averageAdvanceRatio * 0.68;
  }
  if ("WMmw@%&".includes(char)) {
    return profile.averageAdvanceRatio * 1.42;
  }
  if (char >= "A" && char <= "Z") {
    return profile.averageAdvanceRatio * 1.16;
  }
  if (char >= "0" && char <= "9") {
    return profile.averageAdvanceRatio * 1.02;
  }
  return profile.averageAdvanceRatio;
}

/**
 * Deterministically measures a single line's width in millimetres at a given font size and tracking.
 */
export function measureLineWidthMm(
  line: string,
  fontSizePt: number,
  trackingEm: number,
  fontFamily: string
): number {
  if (line.length === 0) {
    return 0;
  }

  const profile = resolveFontMetrics(fontFamily);
  const emSizeMm = fontSizePt * MM_PER_PT;
  let glyphUnits = 0;

  for (const char of line) {
    glyphUnits += getCharacterAdvanceFactor(char, profile);
  }

  const trackingWidthMm =
    line.length > 1 ? (line.length - 1) * trackingEm * emSizeMm : 0;

  return Math.max(0, glyphUnits * emSizeMm + trackingWidthMm);
}

/**
 * Measures block height in millimetres for a fixed line count.
 */
export function measureBlockHeightMm(
  lineCount: number,
  fontSizePt: number,
  fontFamily: string
): number {
  if (lineCount <= 0) {
    return 0;
  }
  const profile = resolveFontMetrics(fontFamily);
  const singleCapHeightMm = fontSizePt * MM_PER_PT * 0.85;
  if (lineCount === 1) {
    return singleCapHeightMm;
  }
  const lineStepMm = fontSizePt * MM_PER_PT * profile.lineHeightRatio;
  return singleCapHeightMm + (lineCount - 1) * lineStepMm;
}

function wrapParagraphWords(
  paragraph: string,
  maxWidthMm: number,
  fontSizePt: number,
  trackingEm: number,
  fontFamily: string
): string[] {
  const words = paragraph.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [""];
  }

  const lines: string[] = [];
  let currentLine = words[0] ?? "";

  for (let i = 1; i < words.length; i += 1) {
    const nextWord = words[i] ?? "";
    const candidate = `${currentLine} ${nextWord}`;
    const candidateWidth = measureLineWidthMm(candidate, fontSizePt, trackingEm, fontFamily);
    if (candidateWidth <= maxWidthMm + FLOAT_EPSILON_MM) {
      currentLine = candidate;
    } else {
      lines.push(currentLine);
      currentLine = nextWord;
    }
  }

  lines.push(currentLine);
  return lines;
}

function layoutTextLines(
  text: string,
  maxWidthMm: number,
  maxLines: number,
  fontSizePt: number,
  trackingEm: number,
  fontFamily: string
): string[] {
  const rawParagraphs = text.replace(/\r\n/g, "\n").split("\n");
  if (maxLines <= 1) {
    return [rawParagraphs.map((part) => part.trim()).filter(Boolean).join(" ")];
  }

  const wrapped: string[] = [];
  for (const paragraph of rawParagraphs) {
    const lines = wrapParagraphWords(
      paragraph,
      maxWidthMm,
      fontSizePt,
      trackingEm,
      fontFamily
    );
    wrapped.push(...lines);
  }
  return wrapped;
}

interface LayoutEvaluation {
  fits: boolean;
  lines: string[];
  measuredWidthMm: number;
  measuredHeightMm: number;
  reason?: string | undefined;
}

function evaluateCandidate(
  text: string,
  widthMm: number,
  heightMm: number,
  maxLines: number,
  fontSizePt: number,
  trackingEm: number,
  fontFamily: string
): LayoutEvaluation {
  const lines = layoutTextLines(
    text,
    widthMm,
    maxLines,
    fontSizePt,
    trackingEm,
    fontFamily
  );

  const measuredWidthMm = lines.reduce((maxW, line) => {
    const lineW = measureLineWidthMm(line, fontSizePt, trackingEm, fontFamily);
    return lineW > maxW ? lineW : maxW;
  }, 0);

  const measuredHeightMm = measureBlockHeightMm(lines.length, fontSizePt, fontFamily);

  if (lines.length > maxLines) {
    return {
      fits: false,
      lines,
      measuredWidthMm,
      measuredHeightMm,
      reason: `Text wraps to ${lines.length} lines (max allowed: ${maxLines})`,
    };
  }

  if (measuredWidthMm > widthMm + FLOAT_EPSILON_MM) {
    return {
      fits: false,
      lines,
      measuredWidthMm,
      measuredHeightMm,
      reason: `Text width ${roundMetric(measuredWidthMm, 2)}mm exceeds placeholder width ${roundMetric(widthMm, 2)}mm`,
    };
  }

  if (measuredHeightMm > heightMm + FLOAT_EPSILON_MM) {
    return {
      fits: false,
      lines,
      measuredWidthMm,
      measuredHeightMm,
      reason: `Text height ${roundMetric(measuredHeightMm, 2)}mm exceeds placeholder height ${roundMetric(heightMm, 2)}mm`,
    };
  }

  return {
    fits: true,
    lines,
    measuredWidthMm,
    measuredHeightMm,
  };
}

function findOptimalTrackingAtFontSize(
  text: string,
  widthMm: number,
  heightMm: number,
  maxLines: number,
  fontSizePt: number,
  trackingMinEm: number,
  targetTrackingEm: number,
  fontFamily: string
): { trackingEm: number; evaluation: LayoutEvaluation } | null {
  const preferredEval = evaluateCandidate(
    text,
    widthMm,
    heightMm,
    maxLines,
    fontSizePt,
    targetTrackingEm,
    fontFamily
  );
  if (preferredEval.fits) {
    return { trackingEm: targetTrackingEm, evaluation: preferredEval };
  }

  if (trackingMinEm >= targetTrackingEm) {
    return null;
  }

  const tightestEval = evaluateCandidate(
    text,
    widthMm,
    heightMm,
    maxLines,
    fontSizePt,
    trackingMinEm,
    fontFamily
  );
  if (!tightestEval.fits) {
    return null;
  }

  // Step downward from preferred tracking to minimum tracking so text gets
  // only as much compression as required to stay inside the placeholder.
  let tracking = roundMetric(targetTrackingEm - TRACKING_STEP_EM, 4);
  while (tracking > trackingMinEm) {
    const check = evaluateCandidate(
      text,
      widthMm,
      heightMm,
      maxLines,
      fontSizePt,
      tracking,
      fontFamily
    );
    if (check.fits) {
      return { trackingEm: tracking, evaluation: check };
    }
    tracking = roundMetric(tracking - TRACKING_STEP_EM, 4);
  }

  return { trackingEm: trackingMinEm, evaluation: tightestEval };
}

/**
 * Solves font size and tracking deterministically for a bounded template placeholder.
 */
export function fitPlaceholderText(input: FitPlaceholderInput): FitPlaceholderResult {
  const normalizedMinFont = Math.max(1, input.min_font_size_pt);
  const normalizedMaxFont = Math.max(normalizedMinFont, input.max_font_size_pt);
  const normalizedMinTracking = Math.min(input.tracking_min_em, input.tracking_max_em);
  const normalizedMaxTracking = Math.max(input.tracking_min_em, input.tracking_max_em);
  const normalizedMaxLines = Math.max(1, Math.floor(input.max_lines));

  const targetTracking = clamp(
    input.preferred_tracking_em ?? 0,
    normalizedMinTracking,
    normalizedMaxTracking
  );
  const startingFont = clamp(
    input.preferred_font_size_pt ?? normalizedMaxFont,
    normalizedMinFont,
    normalizedMaxFont
  );

  if (input.width_mm <= 0 || input.height_mm <= 0) {
    return {
      fits: false,
      resolved_font_size_pt: roundMetric(normalizedMinFont, 2),
      resolved_tracking_em: roundMetric(normalizedMinTracking, 4),
      lines: [],
      measured_width_mm: 0,
      measured_height_mm: 0,
      overflow_reason: "Placeholder dimensions must be greater than zero",
    };
  }

  const trimmed = input.text.trim();
  if (trimmed.length === 0) {
    return {
      fits: true,
      resolved_font_size_pt: roundMetric(startingFont, 2),
      resolved_tracking_em: roundMetric(targetTracking, 4),
      lines: [],
      measured_width_mm: 0,
      measured_height_mm: 0,
    };
  }

  if (!input.shrink_to_fit) {
    const fixedEval = evaluateCandidate(
      trimmed,
      input.width_mm,
      input.height_mm,
      normalizedMaxLines,
      startingFont,
      targetTracking,
      input.font_family
    );
    return {
      fits: fixedEval.fits,
      resolved_font_size_pt: roundMetric(startingFont, 2),
      resolved_tracking_em: roundMetric(targetTracking, 4),
      lines: fixedEval.lines,
      measured_width_mm: roundMetric(fixedEval.measuredWidthMm, 3),
      measured_height_mm: roundMetric(fixedEval.measuredHeightMm, 3),
      ...(fixedEval.reason !== undefined ? { overflow_reason: fixedEval.reason } : {}),
    };
  }

  // Binary search the largest font size step inside [min, startingFont] where
  // even tracking_min_em allows the text to fit, then refine tracking upward.
  const minUnits = Math.round(normalizedMinFont / FONT_STEP_PT);
  const maxUnits = Math.round(startingFont / FONT_STEP_PT);

  const minCheck = findOptimalTrackingAtFontSize(
    trimmed,
    input.width_mm,
    input.height_mm,
    normalizedMaxLines,
    normalizedMinFont,
    normalizedMinTracking,
    targetTracking,
    input.font_family
  );

  if (!minCheck) {
    const failedMinEval = evaluateCandidate(
      trimmed,
      input.width_mm,
      input.height_mm,
      normalizedMaxLines,
      normalizedMinFont,
      normalizedMinTracking,
      input.font_family
    );
    return {
      fits: false,
      resolved_font_size_pt: roundMetric(normalizedMinFont, 2),
      resolved_tracking_em: roundMetric(normalizedMinTracking, 4),
      lines: failedMinEval.lines,
      measured_width_mm: roundMetric(failedMinEval.measuredWidthMm, 3),
      measured_height_mm: roundMetric(failedMinEval.measuredHeightMm, 3),
      overflow_reason:
        failedMinEval.reason ??
        `Text cannot fit at minimum font size ${roundMetric(normalizedMinFont, 2)}pt`,
    };
  }

  let low = minUnits;
  let high = maxUnits;
  let bestFontSize = normalizedMinFont;
  let bestSolution = minCheck;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidateFontSize = clamp(
      roundMetric(mid * FONT_STEP_PT, 2),
      normalizedMinFont,
      startingFont
    );
    const solution = findOptimalTrackingAtFontSize(
      trimmed,
      input.width_mm,
      input.height_mm,
      normalizedMaxLines,
      candidateFontSize,
      normalizedMinTracking,
      targetTracking,
      input.font_family
    );

    if (solution) {
      bestFontSize = candidateFontSize;
      bestSolution = solution;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  // Also check exact startingFont (in case startingFont is not on FONT_STEP_PT boundary).
  if (startingFont > bestFontSize) {
    const exactTopSolution = findOptimalTrackingAtFontSize(
      trimmed,
      input.width_mm,
      input.height_mm,
      normalizedMaxLines,
      startingFont,
      normalizedMinTracking,
      targetTracking,
      input.font_family
    );
    if (exactTopSolution) {
      bestFontSize = startingFont;
      bestSolution = exactTopSolution;
    }
  }

  return {
    fits: true,
    resolved_font_size_pt: roundMetric(bestFontSize, 2),
    resolved_tracking_em: roundMetric(bestSolution.trackingEm, 4),
    lines: bestSolution.evaluation.lines,
    measured_width_mm: roundMetric(bestSolution.evaluation.measuredWidthMm, 3),
    measured_height_mm: roundMetric(bestSolution.evaluation.measuredHeightMm, 3),
  };
}
