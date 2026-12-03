import fs from "node:fs";
import path from "node:path";
import type PDFDocument from "pdfkit";

export type BundledFontKey = "SpaceGrotesk" | "Inter" | "JetBrainsMono";

export interface ResolvedBundledFont {
  key: BundledFontKey;
  cssFamily: string;
  filePath: string;
}

const FONT_FILENAMES: Record<BundledFontKey, string> = {
  SpaceGrotesk: "SpaceGrotesk.ttf",
  Inter: "Inter.ttf",
  JetBrainsMono: "JetBrainsMono.ttf",
};

const FONT_CSS_FAMILIES: Record<BundledFontKey, string> = {
  SpaceGrotesk: "Space Grotesk",
  Inter: "Inter",
  JetBrainsMono: "JetBrains Mono",
};

function resolveAssetsFontsDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "assets/fonts"),
    path.resolve(__dirname, "../../../assets/fonts"),
    path.resolve(__dirname, "../../../../assets/fonts"),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }

  return candidates[0] ?? path.resolve(process.cwd(), "assets/fonts");
}

function normalizeFontKey(fontFamily: string | undefined): BundledFontKey {
  const normalized = (fontFamily ?? "")
    .split(",")[0]
    ?.trim()
    .toLowerCase()
    .replace(/["']/g, "");

  if (
    normalized === "space grotesk" ||
    normalized === "spacegrotesk" ||
    normalized === "barlow condensed"
  ) {
    return "SpaceGrotesk";
  }

  if (normalized === "jetbrains mono" || normalized === "jetbrainsmono" || normalized === "monospace") {
    return "JetBrainsMono";
  }

  return "Inter";
}

/**
 * Resolves a designer template font name deterministically to one of the bundled
 * `.ttf` font files shipped inside the API deployment artifact (`assets/fonts/`).
 */
export function resolveBundledFont(fontFamily?: string): ResolvedBundledFont {
  const key = normalizeFontKey(fontFamily);
  const dir = resolveAssetsFontsDir();
  const filePath = path.join(dir, FONT_FILENAMES[key]);
  return {
    key,
    cssFamily: FONT_CSS_FAMILIES[key],
    filePath,
  };
}

/**
 * Lists all existing bundled `.ttf` asset paths for headless `@resvg/resvg-js` rasterization.
 */
export function getBundledFontFiles(): string[] {
  const dir = resolveAssetsFontsDir();
  const paths: string[] = [];
  for (const key of Object.keys(FONT_FILENAMES) as BundledFontKey[]) {
    const filePath = path.join(dir, FONT_FILENAMES[key]);
    if (fs.existsSync(filePath)) {
      paths.push(filePath);
    }
  }
  return paths;
}

/**
 * Registers all bundled `.ttf` font files onto a `PDFKit` document so vector text
 * rendering never depends on OS-installed system fonts.
 */
export function registerBundledFontsOnPdf(doc: InstanceType<typeof PDFDocument>): void {
  const dir = resolveAssetsFontsDir();
  for (const key of Object.keys(FONT_FILENAMES) as BundledFontKey[]) {
    const filePath = path.join(dir, FONT_FILENAMES[key]);
    if (fs.existsSync(filePath)) {
      doc.registerFont(key, filePath);
    }
  }
}
