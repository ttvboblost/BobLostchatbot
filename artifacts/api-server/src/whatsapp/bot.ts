import makeWASocketImport, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  type WASocket,
} from "@whiskeysockets/baileys";
import { normalizeMessageContent } from "@whiskeysockets/baileys/lib/Utils/messages.js";
import { eq } from "drizzle-orm";
import { authorizedGroupsTable, botSettingsTable, db } from "@workspace/db";
import { logger } from "../lib/logger.js";
import { processIncomingCommand, cancelCommunityConversation, retryPendingReplies, recordReplyAcknowledgment, processParticipantAutomation, runScheduledAutomations, runTestHeartbeat } from "../commands/service.js";
import { measureWhatsAppPing } from "./ping.js";
import { shouldIgnoreWhatsAppJid } from "./traffic-filter.js";
import { moderateInvite } from "../panel/moderation.js";
import { observeGroup } from "../groups/service.js";
import { publishEvent } from "../websocket/hub.js";
import { whatsappInstanceLock } from "./instance-lock.js";
import {
  deletePersistentAuthState,
  loadPersistentAuthState,
  updateWhatsAppSessionStatus,
} from "./persistent-auth.js";
import { isBotReplyId, whatsappState, type ActiveSocket } from "./state.js";

const makeWASocket: typeof makeWASocketImport =
  (makeWASocketImport as any).default ?? makeWASocketImport;

const FATAL_DISCONNECT_CODES = new Set<number>([
  DisconnectReason.loggedOut,
  DisconnectReason.badSession,
  DisconnectReason.forbidden,
  DisconnectReason.connectionReplaced,
]);
const RECONNECT_DELAYS_MS = [3000, 5000, 10000, 20000, 40000, 60000];
const QR_TTL_MS = 55_000;
const SEND_RETRY_LIMIT = 2;
const RECONNECT_WAIT_TIMEOUT_MS = 90_000;
const STABLE_CONNECTION_RESET_MS = 60_000;

