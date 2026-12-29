export type ConnectionStatus =
  | "connecting"
  | "waiting_qr"
  | "connected"
  | "disconnected"
  | "error";

export interface ActiveSocket {
  user?: { id?: string; lid?: string };
  sendMessage(
    jid: string,
    content: { text: string; mentions?: string[] },
    options?: { messageId?: string },
  ): Promise<unknown>;
  groupMetadata(jid: string): Promise<{ subject?: string; participants?: Array<{ id: string; lid?: string; jid?: string }> }>;
  logout(): Promise<void>;
  end(error?: Error): void;
  /** Real protocol round-trip in milliseconds, when a socket is connected. */
  pingConnection?(): Promise<number>;
  getSendDiagnostics?(): {
    connected: boolean;
    generation: number | null;
  };
}

interface WhatsAppState {
  qr: string | null;
  qrTimestamp: number | null;
  qrExpiresAt: number | null;
  qrExpired: boolean;
  lastError: string | null;
  status: ConnectionStatus;
  connectedAt: number | null;
  processedIds: Set<string>;
  sock: ActiveSocket | null;
}

export const whatsappState: WhatsAppState = {
  qr: null,
  qrTimestamp: null,
  qrExpiresAt: null,
  qrExpired: false,
  lastError: null,
  status: "disconnected",
  connectedAt: null,
  processedIds: new Set(),
  sock: null,
};

// Reserved prefix only for our own deterministic reply IDs. Other fromMe
// messages (including manual commands on the linked account) are accepted.
export function isBotReplyId(id: string | null | undefined): boolean {
  return typeof id === "string" && /^BAE5B10C[0-9A-F]{24}$/.test(id);
}
