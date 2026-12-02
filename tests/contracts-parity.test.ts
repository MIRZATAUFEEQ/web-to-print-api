import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Strips leading JSDoc banner comments so backend and frontend contract files
 * can document their respective mirror paths while keeping identical code.
 */
function stripHeaderComment(source: string): string {
  return source.replace(/^\/\*[\s\S]*?\*\/\s*/, "").trim();
}

describe("Shared domain contract parity", () => {
  it("matches web-to-print-frontend/src/types/domain.ts identically", () => {
    const apiContractPath = path.resolve(__dirname, "../src/contracts/domain.ts");
    const frontendContractPath = path.resolve(
      __dirname,
      "../../web-to-print-frontend/src/types/domain.ts"
    );

    if (!fs.existsSync(frontendContractPath)) {
      // Skip parity comparison only when backend repo is tested standalone in CI.
      return;
    }

    const apiContent = stripHeaderComment(fs.readFileSync(apiContractPath, "utf8"));
    const frontendContent = stripHeaderComment(
      fs.readFileSync(frontendContractPath, "utf8")
    );

    expect(apiContent).toBe(frontendContent);
  });
});
