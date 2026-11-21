import { describe, expect, it } from "vitest";
import {
  formatRowsAsCsv,
  parseAndConvertShopeeLink,
  parseBatchInput,
  sanitizeCsvCell,
} from "./converter-engine";

describe("Converter Batch & Formula Injection Regression Tests", () => {
  const defaultOptions = {
    affiliateId: "17493820019",
    subId: "bonbon_batch",
  };

  it("sanitizes CSV cells starting with spreadsheet formula triggers (=, +, -, @, \\t, \\r)", () => {
    // Formula triggers prepended with '
    expect(sanitizeCsvCell("=cmd|' /C calc'!A0")).toBe(
      "\"'=cmd|' /C calc'!A0\"",
    );
    expect(sanitizeCsvCell("+12345")).toBe('"\'+12345"');
    expect(sanitizeCsvCell("-5+2")).toBe('"\'-5+2"');
    expect(sanitizeCsvCell("@SUM(A1:A10)")).toBe('"\'@SUM(A1:A10)"');
    expect(sanitizeCsvCell("\t=2+5")).toBe('"\'\t=2+5"');
    expect(sanitizeCsvCell("\r=1+1")).toBe('"\'\r=1+1"');

    // Leading whitespace before trigger is also neutralized
    expect(sanitizeCsvCell("   =1+1")).toBe('"\'   =1+1"');
    expect(sanitizeCsvCell("   @SUM(1,2)")).toBe('"\'   @SUM(1,2)"');

    // Normal safe values are quoted without single quote prefix
    expect(sanitizeCsvCell("normal_text")).toBe('"normal_text"');
    expect(sanitizeCsvCell("12345")).toBe('"12345"');
    expect(sanitizeCsvCell("https://shopee.vn/product-i.1.2")).toBe(
      '"https://shopee.vn/product-i.1.2"',
    );

    // Quotes inside values are properly escaped by doubling
    expect(sanitizeCsvCell('text with "quotes"')).toBe(
      '"text with ""quotes"""',
    );

    // Null and undefined produce empty quotes
    expect(sanitizeCsvCell(null)).toBe('""');
    expect(sanitizeCsvCell(undefined)).toBe('""');
  });

  it("formats CSV export strictly including only valid rows and neutralizes formula injection in row fields", () => {
    const validRow = parseAndConvertShopeeLink(
      "https://shopee.vn/product-i.111.222",
      defaultOptions,
      "1",
    );
    // Malicious subId injected with formula trigger
    const rowWithFormula = {
      ...validRow,
      subId: "=cmd|' /C calc'!A0",
      variantWarning: "@MALICIOUS_WARNING",
    };

    const csv = formatRowsAsCsv([rowWithFormula]);
    const lines = csv.split("\n");

    expect(lines).toHaveLength(2); // Header + 1 row
    const rowValues = lines[1].split(",");

    // subId is field index 3 (0: STT, 1: ShopID, 2: ItemID, 3: SubID)
    expect(rowValues[3]).toBe("\"'=cmd|' /C calc'!A0\"");
    // variantWarning is field index 10
    expect(rowValues[10]).toBe('"\'@MALICIOUS_WARNING"');
  });

  it("batch parses multi-line text and filters blank lines", () => {
    const text = `
      https://shopee.vn/product/100/200

      https://shopee.vn/product/300/400
      invalid line without url
    `;
    const rows = parseBatchInput(text, defaultOptions);
    expect(rows).toHaveLength(3);
    expect(rows[0].isValid).toBe(true);
    expect(rows[1].isValid).toBe(true);
    expect(rows[2].isValid).toBe(false);
  });
});
