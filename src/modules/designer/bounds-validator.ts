import type {
  DesignerDocument,
  DesignerElement,
  PlaceholderRule,
} from "../../contracts/domain";
import { fitPlaceholderText, type FitPlaceholderResult } from "./fitting.service";

export interface RotatedBoundingBoxMm {
  min_x_mm: number;
  max_x_mm: number;
  min_y_mm: number;
  max_y_mm: number;
}

export interface PrintableSafeBoundsMm {
  safe_left_mm: number;
  safe_top_mm: number;
  safe_right_mm: number;
  safe_bottom_mm: number;
}

export interface BoundsViolation {
  element_id: string | null;
  code:
    | "INVALID_CANVAS_BOUNDS"
    | "DIMENSION_MISMATCH"
    | "OUT_OF_SAFE_AREA"
    | "MISSING_REQUIRED_PLACEHOLDER"
    | "PLACEHOLDER_TEXT_OVERFLOW";
  path: string;
  message: string;
}

export interface ValidateDesignerDocumentInput {
  document: DesignerDocument;
  placeholders?: readonly PlaceholderRule[] | undefined;
  expected_width_mm?: number | undefined;
  expected_height_mm?: number | undefined;
  minimum_safe_margin_mm?: number | undefined;
}

export interface ValidateDesignerDocumentResult {
  valid: boolean;
  safe_bounds_mm: PrintableSafeBoundsMm;
  violations: BoundsViolation[];
  fitted_placeholders: Record<string, FitPlaceholderResult>;
}

const BOUNDS_TOLERANCE_MM = 0.05;

function roundMm(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes the axis-aligned bounding box of a rectangle rotated around its center.
 */
export function computeRotatedElementBounds(
  element: Pick<DesignerElement, "x_mm" | "y_mm" | "width_mm" | "height_mm" | "rotation_deg">
): RotatedBoundingBoxMm {
  const cx = element.x_mm + element.width_mm / 2;
  const cy = element.y_mm + element.height_mm / 2;
  const angleRad = (element.rotation_deg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angleRad));
  const sin = Math.abs(Math.sin(angleRad));

  const halfWidth = (element.width_mm / 2) * cos + (element.height_mm / 2) * sin;
  const halfHeight = (element.width_mm / 2) * sin + (element.height_mm / 2) * cos;

  return {
    min_x_mm: roundMm(cx - halfWidth),
    max_x_mm: roundMm(cx + halfWidth),
    min_y_mm: roundMm(cy - halfHeight),
    max_y_mm: roundMm(cy + halfHeight),
  };
}

/**
 * Validates all canvas geometry, safe margins, required placeholders, and text fitting.
 */
