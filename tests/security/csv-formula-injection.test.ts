import { describe, expect, it } from "vitest";
import {
  formatRowsAsCsv,
  parseAndConvertShopeeLink,
  sanitizeCsvCell,
} from "../../src/components/converter/converter-engine";

describe("P07-T04 Security QA: Spreadsheet Formula Injection (CSV Injection / DDE)", () => {
  const formulaAttackVectors = [
    { payload: "=1+1", description: "Standard equal formula" },
    {
      payload: "=cmd|' /C calc'!A0",
      description: "DDE command execution via equal",
    },
    { payload: "+12345", description: "Plus operator prefix" },
    { payload: "-2+5", description: "Minus operator prefix" },
    { payload: "@SUM(1, 2)", description: "At-sign formula prefix" },
    {
      payload: "\t=cmd|' /C calc'!A0",
      description: "Tab character followed by formula",
    },
    {
      payload: "\r=cmd|' /C calc'!A0",
      description: "Carriage return followed by formula",
    },
    {
      payload: "   =cmd|' /C calc'!A0",
      description: "Spaces before formula trigger",
    },
    { payload: "   +447123456789", description: "Spaces before plus trigger" },
    { payload: "   -100", description: "Spaces before minus trigger" },
    { payload: "   @echo", description: "Spaces before at-sign trigger" },
  ];

  it("escapes all known spreadsheet formula triggers with a leading apostrophe", () => {
    for (const vector of formulaAttackVectors) {
      const sanitized = sanitizeCsvCell(vector.payload);

      // Must start with quote and apostrophe: "'
      expect(
        sanitized.startsWith("\"'"),
        `Failed to neutralize ${vector.description}: ${sanitized}`,
      ).toBe(true);

      // Must end with quote: "
      expect(sanitized.endsWith('"')).toBe(true);
    }
  });

  it("does not corrupt legitimate safe text or numeric strings without triggers", () => {
    const safeInputs = [
      "123456",
      "Shopee Deal Title",
      "https://shopee.vn/product-i.123.456",
      "product_code_ABC_123",
      "Valid Sub ID",
    ];

    for (const safe of safeInputs) {
      const sanitized = sanitizeCsvCell(safe);
      // Safe values must NOT have a leading apostrophe
      expect(sanitized.startsWith("\"'")).toBe(false);
      expect(sanitized).toBe(`"${safe}"`);
    }
  });

  it("properly neutralizes formula injection inside full CSV export generation", () => {
    const defaultOptions = {
      affiliateId: "17493820019",
      subId: "bonbon_batch",
    };

    const row = parseAndConvertShopeeLink(
      "https://shopee.vn/product-i.111.222",
      defaultOptions,
      "1",
    );

    // Inject formula payloads into various fields
    const maliciousRow = {
      ...row,
      shopId: "=1+1",
      itemId: "+999",
      subId: "@ATTACK",
      selectedModelId: "-888",
      variantWarning: "=cmd|' /C calc'!A0",
    };

    const csvOutput = formatRowsAsCsv([maliciousRow]);
    const lines = csvOutput.split("\n");
    expect(lines).toHaveLength(2); // Header + 1 data line

    const rowFields = lines[1].split(",");
    // shopId (field 1)
    expect(rowFields[1]).toBe('"\'=1+1"');
    // itemId (field 2)
    expect(rowFields[2]).toBe('"\'+999"');
    // subId (field 3)
    expect(rowFields[3]).toBe('"\'@ATTACK"');
    // selectedModelId (field 5)
    expect(rowFields[5]).toBe('"\'-888"');
    // variantWarning (field 10)
    expect(rowFields[10]).toBe("\"'=cmd|' /C calc'!A0\"");
  });
});
