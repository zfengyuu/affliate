import { useState, useMemo } from "react";
import {
  type AttributionRecord,
  ATTRIBUTION_STATUS_METADATA,
  createUnverifiedAttribution,
  isValidAttributionRecord,
  VerifiedAttributionStatus as StatusEnum,
} from "@bonbon/contracts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AttributionBadge } from "./attribution-badge";
import { AttributionEvidenceCard } from "./attribution-evidence-card";
import { BookOpen } from "lucide-react";

import type { ConvertedRow } from "@/components/converter/types";
import {
  parseBatchInput,
  formatRowsAsCsv,
  formatRowsAsJson,
} from "@/components/converter/converter-engine";
import { BatchInputPanel } from "@/components/converter/batch-input-panel";
import { BatchActionsBar } from "@/components/converter/batch-actions-bar";
import { BatchRowTable } from "@/components/converter/batch-row-table";

export interface ConverterPageProps {
  /**
   * Optional genuine attribution record injected from a verified integration/backend.
   * Defaults strictly to UNVERIFIED. No demo or synthetic state promotion is permitted.
   */
  record?: AttributionRecord;
  /**
   * Optional initial batch paste text for tests or external deep-linking.
   */
  initialInput?: string;
}

const SAMPLE_BATCH_INPUT = `https://shopee.vn/redmi-note-12-i.78946027.47360009741
https://shopee.vn/product/12345/67890?extraParams=%7B%22display_model_id%22%3A%22999%22%7D
https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.555.666&affiliate_id=123&sub_id=sample
https://invalid-non-shopee.com/product/123
https://shopee.vn/malformed-without-ids`;