export function validateDesignerDocumentBounds(
  input: ValidateDesignerDocumentInput
): ValidateDesignerDocumentResult {
  const { document } = input;
  const violations: BoundsViolation[] = [];
  const fittedPlaceholders: Record<string, FitPlaceholderResult> = {};

  const safeBounds: PrintableSafeBoundsMm = {
    safe_left_mm: roundMm(document.safe_margin_mm),
    safe_top_mm: roundMm(document.safe_margin_mm),
    safe_right_mm: roundMm(document.width_mm - document.safe_margin_mm),
    safe_bottom_mm: roundMm(document.height_mm - document.safe_margin_mm),
  };

  if (
    document.width_mm <= 0 ||
    document.height_mm <= 0 ||
    document.bleed_mm < 0 ||
    document.safe_margin_mm < 0 ||
    safeBounds.safe_right_mm <= safeBounds.safe_left_mm ||
    safeBounds.safe_bottom_mm <= safeBounds.safe_top_mm
  ) {
    violations.push({
      element_id: null,
      code: "INVALID_CANVAS_BOUNDS",
      path: "design_json",
      message: "Document dimensions and safe_margin_mm do not form a valid printable area",
    });
  }

  if (
    input.minimum_safe_margin_mm !== undefined &&
    document.safe_margin_mm + BOUNDS_TOLERANCE_MM < input.minimum_safe_margin_mm
  ) {
    violations.push({
      element_id: null,
      code: "INVALID_CANVAS_BOUNDS",
      path: "design_json.safe_margin_mm",
      message: `safe_margin_mm (${document.safe_margin_mm}mm) cannot be smaller than division safe margin (${input.minimum_safe_margin_mm}mm)`,
    });
  }

  if (
    input.expected_width_mm !== undefined &&
    Math.abs(document.width_mm - input.expected_width_mm) > BOUNDS_TOLERANCE_MM
  ) {
    violations.push({
      element_id: null,
      code: "DIMENSION_MISMATCH",
      path: "design_json.width_mm",
      message: `design_json.width_mm (${document.width_mm}mm) must match configured width_mm (${input.expected_width_mm}mm)`,
    });
  }

  if (
    input.expected_height_mm !== undefined &&
    Math.abs(document.height_mm - input.expected_height_mm) > BOUNDS_TOLERANCE_MM
  ) {
    violations.push({
      element_id: null,
      code: "DIMENSION_MISMATCH",
      path: "design_json.height_mm",
      message: `design_json.height_mm (${document.height_mm}mm) must match configured height_mm (${input.expected_height_mm}mm)`,
    });
  }

  const placeholderByKey = new Map<string, PlaceholderRule>();
  for (const rule of input.placeholders ?? []) {
    placeholderByKey.set(rule.key, rule);
  }

  const presentPlaceholderKeys = new Set<string>();

  document.elements.forEach((element, index) => {
    const basePath = `design_json.elements.${index}`;

    if (element.width_mm <= 0 || element.height_mm <= 0) {
      violations.push({
        element_id: element.id,
        code: "INVALID_CANVAS_BOUNDS",
        path: basePath,
        message: `Element '${element.id}' width_mm and height_mm must be positive`,
      });
      return;
    }

    const rotated = computeRotatedElementBounds(element);
    if (
      rotated.min_x_mm < safeBounds.safe_left_mm - BOUNDS_TOLERANCE_MM ||
      rotated.min_y_mm < safeBounds.safe_top_mm - BOUNDS_TOLERANCE_MM ||
      rotated.max_x_mm > safeBounds.safe_right_mm + BOUNDS_TOLERANCE_MM ||
      rotated.max_y_mm > safeBounds.safe_bottom_mm + BOUNDS_TOLERANCE_MM
    ) {
      violations.push({
        element_id: element.id,
        code: "OUT_OF_SAFE_AREA",
        path: basePath,
        message:
          `Element '${element.id}' (${rotated.min_x_mm}..${rotated.max_x_mm}mm x ` +
          `${rotated.min_y_mm}..${rotated.max_y_mm}mm) falls outside printable safe zone ` +
          `(${safeBounds.safe_left_mm}..${safeBounds.safe_right_mm}mm x ` +
          `${safeBounds.safe_top_mm}..${safeBounds.safe_bottom_mm}mm)`,
      });
    }

    const rule = element.placeholder_key
      ? placeholderByKey.get(element.placeholder_key)
      : undefined;

    if (element.placeholder_key) {
      const hasContent =
        element.type === "logo"
          ? Boolean(element.asset_path?.trim())
          : Boolean(element.text?.trim());
      if (hasContent) {
        presentPlaceholderKeys.add(element.placeholder_key);
      }
    }

    if (element.type === "text" || element.type === "variable_text") {
      const textValue = element.text ?? "";
      const minFont = rule?.min_font_size_pt ?? Math.min(6, element.font_size_pt ?? 12);
      const maxFont = rule?.max_font_size_pt ?? Math.max(minFont, element.font_size_pt ?? 24);
      const trackingMin = rule?.tracking_min_em ?? -0.05;
      const trackingMax = rule?.tracking_max_em ?? 0.25;
      const maxLines = rule?.max_lines ?? 6;
      const shrinkToFit = rule?.shrink_to_fit ?? true;
      const fontFamily = element.font_family ?? rule?.font_family ?? "Inter";

      const fit = fitPlaceholderText({
        text: textValue,
        width_mm: element.width_mm,
        height_mm: element.height_mm,
        font_family: fontFamily,
        shrink_to_fit: shrinkToFit,
        min_font_size_pt: minFont,
        max_font_size_pt: maxFont,
        tracking_min_em: trackingMin,
        tracking_max_em: trackingMax,
        max_lines: maxLines,
        preferred_font_size_pt: element.font_size_pt,
        preferred_tracking_em: element.tracking_em,
      });

      const key = element.placeholder_key ?? element.id;
      fittedPlaceholders[key] = fit;

      if (!fit.fits) {
        violations.push({
          element_id: element.id,
          code: "PLACEHOLDER_TEXT_OVERFLOW",
          path: `${basePath}.text`,
          message:
            fit.overflow_reason ??
            `Text in element '${element.id}' overflows its placeholder bounds`,
        });
      }
    }
  });

  for (const rule of input.placeholders ?? []) {
    if (rule.required && !presentPlaceholderKeys.has(rule.key)) {
      violations.push({
        element_id: null,
        code: "MISSING_REQUIRED_PLACEHOLDER",
        path: "design_json.elements",
        message: `Required template placeholder '${rule.label}' (${rule.key}) cannot be empty`,
      });
    }
  }

  return {
    valid: violations.length === 0,
    safe_bounds_mm: safeBounds,
    violations,
    fitted_placeholders: fittedPlaceholders,
  };
}