let cachedVersion: [number, number, number] | null = null;
let isStarting = false;
let shouldReconnect = true;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let qrExpiryTimer: ReturnType<typeof setTimeout> | null = null;
let stableConnectionTimer: ReturnType<typeof setTimeout> | null = null;
let instanceLockRetryTimer: ReturnType<typeof setTimeout> | null = null;
let instanceLockHealthTimer: ReturnType<typeof setInterval> | null = null;
let checkingInstanceLock = false;
let connectionGeneration = 0;
let connectedSocketGeneration = 0;
const observedGroupIds = new Set<string>();
const groupIdentities = new Map<string, { expires: number; identities: Map<string, string[]> }>();
async function expandAliases(socket: ActiveSocket, group: string, jids: string[]): Promise<string[]> {
  let cached = groupIdentities.get(group);
  if (!cached || cached.expires < Date.now()) {
    const identities = new Map<string, string[]>();
    try {
      const metadata = await socket.groupMetadata(group);
      for (const member of metadata.participants ?? []) {
        const aliases = [...new Set([member.id, member.lid, member.jid].map(normalizeParticipant).filter((jid): jid is string => Boolean(jid)))];
        for (const alias of aliases) identities.set(alias, aliases);
      }
    } catch { /* key participantAlt still supplies reliable identity if available */ }
    cached = { expires: Date.now() + 300_000, identities };
    groupIdentities.set(group, cached);
    if (groupIdentities.size > 500) groupIdentities.delete(groupIdentities.keys().next().value!);
  }
  return [...new Set(jids.flatMap(jid => [jid, ...(cached!.identities.get(jid) ?? [])]))];
}
let messageQueue = Promise.resolve();
let credentialWrites = Promise.resolve();
type ConnectedSocketSnapshot = {
  socket: ActiveSocket;
  generation: number;
};
type ConnectedSocketWaiter = {
  afterGeneration: number;
  resolve: (snapshot: ConnectedSocketSnapshot) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
const connectedSocketWaiters = new Set<ConnectedSocketWaiter>();

function clearQrExpiryTimer(): void {
  if (!qrExpiryTimer) return;
  clearTimeout(qrExpiryTimer);
  qrExpiryTimer = null;
}

function safeErrorDetails(error: unknown): {
  errorName: string;
  errorMessage: string;
  errorCode?: string | number;
  statusCode?: number;
} {
  if (typeof error !== "object" || error === null) {
    return {
      errorName: "UnknownError",
      errorMessage: typeof error === "string" ? error.slice(0, 500) : "Unknown error",
    };
  }
  const details: {
    errorName: string;
    errorMessage: string;
    errorCode?: string | number;
    statusCode?: number;
  } = {
    errorName:
      "name" in error && typeof error.name === "string"
        ? error.name
        : "UnknownError",
    errorMessage:
      "message" in error && typeof error.message === "string"
        ? error.message
            .replace(
              /\b(password|token|secret|authorization|cookie|session)\b(\s*[:=]\s*)[^\s,;]+/gi,
              "$1$2[REDACTED]",
            )
            .replace(/\b(?:postgres(?:ql)?|https?):\/\/\S+/gi, "[REDACTED_URL]")
            .slice(0, 500)
        : "Unknown error",
  };
  if (
    "code" in error &&
    (typeof error.code === "string" || typeof error.code === "number")
  ) {
    details.errorCode = error.code;
  }
  if (
    "output" in error &&
    typeof error.output === "object" &&
    error.output !== null &&
    "statusCode" in error.output &&
    typeof error.output.statusCode === "number"
  ) {
    details.statusCode = error.output.statusCode;
  }
  return details;
}

function getConnectedSocketSnapshot(): ConnectedSocketSnapshot | null {
  if (whatsappState.status !== "connected" || !whatsappState.sock) return null;
  return {
    socket: whatsappState.sock,
    generation: connectedSocketGeneration,
  };
}

function waitForConnectedSocketAfter(
  afterGeneration: number,
  timeoutMs: number,
): Promise<ConnectedSocketSnapshot> {
  const current = getConnectedSocketSnapshot();
  if (current && current.generation > afterGeneration) {
    return Promise.resolve(current);
  }

  return new Promise((resolve, reject) => {
    const waiter: ConnectedSocketWaiter = {
      afterGeneration,
      resolve,
      reject,
      timer: setTimeout(() => {
        connectedSocketWaiters.delete(waiter);
        reject(new Error("Timed out waiting for WhatsApp reconnection."));
      }, timeoutMs),
    };
    connectedSocketWaiters.add(waiter);
  });
}

function notifyConnectedSocket(snapshot: ConnectedSocketSnapshot): void {
  for (const waiter of connectedSocketWaiters) {
    if (snapshot.generation <= waiter.afterGeneration) continue;
    clearTimeout(waiter.timer);
    connectedSocketWaiters.delete(waiter);
    waiter.resolve(snapshot);
  }
}

function scheduleInstanceLockRetry(): void {
  if (!shouldReconnect || instanceLockRetryTimer) return;
  instanceLockRetryTimer = setTimeout(() => {
    instanceLockRetryTimer = null;
    void startWhatsAppBot(false).catch((error: unknown) => {
      logger.error(
        safeErrorDetails(error),
        "Falha ao tentar assumir o controle da sessão WhatsApp",
      );
    });
  }, 10_000);
}

function monitorInstanceLock(): void {
  if (instanceLockHealthTimer) return;
  instanceLockHealthTimer = setInterval(() => {
    if (checkingInstanceLock) return;
    checkingInstanceLock = true;
    void whatsappInstanceLock
      .check()
      .then((healthy) => {
        checkingInstanceLock = false;
        if (healthy || !shouldReconnect) return;

        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connectionGeneration += 1;
        isStarting = false;
        const socket = whatsappState.sock;
        whatsappState.sock = null;
        clearQrExpiryTimer();
        whatsappState.qr = null;
        whatsappState.qrTimestamp = null;
        whatsappState.qrExpiresAt = null;
        whatsappState.status = "disconnected";
        whatsappState.connectedAt = null;
        whatsappState.lastError =
          "O controle exclusivo da sessão foi perdido; a conexão será retomada após a liberação do PostgreSQL.";
        socket?.end(new Error("Propriedade exclusiva da sessão perdida."));
        publishEvent("connection.error", {
          message: whatsappState.lastError,
        });
        logger.error(
          { connectionGeneration },
          "Controle exclusivo da conexão WhatsApp perdido",
        );
        scheduleInstanceLockRetry();
      })
      .catch((error: unknown) => {
        checkingInstanceLock = false;
        logger.error(
          safeErrorDetails(error),
          "Falha ao verificar o controle exclusivo da conexão WhatsApp",
        );
      });
  }, 15_000);
}

async function ensureInstanceLock(): Promise<boolean> {
  if (whatsappInstanceLock.isHeld()) return true;

  try {
    if (await whatsappInstanceLock.acquire()) {
      if (instanceLockRetryTimer) {
        clearTimeout(instanceLockRetryTimer);
        instanceLockRetryTimer = null;
      }
      whatsappState.lastError = null;
      monitorInstanceLock();
      logger.info("Controle exclusivo da sessão WhatsApp adquirido");
      return true;
    }
    whatsappState.status = "connecting";
    whatsappState.lastError =
      "Outra instância está gerenciando a sessão WhatsApp; este processo aguardará sem criar um socket duplicado.";
    logger.warn("Outra instância mantém o controle da sessão WhatsApp");
    scheduleInstanceLockRetry();
    return false;
  } catch (error) {
    whatsappState.status = "error";
    whatsappState.lastError =
      "Não foi possível obter o controle exclusivo da sessão WhatsApp no PostgreSQL.";
    logger.error(
      safeErrorDetails(error),
      "Falha ao obter controle exclusivo da sessão WhatsApp",
    );
    scheduleInstanceLockRetry();
    return false;
  }
}

function isTransientSendError(error: unknown): boolean {
  const details = safeErrorDetails(error);
  if ([408, 428, 503].includes(details.statusCode ?? -1)) return true;
  return ["ECONNRESET", "ETIMEDOUT", "EPIPE", "ERR_STREAM_DESTROYED"].includes(
    String(details.errorCode ?? ""),
  );
}

export function createResilientSocketAdapter(
  getConnectedSocket: () => ConnectedSocketSnapshot | null,
  waitForConnectedSocket: (
    afterGeneration: number,
    timeoutMs: number,
  ) => Promise<ConnectedSocketSnapshot>,
): ActiveSocket {
  return {
    getSendDiagnostics() {
      const snapshot = getConnectedSocket();
      return {
        connected: Boolean(snapshot),
        generation: snapshot?.generation ?? null,
      };
    },
    async sendMessage(jid, content, options) {
      let snapshot =
        getConnectedSocket() ??
        (await waitForConnectedSocket(-1, RECONNECT_WAIT_TIMEOUT_MS));
      let retries = 0;

      while (true) {
        try {
          return await snapshot.socket.sendMessage(jid, content, options);
        } catch (error) {
          if (!isTransientSendError(error) || retries >= SEND_RETRY_LIMIT) {
            throw error;
          }
          retries += 1;
          snapshot = await waitForConnectedSocket(
            snapshot.generation,
            RECONNECT_WAIT_TIMEOUT_MS,
          );
        }
      }
    },
    async groupMetadata(jid) {
      const snapshot = getConnectedSocket();
      if (!snapshot) throw new Error("WhatsApp is not connected.");
      return snapshot.socket.groupMetadata(jid);
    },
    async logout() {
      const snapshot = getConnectedSocket();
      if (!snapshot) throw new Error("WhatsApp is not connected.");
      await snapshot.socket.logout();
    },
    end(error) {
      getConnectedSocket()?.socket.end(error);
    },
  };
}

// Durable reply retries use the currently connected socket, not an indefinite
// wait on a dead connection. The legacy resilient adapter remains testable.
const resilientSocket: ActiveSocket = {
  async pingConnection() {
    const snapshot=getConnectedSocketSnapshot();
    if(!snapshot)throw new Error("WhatsApp is disconnected");
    const socket=snapshot.socket as unknown as WASocket;
    const latency=await measureWhatsAppPing(timeoutMs=>socket.query({
      tag:"iq",attrs:{to:"s.whatsapp.net",type:"get",xmlns:"w:p"},
      content:[{tag:"ping",attrs:{}}],
    },timeoutMs));
    const current=getConnectedSocketSnapshot();
    if(!current||current.generation!==snapshot.generation)throw new Error("WhatsApp connection changed during ping.");
    return latency;
  },
  async sendMessage(jid, content, options) {
    const snapshot = getConnectedSocketSnapshot();
    if (!snapshot) throw new Error("WhatsApp is disconnected");
    return snapshot.socket.sendMessage(jid, content, options);
  },
  async groupMetadata(jid) {
    const snapshot = getConnectedSocketSnapshot();
    if (!snapshot) throw new Error("WhatsApp is disconnected");
    return snapshot.socket.groupMetadata(jid);
  },
  async logout() { await getConnectedSocketSnapshot()?.socket.logout(); },
  end(error) { getConnectedSocketSnapshot()?.socket.end(error); },
  getSendDiagnostics() {
    const snapshot = getConnectedSocketSnapshot();
    return { connected: Boolean(snapshot), generation: snapshot?.generation ?? null };
  },
};
const replyRetryTimer = setInterval(() => {
  if (whatsappInstanceLock.isHeld() && getConnectedSocketSnapshot()) {
    void retryPendingReplies(resilientSocket).catch(() => logger.warn("Falha ao verificar fila de respostas"));
    void runTestHeartbeat(resilientSocket).catch(() => logger.warn("Falha ao verificar aviso periódico de teste"));
    void runScheduledAutomations(resilientSocket).catch(() => logger.warn("Falha ao verificar automações programadas"));
  }
}, 10_000);
replyRetryTimer.unref();

async function getBaileysVersion(): Promise<[number, number, number]> {
  if (cachedVersion) return cachedVersion;
  try {
    const { version } = await fetchLatestBaileysVersion();
    cachedVersion = version;
    logger.info({ version }, "Versão do Baileys obtida do servidor");
  } catch (error) {
    cachedVersion = [2, 3000, 1023853467];
    logger.warn(
      safeErrorDetails(error),
      "Não foi possível consultar a versão do WhatsApp; usando a versão compatível conhecida",
    );
  }
  return cachedVersion;
}

function scheduleReconnect(status: "connecting" | "error" = "connecting"): void {
  if (!shouldReconnect || reconnectTimer) return;
  const delay =
    RECONNECT_DELAYS_MS[
      Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
    ] ?? 60000;
  reconnectAttempt += 1;
  whatsappState.status = status;
  publishEvent("whatsapp.reconnecting", {
    attempt: reconnectAttempt,
    delayMs: delay,
  });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void openWhatsAppConnection();
  }, delay);
}

