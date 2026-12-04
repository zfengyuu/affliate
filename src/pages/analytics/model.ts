import {
  createIsoUtcTimestamp,
  type IpcCommandSchema,
} from "@bonbon/contracts";

import { sanitizeCsvCell } from "@/components/converter/converter-engine";
import { tauriClient } from "@/lib/tauri-client";

export const REPORT_TIME_ZONE = "Asia/Ho_Chi_Minh";
export const SHOPEE_CSV_HEADER =
  "report_date,sub_id,clicks,orders,commission_vnd";
export const MAX_CSV_BYTES = 2 * 1024 * 1024;

const REPORT_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export type DateRange = { from: string; to: string };

type ShopeeMetrics = { clicks: number; orders: number; commission: number };
type ShopeeRow = ShopeeMetrics & { date: string; subId: string };

export type ShopeeReport = {
  filename: string;
  importedAt: string;
  rows: ShopeeRow[];
};

export type LocalMetrics =
  IpcCommandSchema["get_local_activity_summary"]["response"];

export const LOCAL_METRIC_LABELS = {
  approved: "Lượt duyệt",
  sent: "Lượt gửi thành công",
  simulated: "Lượt gửi mô phỏng",
  failed: "Lượt gửi lỗi",
  unknown: "Lượt chưa rõ kết quả",
} satisfies Record<keyof LocalMetrics, string>;

export const SHOPEE_METRIC_LABELS = {
  clicks: "Lượt nhấp",
  orders: "Đơn hàng",
  commission: "Hoa hồng (₫)",
} satisfies Record<keyof ShopeeMetrics, string>;

