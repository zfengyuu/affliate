import { Zalo, ZaloApiError } from "zca-js";
import { WebSocket } from "ws";
import QRCode from "qrcode";
import { createRpcDispatcher } from "../sidecar/src/transport/dispatcher.js";
import { runStdioTransport } from "../sidecar/src/transport/stdio.js";
import { processMessageContent } from "../packages/affiliate-core/src/message-processor.ts";
import { resolveShopeeShortLink } from "../packages/affiliate-core/src/resolver.ts";
import { convertAffiliateLink } from "../packages/affiliate-core/src/converters/index.ts";
import type { ChannelAdapterEvent } from "../packages/contracts/src/channels.ts";
import { ZaloPersonalAdapter } from "../sidecar/src/adapters/zalo-personal/live-adapter.ts";

export interface SmokeResult {
  status: "ok" | "error";
  target: string;
  bundler: string;
  modules: {
    zca_js: boolean;
    ws: boolean;
    qrcode: boolean;
  };
  qr_sample_len: number;
  timestamp: string;
  error?: string;
}

export async function runSmokeCheck(): Promise<SmokeResult> {
  const isZcaOk =
    typeof Zalo === "function" && typeof ZaloApiError === "function";
  const isWsOk = typeof WebSocket === "function";
  const isQrOk = typeof QRCode.toDataURL === "function";

  if (!isZcaOk || !isWsOk || !isQrOk) {
    throw new Error(
      `Module smoke-load validation failed: zca=${isZcaOk}, ws=${isWsOk}, qr=${isQrOk}`,
    );
  }

  // Verify runtime QR code generation works in memory
  const testDataUrl = await QRCode.toDataURL(
    "https://bonbon.local/smoke-test",
    {
      errorCorrectionLevel: "M",
      margin: 1,
    },
  );

  return {
    status: "ok",
    target: process.arch,
    bundler: "node-sea+esbuild",
    modules: {
      zca_js: isZcaOk,
      ws: isWsOk,
      qrcode: isQrOk,
    },
    qr_sample_len: testDataUrl.length,
    timestamp: new Date().toISOString(),
  };
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--version") || args.includes("-v")) {
    console.log("0.1.0");
    process.exit(0);
  }

  if (args.includes("--help") || args.includes("-h")) {
    console.log("BonBon Automation Sidecar");
    console.log("Usage: sidecar [options]");
    console.log("  --smoke     Run smoke check for zca-js, ws, qrcode");
    console.log("  --ipc-jsonl Serve bounded JSONL IPC on stdin/stdout");
    console.log("  --version   Print sidecar version");
    console.log("  --help      Print this help message");
    process.exit(0);
  }

  try {
    if (args.includes("--ipc-jsonl")) {
      const zaloAdapters = new Map<string, ZaloPersonalAdapter>();
      const zaloEnabled =
        process.env.BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL === "1";
      const zaloKillSwitchEngaged =
        process.env.BONBON_ZALO_KILL_SWITCH_ENGAGED === "1";
      const getZaloAdapter = (accountId: string) => {
        const existing = zaloAdapters.get(accountId);
        if (existing) return existing;
        const adapter = new ZaloPersonalAdapter({
          accountId,
          enabled: zaloEnabled,
          killSwitchEngaged: zaloKillSwitchEngaged,
        });
        zaloAdapters.set(accountId, adapter);
        return adapter;
      };
      const writeChannelEvent = (event: ChannelAdapterEvent) => {
        // Events use the already bounded JSONL stdout channel. No SDK objects or credentials
        // are serialized; only the provider-neutral normalized event crosses the boundary.
        process.stdout.write(
          `${JSON.stringify({ v: 1, eventId: event.event_id, event })}\n`,
        );
      };
      const dispatcher = createRpcDispatcher({
        resolve: (accountId, channel) =>
          channel === "ZALO_PERSONAL" ? getZaloAdapter(accountId) : undefined,
        resolveLifecycleDriver: (accountId, channel) =>
          channel === "ZALO_PERSONAL"
            ? getZaloAdapter(accountId).createLifecycleDriver()
            : undefined,
        getEphemeralQr: ({ account_id, command_id }) =>
          getZaloAdapter(account_id).getEphemeralQr({
            account_id,
            command_id,
          }),
        onChannelEvent: writeChannelEvent,
        processContent: (content) =>
          processMessageContent(content, {
            resolveShortLink: resolveShopeeShortLink,
          }),
        convertAffiliate: (input) =>
          convertAffiliateLink(
            input as Parameters<typeof convertAffiliateLink>[0],
          ),
      });
      await runStdioTransport(dispatcher);
      return;
    }

    const result = await runSmokeCheck();
    console.log(JSON.stringify(result));
    process.exit(0);
  } catch (err) {
    console.error(
      JSON.stringify({
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      }),
    );
    process.exit(1);
  }
}

// Execute when invoked as entrypoint
if (typeof process !== "undefined") {
  main();
}