async function rememberObservedGroup(
  socket: ActiveSocket,
  groupId: string,
): Promise<void> {
  if (observedGroupIds.has(groupId)) return;
  const [knownGroup] = await db
    .select({ groupName: authorizedGroupsTable.groupName })
    .from(authorizedGroupsTable)
    .where(eq(authorizedGroupsTable.groupId, groupId))
    .limit(1);

  if (knownGroup?.groupName) {
    observedGroupIds.add(groupId);
    return;
  }

  let groupName: string | null = null;
  try {
    groupName = (await socket.groupMetadata(groupId)).subject?.trim() || null;
  } catch (error) {
    logger.debug(
      { ...safeErrorDetails(error), groupId },
      "Metadados do grupo indisponíveis",
    );
  }
  await observeGroup(groupId, groupName);
  observedGroupIds.add(groupId);
}

async function processMessages(
  socket: ActiveSocket,
  messages: Array<{
    key: {
      id?: string | null;
      remoteJid?: string | null;
      participant?: string | null;
      participantAlt?: string | null;
      fromMe?: boolean | null;
    };
    message?: {
      conversation?: string | null;
      extendedTextMessage?: { text?: string | null } | null;
      imageMessage?: { caption?: string | null } | null;
      videoMessage?: { caption?: string | null } | null;
    } | null;
    pushName?: string | null;
    messageStubType?: number | null;
  }>,
  receivedAt: number,
): Promise<void> {
  for (const message of messages) {
    if (!message.message || !isManualIncomingMessage(message.key)) continue;
    const groupId = message.key.remoteJid;
    if (!groupId?.endsWith("@g.us")) continue;

    const messageId = message.key.id;
    if (!messageId) continue;
    const eventId = groupId + ":" + messageId;
    if (whatsappState.processedIds.has(eventId)) continue;
    if (whatsappState.processedIds.size > 1000) {
      const oldestIds = Array.from(whatsappState.processedIds).slice(0, 200);
      for (const id of oldestIds) whatsappState.processedIds.delete(id);
    }

    const content = normalizeMessageContent(message.message as never);
    const text =
      content?.conversation ??
      content?.extendedTextMessage?.text ??
      content?.imageMessage?.caption ??
      content?.videoMessage?.caption ??
      content?.documentMessage?.caption ??
      null;
    try {
      await rememberObservedGroup(socket, groupId);
    } catch (error) {
      logger.error(
        {
          ...safeErrorDetails(error),
          groupId,
          messageId,
        },
        "Falha ao registrar o grupo da mensagem recebida",
      );
    }
    const mentionedJids = extractMentionedJids(content);
    const hasUserContent = hasNormalUserContent(
      content,
      message.messageStubType,
    );
    if (!hasUserContent) {
      continue;
    }

    const senderJid = normalizeParticipant(message.key.participant ?? message.key.participantAlt ?? (message.key.fromMe ? socket.user?.id : null));
    const senderJids = [message.key.participant, message.key.participantAlt, ...(message.key.fromMe ? [socket.user?.id, socket.user?.lid] : [])].map(normalizeParticipant).filter((jid): jid is string => Boolean(jid));
    try {
      const aliases = await expandAliases(socket, groupId, senderJids);
      const removed = await moderateInvite({
        groupId,messageId,text,senderJids:aliases,ownJids:[socket.user?.id,socket.user?.lid].filter((v):v is string=>Boolean(v)),fromMe:message.key.fromMe,
        loadMembers:async()=> (await socket.groupMetadata(groupId)).participants ?? [],
        remove:()=>(socket as unknown as WASocket).sendMessage(groupId,{delete:message.key}),
      });
      if (removed) { whatsappState.processedIds.add(eventId); continue; }
      await processIncomingCommand({
        socket: resilientSocket,
        groupId,
        senderJid,
        senderAliases: aliases,
        senderName: message.pushName ?? null,
        text: text?.trim() ? text : null,
        messageId,
        mentionedJids: mentionedJids.map(normalizeParticipant).filter((jid): jid is string => Boolean(jid)),
        hasUserContent,
        botMentioned:mentionedJids.map(normalizeParticipant).some(jid=>Boolean(jid&&[socket.user?.id,socket.user?.lid].map(normalizeParticipant).includes(jid))),
        receivedAt,
      });
      whatsappState.processedIds.add(eventId);
    } catch (error) {
      logger.error(
        {
          ...safeErrorDetails(error),
          groupId,
          messageId,
          senderPresent: Boolean(
            message.key.participant ?? message.key.participantAlt,
          ),
        },
        "Falha no processamento da mensagem recebida",
      );
      publishEvent("connection.error", {
        message: "Falha ao processar uma mensagem recebida.",
      });
    }
  }
}