function reportDay(date: Date) {
  const parts = REPORT_DAY.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function defaultRange(now = new Date()): DateRange {
  const to = reportDay(now);
  const start = new Date(`${to}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { from: start.toISOString().slice(0, 10), to };
}

function isDate(value: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
  );
}

export function isDateRange(range: DateRange) {
  return isDate(range.from) && isDate(range.to) && range.from <= range.to;
}

function inRange(day: string, range: DateRange) {
  return day >= range.from && day <= range.to;
}

export function reportUtcRange(range: DateRange) {
  // Both controls represent local dates. The next midnight is exclusive.
  const from = new Date(`${range.from}T00:00:00+07:00`);
  const end = new Date(`${range.to}T00:00:00+07:00`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { from: createIsoUtcTimestamp(from), to: createIsoUtcTimestamp(end) };
}

export function isShopeeApiRange(range: DateRange) {
  const { from, to } = reportUtcRange(range);
  const start = Date.parse(from);
  return start > 0 && Date.parse(to) - start <= 90 * 86_400_000;
}

export function formatShopeeCommission(amount: string) {
  const [whole, fraction] = amount.split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = whole
    .replace(/^-/, "")
    .replace(/\B(?=(?:[0-9]{3})+(?![0-9]))/gu, ".");
  return `${sign}${digits}${fraction ? `,${fraction}` : ""}`;
}

export async function loadLocalMetrics(
  range: DateRange,
  signal: AbortSignal,
): Promise<LocalMetrics> {
  signal.throwIfAborted();
  const summary = await tauriClient.getLocalActivitySummary(
    reportUtcRange(range),
  );
  signal.throwIfAborted();
  return summary;
}

export class ReportImportError extends Error {}

function readCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let state: "unquoted" | "quoted" | "closed" = "unquoted";

  function finishCell() {
    record.push(cell);
    cell = "";
    state = "unquoted";
  }

  function finishRecord() {
    finishCell();
    if (record.length !== 1 || record[0].trim()) records.push(record);
    record = [];
  }

  for (let i = 0; i < text.length; i += 1) {
    const character = text[i];
    if (state === "quoted") {
      if (character !== '"') cell += character;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else state = "closed";
    } else if (character === ",") {
      finishCell();
    } else if (character === "\n" || character === "\r") {
      finishRecord();
      if (character === "\r" && text[i + 1] === "\n") i += 1;
    } else if (character === '"' && state === "unquoted" && cell === "") {
      state = "quoted";
    } else if (character === '"' || state === "closed") {
      throw new ReportImportError("Dấu ngoặc kép trong tệp CSV không hợp lệ.");
    } else {
      cell += character;
    }
  }

  if (state === "quoted") {
    throw new ReportImportError("Tệp CSV có ô chưa đóng dấu ngoặc kép.");
  }
  finishRecord();
  return records;
}

export function parseShopeeCsv(text: string): ShopeeRow[] {
  const [header, ...records] = readCsv(text.replace(/^\uFEFF/u, ""));
  if (
    !header ||
    header.length !== 5 ||
    header.join(",") !== SHOPEE_CSV_HEADER
  ) {
    throw new ReportImportError("Tiêu đề CSV không đúng định dạng hiển thị.");
  }
  if (records.length === 0) {
    throw new ReportImportError("Tệp CSV chưa có dòng dữ liệu.");
  }

  const seen = new Set<string>();
  const totals = { clicks: 0, orders: 0, commissionMagnitude: 0 };
  const rows = records.map((record, index) => {
    const [date, subId, rawClicks, rawOrders, rawCommission] = record;
    const clicks = Number(rawClicks);
    const orders = Number(rawOrders);
    const commission = Number(rawCommission);
    if (
      record.length !== 5 ||
      !isDate(date) ||
      !/^[a-zA-Z0-9_-]{0,64}$/u.test(subId) ||
      !/^\d+$/u.test(rawClicks) ||
      !/^\d+$/u.test(rawOrders) ||
      !/^-?\d+$/u.test(rawCommission) ||
      ![clicks, orders, commission].every(Number.isSafeInteger)
    ) {
      throw new ReportImportError(
        `Bản ghi ${index + 2} có dữ liệu không hợp lệ.`,
      );
    }

    const key = `${date}/${subId}`;
    if (seen.has(key)) {
      throw new ReportImportError(`Bản ghi ${index + 2} trùng ngày và mã phụ.`);
    }
    seen.add(key);
    totals.clicks += clicks;
    totals.orders += orders;
    totals.commissionMagnitude += Math.abs(commission);
    if (!Object.values(totals).every(Number.isSafeInteger)) {
      throw new ReportImportError("Báo cáo có tổng vượt giới hạn số nguyên.");
    }
    return { date, subId, clicks, orders, commission };
  });

  return rows.sort((first, second) => {
    const firstKey = `${first.date}/${first.subId}`;
    const secondKey = `${second.date}/${second.subId}`;
    return firstKey < secondKey ? -1 : firstKey > secondKey ? 1 : 0;
  });
}

export function selectShopeeRows(
  report: ShopeeReport | null,
  range: DateRange,
) {
  return report?.rows.filter((row) => inRange(row.date, range)) ?? [];
}

export function summarizeShopee(rows: ShopeeRow[]): ShopeeMetrics {
  return rows.reduce(
    (totals, row) => ({
      clicks: totals.clicks + row.clicks,
      orders: totals.orders + row.orders,
      commission: totals.commission + row.commission,
    }),
    { clicks: 0, orders: 0, commission: 0 },
  );
}

export function exportAnalytics(
  range: DateRange,
  local: LocalMetrics | null,
  report: ShopeeReport | null,
) {
  const header = [
    "source",
    "range_from",
    "range_to",
    "time_zone",
    "imported_at_utc",
    "source_file",
    "report_date",
    "sub_id",
    "metric",
    "value",
  ];
  const records: (string | number)[][] = [header];

  if (local) {
    for (const [metric, value] of Object.entries(local)) {
      records.push([
        "LOCAL_ACTIVITY",
        range.from,
        range.to,
        REPORT_TIME_ZONE,
        "",
        "",
        "",
        "",
        metric,
        value,
      ]);
    }
  }

  if (report) {
    for (const { date, subId, ...metrics } of selectShopeeRows(report, range)) {
      for (const [metric, value] of Object.entries(metrics)) {
        records.push([
          "IMPORTED_SHOPEE_CSV",
          range.from,
          range.to,
          REPORT_TIME_ZONE,
          report.importedAt,
          report.filename,
          date,
          subId,
          metric === "commission" ? "commission_vnd" : metric,
          value,
        ]);
      }
    }
  }

  return (
    records
      .map((row) =>
        row
          .map((cell) =>
            typeof cell === "number" ? String(cell) : sanitizeCsvCell(cell),
          )
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}
