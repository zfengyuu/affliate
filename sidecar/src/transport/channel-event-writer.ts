import type { ChannelAdapterEvent } from "../../../packages/contracts/src/channels.ts";

type EventWriter = (event: ChannelAdapterEvent) => Promise<void>;

/** Routes Telegram through its durable-ACK waiter and other events through the flat writer. */
export function createChannelEventWriter(
  telegramWriter: EventWriter,
  providerNeutralWriter: EventWriter,
): EventWriter {
  return (event) =>
    event.channel === "TELEGRAM"
      ? telegramWriter(event)
      : providerNeutralWriter(event);
}