export function isManualIncomingMessage(key: { fromMe?: boolean | null; id?: string | null }): boolean {
  return !key.fromMe || !isBotReplyId(key.id);
}

export function normalizeParticipant(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const normalized = jid.replace(/:\d+@/, "@").replace(/@c\.us$/, "@s.whatsapp.net");
  return /@(s\.whatsapp\.net|lid)$/.test(normalized) ? normalized : null;
}

export function extractMentionedJids(content: unknown): string[] {
  if (typeof content !== "object" || content === null) return [];
  const message = content as Record<string, unknown>;
  const candidates = [
    message.extendedTextMessage,
    message.imageMessage,
    message.videoMessage,
    message.documentMessage,
    message.buttonsResponseMessage,
    message.listResponseMessage,
    message.templateButtonReplyMessage,
    message.messageContextInfo,
  ];
  const mentionedJids = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const contextInfo =
      "contextInfo" in candidate
        ? (candidate as { contextInfo?: unknown }).contextInfo
        : candidate;
    if (typeof contextInfo !== "object" || contextInfo === null) continue;
    const values = (contextInfo as { mentionedJid?: unknown }).mentionedJid;
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value === "string" && value.length > 0) {
        mentionedJids.add(value);
      }
    }
  }
  return [...mentionedJids];
}