export function ConverterPage({ record, initialInput = "" }: ConverterPageProps) {
  // Fail-closed runtime validation: if record is absent or inconsistent, strictly default to UNVERIFIED.
  const activeRecord = record && isValidAttributionRecord(record) ? record : createUnverifiedAttribution();

  const [inputText, setInputText] = useState(initialInput);
  const [affiliateId, setAffiliateId] = useState("17493820019");
  const [subId, setSubId] = useState("bonbon_batch");
  const [rows, setRows] = useState<ConvertedRow[]>(() => {
    if (initialInput.trim().length > 0) {
      return parseBatchInput(initialInput, { affiliateId: "17493820019", subId: "bonbon_batch" });
    }
    return [];
  });
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);

  const summary = useMemo(() => {
    const total = rows.length;
    const valid = rows.filter((r) => r.isValid).length;
    const invalid = rows.filter((r) => !r.isValid).length;
    const warnings = rows.filter((r) => Boolean(r.variantWarning)).length;
    return { total, valid, invalid, warnings };
  }, [rows]);

  const handleConvert = () => {
    if (!inputText.trim()) {
      setRows([]);
      return;
    }
    const newRows = parseBatchInput(inputText, { affiliateId, subId });
    setRows(newRows);
    setCopiedAll(false);
    setCopiedRowId(null);
  };

  const handleClear = () => {
    setInputText("");
    setRows([]);
    setCopiedAll(false);
    setCopiedRowId(null);
  };

  const handlePasteSample = () => {
    setInputText(SAMPLE_BATCH_INPUT);
    const sampleRows = parseBatchInput(SAMPLE_BATCH_INPUT, { affiliateId, subId });
    setRows(sampleRows);
    setCopiedAll(false);
    setCopiedRowId(null);
  };

  const copyToClipboard = async (text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback for restricted clipboard contexts
      }
    }
    return false;
  };

  const handleCopyRow = async (row: ConvertedRow) => {
    if (!row.isValid || !row.affiliateUrl) return;
    const ok = await copyToClipboard(row.affiliateUrl);
    if (!ok) return;
    setCopiedRowId(row.id);
    setTimeout(() => {
      setCopiedRowId((current) => (current === row.id ? null : current));
    }, 2000);
  };

  const handleCopyAll = async () => {
    const validLinks = rows.filter((r) => r.isValid && r.affiliateUrl).map((r) => r.affiliateUrl);
    if (validLinks.length === 0) return;
    const ok = await copyToClipboard(validLinks.join("\n"));
    if (!ok) return;
    setCopiedAll(true);
    setTimeout(() => {
      setCopiedAll(false);
    }, 2000);
  };

  const handleExportCsv = () => {
    const csvContent = formatRowsAsCsv(rows);
    if (!csvContent) return;
    downloadTextFile(csvContent, "bonbon_converted_links.csv", "text/csv;charset=utf-8;");
  };

  const handleExportJson = () => {
    const jsonContent = formatRowsAsJson(rows);
    if (!jsonContent) return;
    downloadTextFile(jsonContent, "bonbon_converted_links.json", "application/json;charset=utf-8;");
  };

  const downloadTextFile = (content: string, filename: string, mimeType: string) => {
    if (typeof document === "undefined") return;
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8" data-testid="converter-page">
      {/* Page Accessible Heading & Intro */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Chuyển đổi liên kết</h1>
          <Badge variant="outline" className="text-xs font-normal text-muted-foreground" data-testid="mock-label-badge">
            MẪU · KHÔNG PHẢI DỮ LIỆU THỰC
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Chuẩn hóa liên kết Shopee, trích xuất mã cửa hàng và sản phẩm, tạo liên kết tiếp thị an_redir hàng loạt và kiểm toán bằng chứng minh bạch.
        </p>
      </div>

      {/* Section 1: Batch Input Panel */}
      <section aria-labelledby="batch-input-heading" className="space-y-4">
        <h2 id="batch-input-heading" className="sr-only">
          Nhập và cấu hình liên kết
        </h2>
        <BatchInputPanel
          inputText={inputText}
          onInputChange={setInputText}
          affiliateId={affiliateId}
          onAffiliateIdChange={setAffiliateId}
          subId={subId}
          onSubIdChange={setSubId}
          onConvert={handleConvert}
          onClear={handleClear}
          onPasteSample={handlePasteSample}
          summary={summary}
        />
      </section>

      {/* Section 2: Batch Actions and Rows Table */}
      <section aria-labelledby="batch-results-heading" className="space-y-3">
        <h2 id="batch-results-heading" className="text-lg font-semibold tracking-tight">
          Kết quả chuyển đổi & Xem trước
        </h2>
        <BatchActionsBar
          validCount={summary.valid}
          totalCount={summary.total}
          onCopyAll={handleCopyAll}
          onExportCsv={handleExportCsv}
          onExportJson={handleExportJson}
          copiedAll={copiedAll}
        />
        <BatchRowTable
          rows={rows}
          onCopyRow={handleCopyRow}
          copiedRowId={copiedRowId}
        />
      </section>

      {/* Section 3: P03-T06 Attribution Validation & Evidence Audit */}
      <section aria-labelledby="attribution-audit-heading" className="space-y-4 pt-4 border-t">
        <div className="space-y-1">
          <h2 id="attribution-audit-heading" className="text-lg font-semibold tracking-tight">
            Kiểm toán bằng chứng tiếp thị (Attribution Validation)
          </h2>
          <p className="text-xs text-muted-foreground">
            Mọi liên kết được tạo ra cục bộ đều khởi tạo ở mức Chưa xác minh cho tới khi có bản ghi đối soát thật từ Shopee.
          </p>
        </div>

        {/* 4 Distinct Statuses Reference Overview */}
        <Card data-testid="distinct-statuses-overview">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <BookOpen className="size-4 text-muted-foreground" />
                  <CardTitle className="text-base font-semibold">
                    Bốn mức bằng chứng xác minh (Định nghĩa chuẩn)
                  </CardTitle>
                </div>
                <CardDescription className="text-sm">
                  Mỗi trạng thái đại diện cho một mốc bằng chứng độc lập của hệ thống; không đại diện cho dữ liệu tài khoản khi chưa có bằng chứng thực tế.
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-xs font-normal" data-testid="reference-data-badge">
                Tài liệu tham chiếu · Không phải dữ liệu tài khoản
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {Object.values(StatusEnum).map((status) => {
                const meta = ATTRIBUTION_STATUS_METADATA[status];
                return (
                  <div
                    key={status}
                    className="p-3 rounded-lg border bg-card text-card-foreground space-y-2"
                    data-testid={`overview-${status}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-sm">{meta.labelVi}</span>
                      <AttributionBadge status={status} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {meta.descriptionVi}
                    </p>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      Level: {status === "REDIRECT_TESTED" ? "1" : status === "DASHBOARD_CLICK_VERIFIED" ? "2" : status === "ORDER_VERIFIED" ? "3" : "4"}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Active Attribution Evidence Card */}
        <AttributionEvidenceCard record={activeRecord} />
      </section>
    </div>
  );
}
