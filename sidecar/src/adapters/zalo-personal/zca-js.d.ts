declare module "zca-js" {
  export enum LoginQRCallbackEventType {
    QRCodeGenerated = 0,
    QRCodeExpired = 1,
    QRCodeScanned = 2,
    QRCodeDeclined = 3,
    GotLoginInfo = 4,
  }

  export enum ThreadType {
    User = 0,
    Group = 1,
  }

  export type LoginQRCallbackEvent =
    | {
        type: LoginQRCallbackEventType.QRCodeGenerated;
        data: { image: string; code: string; token: string };
        actions: { abort: () => unknown };
      }
    | {
        type: LoginQRCallbackEventType.QRCodeExpired;
        data: null;
        actions: { abort: () => unknown };
      }
    | {
        type: LoginQRCallbackEventType.QRCodeScanned;
        data: { avatar: string; display_name: string };
        actions: { abort: () => unknown };
      }
    | {
        type: LoginQRCallbackEventType.QRCodeDeclined;
        data: { code: string };
        actions: { abort: () => unknown };
      }
    | {
        type: LoginQRCallbackEventType.GotLoginInfo;
        data: { cookie: unknown[]; imei: string; userAgent: string };
        actions: null;
      };

  export interface Message {
    type: ThreadType;
    threadId: string;
    isSelf: boolean;
    data: {
      content: string | Record<string, unknown>;
      msgId: string;
      cliMsgId: string;
      uidFrom: string;
      userId: string;
      dName: string;
      ts: string;
    };
  }

  export interface API {
    getOwnId(): string;
    getAllGroups(): Promise<{ gridVerMap: Record<string, string> }>;
    getGroupInfo(groupIds: string[]): Promise<{
      gridInfoMap: Record<
        string,
        { groupId: string; name: string; totalMember: number }
      >;
    }>;
    listener: {
      on(event: "message", handler: (message: Message) => void): unknown;
      off(event: "message", handler: (message: Message) => void): unknown;
      start(): unknown;
      stop(): unknown;
    };
    sendMessage(
      text: string,
      groupId: string,
      type: ThreadType,
    ): Promise<{ message: { msgId: number } | null }>;
  }

  export class Zalo {
    constructor(options?: { logging?: boolean });
    loginQR(
      options: { userAgent?: string; language?: string; qrPath?: string },
      callback: (event: LoginQRCallbackEvent) => unknown,
    ): Promise<API>;
  }
}