export function hasNormalUserContent(
  content: unknown,
  messageStubType?: number | null,
): boolean {
  if (messageStubType) return false;
  if (typeof content !== "object" || content === null) return false;
  const userFields = new Set([
    "conversation", "extendedTextMessage", "imageMessage", "videoMessage",
    "audioMessage", "documentMessage", "stickerMessage", "contactMessage",
    "contactsArrayMessage", "locationMessage", "liveLocationMessage",
    "pollCreationMessage", "pollCreationMessageV2", "pollCreationMessageV3",
    "buttonsResponseMessage", "listResponseMessage", "templateButtonReplyMessage",
  ]);
  return Object.entries(content).some(([field, value]) => userFields.has(field) && value != null);
}

async function openWhatsAppConnection(): Promise<void> {
  if (!whatsappInstanceLock.isHeld()) {
    scheduleInstanceLockRetry();
    return;
  }
  if (
    isStarting ||
    whatsappState.sock ||
    whatsappState.status === "connected"
  ) {
    return;
  }
  isStarting = true;
  whatsappState.status = "connecting";
  whatsappState.lastError = null;
  const generation = ++connectionGeneration;
  publishEvent("whatsapp.reconnecting", { attempt: reconnectAttempt });

  try {
    await credentialWrites;
    const version = await getBaileysVersion();
    const { state, saveCreds } = await loadPersistentAuthState();
    if (!shouldReconnect || generation !== connectionGeneration) {
      isStarting = false;
      return;
    }
    const socket: WASocket = makeWASocket({
      version,
      auth: state,
      logger: logger.child({ component: "baileys" }, { level: "error" }) as never,
      printQRInTerminal: false,
      shouldIgnoreJid: shouldIgnoreWhatsAppJid,
      browser: ["BobLost WhatsApp Bot", "Chrome", "1.0.0"],
      connectTimeoutMs: 30_000,
      keepAliveIntervalMs: 10_000,
    });
    const activeSocket = socket as unknown as ActiveSocket;
    if (!shouldReconnect || generation !== connectionGeneration) {
      socket.end(new Error("Conexão substituída por uma ação administrativa."));
      isStarting = false;
      return;
    }
    whatsappState.sock = activeSocket;

    socket.ev.on("creds.update", () => {
      if (generation !== connectionGeneration || whatsappState.sock !== activeSocket) return;
      credentialWrites = credentialWrites.then(async () => {
        await saveCreds();
      }).catch((error: unknown) => {
        logger.error(
          safeErrorDetails(error),
          "Falha ao persistir credenciais do WhatsApp",
        );
        publishEvent("connection.error", { message: "Falha ao salvar a sessão." });
      });
    });

    socket.ev.on("connection.update", (update) => {
      if (
        generation !== connectionGeneration ||
        whatsappState.sock !== activeSocket
      ) {
        return;
      }
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        clearQrExpiryTimer();
        whatsappState.qr = qr;
        whatsappState.qrTimestamp = Date.now();
        whatsappState.qrExpiresAt = whatsappState.qrTimestamp + QR_TTL_MS;
        whatsappState.qrExpired = false;
        whatsappState.status = "waiting_qr";
        whatsappState.lastError = null;
        publishEvent("qr.updated", {
          timestamp: new Date(whatsappState.qrTimestamp).toISOString(),
          expiresAt: new Date(whatsappState.qrExpiresAt).toISOString(),
        });
        logger.info("QR do WhatsApp atualizado");
        const issuedAt = whatsappState.qrTimestamp;
        qrExpiryTimer = setTimeout(() => {
          if (
            generation !== connectionGeneration ||
            whatsappState.sock !== activeSocket ||
            whatsappState.qrTimestamp !== issuedAt ||
            whatsappState.status !== "waiting_qr"
          ) {
            return;
          }
          qrExpiryTimer = null;
          whatsappState.qr = null;
          whatsappState.qrExpiresAt = null;
          whatsappState.qrExpired = true;
          whatsappState.status = "connecting";
          isStarting = false;
          whatsappState.sock = null;
          publishEvent("qr.expired", {});
          logger.info("QR do WhatsApp expirou; solicitando um novo código");
          activeSocket.end(new Error("QR de vinculação expirado."));
          scheduleReconnect();
        }, QR_TTL_MS);
      }

      if (connection === "open") {
        clearQrExpiryTimer();
        isStarting = false;
        if (stableConnectionTimer) clearTimeout(stableConnectionTimer);
        stableConnectionTimer = setTimeout(() => {
          stableConnectionTimer = null;
          if (
            generation === connectionGeneration &&
            whatsappState.sock === activeSocket &&
            whatsappState.status === "connected"
          ) {
            reconnectAttempt = 0;
            logger.info(
              { stableForMs: STABLE_CONNECTION_RESET_MS },
              "Conexão WhatsApp estável; contador de reconexão reiniciado",
            );
          }
        }, STABLE_CONNECTION_RESET_MS);
        whatsappState.status = "connected";
        whatsappState.connectedAt = Date.now();
        connectedSocketGeneration = generation;
        whatsappState.qr = null;
        whatsappState.qrTimestamp = null;
        whatsappState.qrExpiresAt = null;
        whatsappState.qrExpired = false;
        whatsappState.lastError = null;
        void updateWhatsAppSessionStatus(true).catch((error: unknown) => {
          logger.error(
            safeErrorDetails(error),
            "Falha ao atualizar status persistido",
          );
        });
        publishEvent("whatsapp.connected");
        logger.info("WhatsApp conectado");
        notifyConnectedSocket({
          socket: activeSocket,
          generation,
        });
      }

      if (connection === "close") {
        clearQrExpiryTimer();
        if (stableConnectionTimer) {
          clearTimeout(stableConnectionTimer);
          stableConnectionTimer = null;
        }
        isStarting = false;
        whatsappState.status = "disconnected";
        whatsappState.connectedAt = null;
        whatsappState.qr = null;
        whatsappState.qrTimestamp = null;
        whatsappState.qrExpiresAt = null;
        whatsappState.sock = null;
        void updateWhatsAppSessionStatus(false).catch((error: unknown) => {
          logger.error(
            safeErrorDetails(error),
            "Falha ao atualizar status persistido",
          );
        });

        const error = lastDisconnect?.error as
          | (Error & { output?: { statusCode?: number } })
          | undefined;
        const statusCode = error?.output?.statusCode;
        publishEvent("whatsapp.disconnected", { statusCode: statusCode ?? null });
        if (statusCode !== undefined && FATAL_DISCONNECT_CODES.has(statusCode)) {
          shouldReconnect = false;
          void db.update(botSettingsTable).set({ desiredConnection: false }).where(eq(botSettingsTable.id, "primary")).catch(() => logger.warn("Falha ao persistir estado de desconexão"));
          whatsappState.status = "error";
          whatsappState.lastError =
            statusCode === DisconnectReason.connectionReplaced
              ? "Esta sessão do WhatsApp foi substituída por outra conexão. Verifique os dispositivos vinculados antes de reconectar."
              : "A sessão do WhatsApp precisa ser desvinculada manualmente antes de um novo pareamento.";
          publishEvent("connection.error", {
            statusCode,
            message: whatsappState.lastError,
          });
          logger.warn(
            { statusCode },
            "Sessão do WhatsApp exige ação administrativa explícita",
          );
          return;
        }
        if (error) {
          whatsappState.lastError = "A conexão com o WhatsApp foi interrompida.";
          publishEvent("connection.error", {
            statusCode: statusCode ?? null,
            message: whatsappState.lastError,
          });
          logger.warn({ statusCode }, "Conexão com o WhatsApp encerrada");
        } else {
          whatsappState.lastError = null;
        }
        scheduleReconnect();
      }
    });

    socket.ev.on("messages.update", updates => {
      if (generation !== connectionGeneration || whatsappState.sock !== activeSocket) return;
      for (const {key, update} of updates) {
        if (key.fromMe && key.id && isBotReplyId(key.id) && typeof update.status === "number" && update.status >= 3) {
          void recordReplyAcknowledgment(key.id, key.remoteJid ?? null, update.status).catch(() => logger.warn("Falha ao registrar ACK"));
        }
      }
    });
    socket.ev.on("group-participants.update", ({ id, participants, action }) => {
      if (generation !== connectionGeneration || whatsappState.sock !== activeSocket || !id.endsWith("@g.us")) return;
      if (action !== "add" && action !== "remove") return;
      const own = new Set([activeSocket.user?.id,activeSocket.user?.lid].map(normalizeParticipant).filter(Boolean));
      const members = participants.map(participant => normalizeParticipant(typeof participant === "string" ? participant : (participant as {id?:string}).id)).filter((jid): jid is string => Boolean(jid) && !own.has(jid));
      if (!members.length) return;
      messageQueue = messageQueue.then(async () => {
        if (generation !== connectionGeneration || whatsappState.sock !== activeSocket) return;
        groupIdentities.delete(id);
        await rememberObservedGroup(activeSocket,id);
        await processParticipantAutomation(resilientSocket,id,action,members);
      }).catch(() => logger.warn("Falha ao processar evento de participante"));
    });
    socket.ev.on("messages.upsert", ({ messages, type }) => {
      if (
        generation !== connectionGeneration ||
        whatsappState.sock !== activeSocket
      ) {
        return;
      }
      if (type !== "notify") return;
      const receivedAt=Date.now();
      for(const message of messages){
        const jid=message.key.remoteJid;
        if(jid?.endsWith("@g.us")&&message.message&&isManualIncomingMessage(message.key)&&hasNormalUserContent(normalizeMessageContent(message.message),message.messageStubType))cancelCommunityConversation(jid);
      }
      messageQueue = messageQueue.then(async () => {
        if (generation !== connectionGeneration || whatsappState.sock !== activeSocket) return;
        await processMessages(activeSocket, messages, receivedAt);
      }).catch((error: unknown) => {
        logger.error(
          safeErrorDetails(error),
          "Erro ao processar mensagens recebidas",
        );
        publishEvent("connection.error", {
          message: "Falha ao processar uma mensagem recebida.",
        });
      });
    });
  } catch (error) {
    if (generation !== connectionGeneration) return;
    isStarting = false;
    whatsappState.sock = null;
    whatsappState.status = "error";
    whatsappState.lastError = "Não foi possível iniciar a conexão com o WhatsApp.";
    const errorName =
      typeof error === "object" && error !== null && "name" in error
        ? String(error.name)
        : "UnknownError";
    logger.error({ errorName }, "Falha ao iniciar conexão com WhatsApp");
    publishEvent("connection.error", {
      message: whatsappState.lastError,
    });
    scheduleReconnect("error");
  }
}

