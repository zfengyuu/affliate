import axe from "axe-core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConverterPage } from "./index";
import { BatchActionsBar } from "@/components/converter/batch-actions-bar";
import {
  parseAndConvertShopeeLink,
  parseBatchInput,
  formatRowsAsCsv,
  formatRowsAsJson,
} from "@/components/converter/converter-engine";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("P03-T07 Converter Engine Pure Unit Tests", () => {
  const defaultOptions = {
    affiliateId: "17493820019",
    subId: "bonbon_batch",
  };

  it("parses valid Shopee long-form product URL and generates an_redir affiliate link", () => {
    const input = "https://shopee.vn/redmi-note-12-i.78946027.47360009741?utm_source=synthetic";
    const row = parseAndConvertShopeeLink(input, defaultOptions, "1");

    expect(row.isValid).toBe(true);
    expect(row.shopId).toBe("78946027");
    expect(row.itemId).toBe("47360009741");
    expect(row.canonicalUrl).toBe("https://shopee.vn/product-i.78946027.47360009741");
    expect(row.affiliateUrl).toBe(
      "https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.78946027.47360009741&affiliate_id=17493820019&sub_id=bonbon_batch",
    );
    expect(row.subId).toBe("bonbon_batch");
    expect(row.attribution).toBe("UNVERIFIED");
    expect(row.variantWarning).toBeUndefined();
  });

  it("parses valid Shopee product path (/product/shopId/itemId) and preserves variant warning", () => {
    const extraParams = encodeURIComponent(JSON.stringify({ display_model_id: "98765" }));
    const input = `https://shopee.vn/product/12345/67890?extraParams=${extraParams}`;
    const row = parseAndConvertShopeeLink(input, defaultOptions, "2");

    expect(row.isValid).toBe(true);
    expect(row.shopId).toBe("12345");
    expect(row.itemId).toBe("67890");
    expect(row.selectedModelId).toBe("98765");
    expect(row.canonicalUrl).toBe("https://shopee.vn/product-i.12345.67890");
    expect(row.variantWarning).toContain("biến thể đã chọn có thể không được bảo toàn");
    expect(row.affiliateUrl).not.toContain("extraParams");
    expect(row.affiliateUrl).not.toContain("display_model_id");
  });

  it("parses nested an_redir link and unpacks origin_link while tracing redirects", () => {
    const origin = "https://shopee.vn/product-i.111.222";
    const anRedir = `https://s.shopee.vn/an_redir?origin_link=${encodeURIComponent(origin)}&affiliate_id=999&sub_id=old`;
    const row = parseAndConvertShopeeLink(anRedir, defaultOptions, "3");

    expect(row.isValid).toBe(true);
    expect(row.shopId).toBe("111");
    expect(row.itemId).toBe("222");
    expect(row.canonicalUrl).toBe("https://shopee.vn/product-i.111.222");
    expect(row.redirects).toBeDefined();
    expect(row.redirects?.length).toBeGreaterThanOrEqual(2);
  });

  it("fails closed on non-Shopee domain with descriptive error", () => {
    const row = parseAndConvertShopeeLink("https://tiki.vn/product-p12345.html", defaultOptions, "4");
    expect(row.isValid).toBe(false);
    expect(row.error).toContain("Tên miền 'tiki.vn' không được hỗ trợ");
    expect(row.affiliateUrl).toBeUndefined();
  });

  it("fails closed on malformed Shopee URL without IDs", () => {
    const row = parseAndConvertShopeeLink("https://shopee.vn/flash_sale", defaultOptions, "5");
    expect(row.isValid).toBe(false);
    expect(row.error).toContain("Không tìm thấy mã cửa hàng");
  });

  it("fails closed on invalid affiliateId policy", () => {
    const row = parseAndConvertShopeeLink(
      "https://shopee.vn/product-i.1.2",
      { affiliateId: "invalid_alpha", subId: "valid_sub" },
      "6",
    );
    expect(row.isValid).toBe(false);
    expect(row.error).toContain("Mã Affiliate ID không hợp lệ");
  });

  it("fails closed on invalid subId policy", () => {
    const row = parseAndConvertShopeeLink(
      "https://shopee.vn/product-i.1.2",
      { affiliateId: "123456", subId: "invalid with space!" },
      "7",
    );
    expect(row.isValid).toBe(false);
    expect(row.error).toContain("Mã sub_id không hợp lệ");
  });

  it("batch parses multi-line text and filters blank lines", () => {
    const text = `
      https://shopee.vn/redmi-note-12-i.100.200

      https://shopee.vn/product/300/400
      invalid text line
    `;
    const rows = parseBatchInput(text, defaultOptions);
    expect(rows).toHaveLength(3);
    expect(rows[0].isValid).toBe(true);
    expect(rows[1].isValid).toBe(true);
    expect(rows[2].isValid).toBe(false);
  });

  it("formats CSV and JSON exports strictly including only valid rows", () => {
    const mixedRows = [
      parseAndConvertShopeeLink("https://shopee.vn/product-i.1.2", defaultOptions, "1"),
      parseAndConvertShopeeLink("https://not-shopee.com/test", defaultOptions, "2"),
    ];

    const csv = formatRowsAsCsv(mixedRows);
    expect(csv).toContain("https://shopee.vn/product-i.1.2");
    expect(csv).not.toContain("https://not-shopee.com/test");

    const json = JSON.parse(formatRowsAsJson(mixedRows));
    expect(json).toHaveLength(1);
    expect(json[0].shopId).toBe("1");
    expect(json[0].itemId).toBe("2");
  });

  it("preserves large numeric variant ID tokens from extraParams without precision loss", () => {
    const largeModelId = "12345678901234567890";
    const rawJson = `{"display_model_id":${largeModelId}}`;
    const url = `https://shopee.vn/product/101/202?extraParams=${encodeURIComponent(rawJson)}`;
    const row = parseAndConvertShopeeLink(url, defaultOptions, "8");

    expect(row.isValid).toBe(true);
    expect(row.selectedModelId).toBe(largeModelId);
    expect(row.variantWarning).toContain("URL chuẩn hoá không giữ lựa chọn mẫu/SKU");
  });

  it("fails closed on malformed or out-of-policy extraParams model IDs (oversized, float, scientific notation)", () => {
    // 21-digit token (exceeds max 20 digits)
    const oversizedUrl = `https://shopee.vn/product/101/202?extraParams=${encodeURIComponent('{"display_model_id":123456789012345678901}')}`;
    const rowOversized = parseAndConvertShopeeLink(oversizedUrl, defaultOptions, "9");
    expect(rowOversized.isValid).toBe(false);
    expect(rowOversized.error).toContain("Mã biến thể");

    // Float token (1.5)
    const floatUrl = `https://shopee.vn/product/101/202?extraParams=${encodeURIComponent('{"display_model_id":1.5}')}`;
    const rowFloat = parseAndConvertShopeeLink(floatUrl, defaultOptions, "10");
    expect(rowFloat.isValid).toBe(false);
    expect(rowFloat.error).toContain("Mã biến thể");

    // Scientific notation (1e3)
    const expUrl = `https://shopee.vn/product/101/202?extraParams=${encodeURIComponent('{"display_model_id":1e3}')}`;
    const rowExp = parseAndConvertShopeeLink(expUrl, defaultOptions, "11");
    expect(rowExp.isValid).toBe(false);
    expect(rowExp.error).toContain("Mã biến thể");

    // Direct display_model_id query on URL (not in extraParams)
    const directUrl = "https://shopee.vn/product/101/202?display_model_id=7";
    const rowDirect = parseAndConvertShopeeLink(directUrl, defaultOptions, "12");
    expect(rowDirect.isValid).toBe(false);
    expect(rowDirect.error).toContain("display_model_id trực tiếp");

    // Nested display_model_id
    const nestedUrl = `https://shopee.vn/product/101/202?extraParams=${encodeURIComponent('{"nested":{"display_model_id":"7"}}')}`;
    const rowNested = parseAndConvertShopeeLink(nestedUrl, defaultOptions, "13");
    expect(rowNested.isValid).toBe(false);
    expect(rowNested.error).toContain("lồng nhau");
  });

  it("strips trailing punctuation from prose URLs in parseBatchInput", () => {
    const prose = `
      Xem sản phẩm: https://shopee.vn/product-i.1.2.
      Xem tại https://shopee.vn/product-i.1.2, giảm giá!
      Kiểm tra (https://shopee.vn/product-i.1.2) ngay!
      Link: "https://shopee.vn/product-i.1.2"
      https://shopee.vn/product-i.1.2;
    `;
    const rows = parseBatchInput(prose, defaultOptions);
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      expect(r.isValid).toBe(true);
      expect(r.shopId).toBe("1");
      expect(r.itemId).toBe("2");
      expect(r.canonicalUrl).toBe("https://shopee.vn/product-i.1.2");
    }
  });
});