export async function startWhatsAppBot(manual = true): Promise<void> {
  if (manual) await db.update(botSettingsTable).set({ desiredConnection: true }).where(eq(botSettingsTable.id, "primary"));
  const [settings] = await db.select({ desired: botSettingsTable.desiredConnection }).from(botSettingsTable).where(eq(botSettingsTable.id, "primary"));
  shouldReconnect = settings?.desired !== false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (instanceLockRetryTimer) {
    clearTimeout(instanceLockRetryTimer);
    instanceLockRetryTimer = null;
  }
  if (!(await ensureInstanceLock())) return;
  if (!shouldReconnect) return;
  await openWhatsAppConnection();
}

let lastPairingCodeAt=0;
export async function generatePhonePairingCode(phone:string):Promise<string> {
  if (!whatsappInstanceLock.isHeld() || whatsappState.status!=="waiting_qr" || !whatsappState.sock) throw new Error("Aguarde o QR inicial de uma sessão não vinculada.");
  if (Date.now()-lastPairingCodeAt<30_000) throw new Error("Aguarde 30 segundos antes de solicitar outro código.");
  const socket=whatsappState.sock as unknown as WASocket;
  const generation=connectionGeneration;
  lastPairingCodeAt=Date.now();
  const code=await socket.requestPairingCode(phone);
  if (generation!==connectionGeneration || whatsappState.sock!==socket as unknown as ActiveSocket) throw new Error("A sessão mudou. Solicite outro código.");
  if (!/^[A-Z0-9]{8}$/i.test(code.replace(/-/g,""))) throw new Error("Código de pareamento inválido.");
  return code;
}

export function ownsWhatsAppSessionProcess(): boolean {
  return whatsappInstanceLock.isHeld();
}

export async function disconnectWhatsApp(): Promise<void> {
  if (!whatsappInstanceLock.isHeld()) {
    throw new Error("Esta instância não controla a sessão WhatsApp.");
  }
  await db.update(botSettingsTable).set({ desiredConnection: false }).where(eq(botSettingsTable.id, "primary"));
  shouldReconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  connectionGeneration += 1;
  clearQrExpiryTimer();
  if (stableConnectionTimer) {
    clearTimeout(stableConnectionTimer);
    stableConnectionTimer = null;
  }
  const socket = whatsappState.sock;
  whatsappState.sock = null;
  whatsappState.qr = null;
  whatsappState.qrTimestamp = null;
  whatsappState.qrExpiresAt = null;
  whatsappState.qrExpired = false;
  whatsappState.lastError = null;
  whatsappState.status = "disconnected";
        whatsappState.connectedAt = null;
  isStarting = false;

  try {
    socket?.end(new Error("Conexão encerrada pelo administrador."));
  } catch (error) {
    logger.warn({ errorName: error instanceof Error ? error.name : "UnknownError" }, "Falha ao encerrar socket do WhatsApp");
  }

  await credentialWrites;
  await updateWhatsAppSessionStatus(false);
  publishEvent("whatsapp.disconnected", { manual: true });
  logger.info("WhatsApp desconectado pelo administrador; sessão preservada");
}