describe("P03-T07 Converter Page Integration and Acceptance Tests", () => {
  let writeTextMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: writeTextMock,
      },
      writable: true,
      configurable: true,
    });
  });

  it("AC 1: Preview exposes redirects, IDs, canonical URL, and sub_id", async () => {
    const user = userEvent.setup();
    render(<ConverterPage />);

    const textarea = screen.getByTestId("converter-raw-input");
    const sampleLink = "https://shopee.vn/redmi-note-12-i.78946027.47360009741";
    await user.type(textarea, sampleLink);

    const convertBtn = screen.getByTestId("convert-btn");
    await user.click(convertBtn);

    // Verify row appears
    await waitFor(() => {
      expect(screen.getByTestId("batch-row-1")).toBeTruthy();
    });

    // Verify preview fields
    expect(screen.getByTestId("raw-url-1").textContent).toContain("shopee.vn/redmi-note-12-i.78946027.47360009741");
    expect(screen.getByTestId("ids-preview-1").textContent).toContain("shop_id: 78946027");
    expect(screen.getByTestId("ids-preview-1").textContent).toContain("item_id: 47360009741");
    expect(screen.getByTestId("canonical-url-1").textContent).toBe("https://shopee.vn/product-i.78946027.47360009741");
    expect(screen.getByTestId("affiliate-url-1").textContent).toContain("https://s.shopee.vn/an_redir");
    expect(screen.getByTestId("affiliate-url-1").textContent).toContain("sub_id=bonbon_batch");
    expect(screen.getByTestId("row-attribution-badge-1").textContent).toContain("Chưa xác minh");
  });

  it("AC 2: Bấm copy một link chính xác", async () => {
    render(<ConverterPage initialInput="https://shopee.vn/redmi-note-12-i.78946027.47360009741" />);

    const copyBtn = screen.getByTestId("copy-row-btn-1");
    expect(copyBtn).toBeTruthy();
    expect(copyBtn.getAttribute("disabled")).toBeNull();

    fireEvent.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock).toHaveBeenCalledWith(
      "https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.78946027.47360009741&affiliate_id=17493820019&sub_id=bonbon_batch",
    );
    await waitFor(() => {
      expect(copyBtn.textContent).toContain("Đã chép");
    });
  });

  it("does not show 'Đã chép' when clipboard write fails or rejects", async () => {
    writeTextMock.mockRejectedValueOnce(new Error("Clipboard permission denied"));

    render(<ConverterPage initialInput="https://shopee.vn/product-i.1.2" />);

    const copyBtn = screen.getByTestId("copy-row-btn-1");
    fireEvent.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    // Button text should remain 'Sao chép' and not flip to 'Đã chép'
    expect(copyBtn.textContent).toContain("Sao chép");
    expect(copyBtn.textContent).not.toContain("Đã chép");
  });

  it("AC 2 (Batch): Batch copy all copies exactly all valid links separated by newline", async () => {
    const mixedInput = `https://shopee.vn/product-i.11.22
https://invalid-site.com/xyz
https://shopee.vn/product-i.33.44`;

    render(<ConverterPage initialInput={mixedInput} />);

    const copyAllBtn = screen.getByTestId("copy-all-btn");
    expect(copyAllBtn).toBeTruthy();
    expect(copyAllBtn.getAttribute("disabled")).toBeNull();

    fireEvent.click(copyAllBtn);

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedPayload = writeTextMock.mock.calls[0][0];
    expect(copiedPayload).toContain("product-i.11.22");
    expect(copiedPayload).toContain("product-i.33.44");
    expect(copiedPayload).not.toContain("invalid-site");
    expect(copiedPayload.split("\n")).toHaveLength(2);
  });

  it("AC 3: Disabled action khi failed validation (cannot copy or export invalid rows)", async () => {
    render(<ConverterPage initialInput="https://invalid-domain.com/item/123" />);

    // Row status indicates error
    expect(screen.getByTestId("row-status-invalid-1")).toBeTruthy();
    expect(screen.getByTestId("row-error-1").textContent).toContain("Tên miền 'invalid-domain.com' không được hỗ trợ");

    // Row copy button is disabled
    const rowCopyBtn = screen.getByTestId("copy-row-btn-1");
    expect(rowCopyBtn.getAttribute("disabled")).toBeDefined();

    // Batch actions are disabled when valid count is 0
    const copyAllBtn = screen.getByTestId("copy-all-btn");
    const exportCsvBtn = screen.getByTestId("export-csv-btn");
    const exportJsonBtn = screen.getByTestId("export-json-btn");

    expect(copyAllBtn.getAttribute("disabled")).toBeDefined();
    expect(exportCsvBtn.getAttribute("disabled")).toBeDefined();
    expect(exportJsonBtn.getAttribute("disabled")).toBeDefined();
  });

  it("preserves variant warning on extraParams and displays SKU alert", async () => {
    const extraParams = encodeURIComponent(JSON.stringify({ display_model_id: "55555" }));
    const variantInput = `https://shopee.vn/product/101/202?extraParams=${extraParams}`;

    render(<ConverterPage initialInput={variantInput} />);

    expect(screen.getByTestId("ids-preview-1").textContent).toContain("model_id: 55555");
    expect(screen.getByTestId("row-warning-1").textContent).toContain(
      "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn.",
    );
  });

  it("allows clearing input and resetting batch table", async () => {
    const user = userEvent.setup();
    render(<ConverterPage initialInput="https://shopee.vn/product-i.1.2" />);

    expect(screen.getByTestId("batch-row-1")).toBeTruthy();
    const clearBtn = screen.getByTestId("clear-input-btn");
    await user.click(clearBtn);

    expect(screen.getByTestId("empty-batch-state")).toBeTruthy();
    expect(screen.queryByTestId("batch-row-1")).toBeNull();
  });

  it("allows pasting sample batch links via button", async () => {
    const user = userEvent.setup();
    render(<ConverterPage />);

    const sampleBtn = screen.getByTestId("paste-sample-btn");
    await user.click(sampleBtn);

    expect(screen.getByTestId("batch-row-1")).toBeTruthy();
    expect(screen.getByTestId("summary-valid-badge")).toBeTruthy();
  });

  it("P03-T06 invariant: attribution status remains strictly UNVERIFIED without external evidence", () => {
    render(<ConverterPage initialInput="https://shopee.vn/product-i.777.888" />);

    expect(screen.getByTestId("row-attribution-badge-1").textContent).toContain("Chưa xác minh");
    expect(screen.getByTestId("header-attribution-badge").textContent).toContain("Chưa xác minh");
    expect(screen.getByTestId("unverified-warning")).toBeTruthy();
  });

  it("satisfies WCAG 2.5.3 (Label in Name) on batch action buttons across default and copied states", async () => {
    const { container, rerender } = render(
      <BatchActionsBar
        validCount={3}
        totalCount={5}
        onCopyAll={() => {}}
        onExportCsv={() => {}}
        onExportJson={() => {}}
        copiedAll={false}
      />,
    );

    const normalResult = await axe.run(container, {
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
    expect(normalResult.violations).toEqual([]);

    rerender(
      <BatchActionsBar
        validCount={3}
        totalCount={5}
        onCopyAll={() => {}}
        onExportCsv={() => {}}
        onExportJson={() => {}}
        copiedAll={true}
      />,
    );

    const copiedResult = await axe.run(container, {
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
    expect(copiedResult.violations).toEqual([]);
  });

  it("satisfies WCAG 2.5.3 (Label in Name) on row copy buttons across default and copied states", async () => {
    const { container } = render(<ConverterPage initialInput="https://shopee.vn/product-i.1.2" />);

    // Default state
    const normalResult = await axe.run(container, {
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
    expect(normalResult.violations).toEqual([]);

    // Click row copy button -> enters copied state
    const copyBtn = screen.getByTestId("copy-row-btn-1");
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(copyBtn.textContent).toContain("Đã chép");
    });

    const copiedResult = await axe.run(container, {
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
    expect(copiedResult.violations).toEqual([]);
  });
});