export async function restartWhatsApp(): Promise<void> {
  if (!whatsappInstanceLock.isHeld()) {
    throw new Error("Esta instância não controla a sessão WhatsApp.");
  }
  await db.update(botSettingsTable).set({ desiredConnection: true }).where(eq(botSettingsTable.id, "primary"));
  shouldReconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  connectionGeneration += 1;
  clearQrExpiryTimer();
  if (stableConnectionTimer) {
    clearTimeout(stableConnectionTimer);
    stableConnectionTimer = null;
  }
  const socket = whatsappState.sock;
  whatsappState.sock = null;
  whatsappState.qr = null;
  whatsappState.qrTimestamp = null;
  whatsappState.qrExpiresAt = null;
  whatsappState.qrExpired = false;
  whatsappState.lastError = null;
  whatsappState.status = "connecting";
  isStarting = false;
  socket?.end(new Error("Conexão reiniciada pelo administrador."));
  await credentialWrites;
  await updateWhatsAppSessionStatus(false);
  publishEvent("whatsapp.restarting", { manual: true });
  shouldReconnect = true;
  await openWhatsAppConnection();
}

export async function unlinkWhatsApp(): Promise<void> {
  if (!whatsappInstanceLock.isHeld()) {
    throw new Error("Esta instância não controla a sessão WhatsApp.");
  }
  await db.update(botSettingsTable).set({ desiredConnection: false }).where(eq(botSettingsTable.id, "primary"));
  shouldReconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  connectionGeneration += 1;
  clearQrExpiryTimer();
  if (stableConnectionTimer) {
    clearTimeout(stableConnectionTimer);
    stableConnectionTimer = null;
  }
  const socket = whatsappState.sock;
  const wasConnected = whatsappState.status === "connected";
  whatsappState.sock = null;
  whatsappState.qr = null;
  whatsappState.qrTimestamp = null;
  whatsappState.qrExpiresAt = null;
  whatsappState.qrExpired = false;
  whatsappState.lastError = null;
  whatsappState.status = "disconnected";
        whatsappState.connectedAt = null;
  isStarting = false;

  try {
    if (socket && wasConnected) {
      await socket.logout();
    } else {
      socket?.end(new Error("Sessão removida pelo administrador."));
    }
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : "UnknownError" },
      "Falha ao encerrar socket durante desvinculação explícita",
    );
  }
  await credentialWrites;
  await deletePersistentAuthState();
  publishEvent("whatsapp.disconnected", { manual: true, sessionDeleted: true });
  logger.info("Sessão do WhatsApp removida por ação administrativa explícita");
}

export async function stopWhatsAppForShutdown(): Promise<void> {
  shouldReconnect = false;
  connectionGeneration += 1;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (instanceLockRetryTimer) {
    clearTimeout(instanceLockRetryTimer);
    instanceLockRetryTimer = null;
  }
  if (instanceLockHealthTimer) {
    clearInterval(instanceLockHealthTimer);
    instanceLockHealthTimer = null;
  }
  clearQrExpiryTimer();
  if (stableConnectionTimer) {
    clearTimeout(stableConnectionTimer);
    stableConnectionTimer = null;
  }
  const socket = whatsappState.sock;
  whatsappState.sock = null;
  whatsappState.qr = null;
  whatsappState.qrTimestamp = null;
  whatsappState.qrExpiresAt = null;
  whatsappState.qrExpired = false;
  isStarting = false;
  socket?.end(new Error("Servidor sendo encerrado."));
  try {
    await updateWhatsAppSessionStatus(false);
  } catch (error) {
    logger.warn(
      safeErrorDetails(error),
      "Falha ao atualizar o status no encerramento",
    );
  }
  try {
    await whatsappInstanceLock.release();
  } catch (error) {
    logger.warn(
      safeErrorDetails(error),
      "Falha ao liberar o controle exclusivo no encerramento",
    );
  }
}
