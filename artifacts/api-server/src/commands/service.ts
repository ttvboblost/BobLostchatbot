import { and, eq, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import {
  afkStatusesTable,
  authorizedGroupsTable,
  botSettingsTable,
  commandLogsTable,
  commandsTable,
  db,
  groupAutomationsTable,
  processedMessageEventsTable,
  replyOutboxTable,
} from "@workspace/db";
import { greetingFor, extractStreamLinks, conversationReply } from "../automations/community.js";
import { QuietConversation } from "../automations/quiet-conversation.js";
import { TEST_HEARTBEAT_GROUP,TEST_HEARTBEAT_INTERVAL_MS,TEST_HEARTBEAT_ACTION,TEST_HEARTBEAT_MARKER,TEST_HEARTBEAT_TEXT,isTestHeartbeatGroup,testHeartbeatDue,buildHeartbeatDiagnostic,type GroupDiagnostics } from "../automations/test-heartbeat.js";
import { registerStreams } from "../automations/stream-registration.js";
import { buildPingResponse } from "../whatsapp/ping.js";
import { whatsappState, type ActiveSocket } from "../whatsapp/state.js";
import { publishEvent } from "../websocket/hub.js";
import {
  isMessageEligibleForReply,
  parseCommand,
  renderCommandResponse,
} from "./processor.js";
import { readPanelConfig, isConfiguredAdmin } from "../panel/config.js";
import { logger } from "../lib/logger.js";
import { applicableAutomation, dailyDue, matchAutoReply, readAutomationConfig, renderAutomation } from "../automations/config.js";

interface IncomingGroupMessage {
  socket: ActiveSocket;
  groupId: string;
  senderJid: string | null;
  senderName: string | null;
  senderAliases?: string[];
  text: string | null;
  messageId?: string;
  mentionedJids?: string[];
  hasUserContent?: boolean;
  botMentioned?: boolean;
  receivedAt?: number;
  verifiedAdminIdentityHash?: string;
}

const DEFAULT_AFK_REASON = "Não informou um motivo.";
const MESSAGE_ID_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MESSAGE_ID_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastMessageIdPruneAt = 0;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
interface ProcessingContext { tx: Transaction; replies: string[]; conversation?: string; }
const communityConversation=new QuietConversation();
export function cancelCommunityConversation(groupId:string):void { communityConversation.cancel(groupId); }

async function writeCommandLog(
  tx: Transaction,
  groupId: string,
  senderJid: string | null,
  commandName: string,
  status: string,
  commandId: string | null,
  failure?: SendFailureDiagnostic,
): Promise<void> {
  await tx.insert(commandLogsTable).values({
    groupId,
    senderJid,
    commandName,
    status,
    commandId,
    errorName: failure?.errorName ?? null,
    errorMessage: failure?.errorMessage ?? null,
    errorCode:
      failure?.errorCode === undefined ? null : String(failure.errorCode),
    errorStatusCode: failure?.statusCode ?? null,
    errorContext: failure?.context ?? null,
  });
}

interface SendFailureDiagnostic {
  errorName: string;
  errorMessage: string;
  errorCode?: string | number;
  statusCode?: number;
  context: Record<string, unknown>;
}

function getSafeErrorDetails(error: unknown): {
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
        ? error.message.slice(0, 500)
        : "Baileys sendMessage failed without an error message",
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

function sanitizeFailureMessage(message: string): string {
  return message
    .replace(
      /\b(password|token|secret|authorization|cookie|session)\b(\s*[:=]\s*)[^\s,;]+/gi,
      "$1$2[REDACTED]",
    )
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/\S+/gi, "[REDACTED_URL]")
    .slice(0, 500);
}

function participantMention(jid: string): string {
  const userId = jid.split("@", 1)[0]?.split(":", 1)[0];
  return `@${userId || "participante"}`;
}

export function formatAfkDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  if (totalSeconds === 0) return "menos de 1 segundo";
  if (totalSeconds < 60) {
    return `${totalSeconds} ${totalSeconds === 1 ? "segundo" : "segundos"}`;
  }
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const minuteText = `${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
    if (seconds === 0) return minuteText;
    return `${minuteText} e ${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
  }

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const hourText = `${hours} ${hours === 1 ? "hora" : "horas"}`;
  if (minutes === 0) return hourText;
  return `${hourText} e ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
}

async function claimMessageEvent(
  tx: Transaction,
  groupId: string,
  messageId: string,
): Promise<boolean> {
  const [claimed] = await tx
    .insert(processedMessageEventsTable)
    .values({ groupId, messageId })
    .onConflictDoNothing()
    .returning({ messageId: processedMessageEventsTable.messageId });

  if (!claimed) return false;

  const now = Date.now();
  if (now - lastMessageIdPruneAt >= MESSAGE_ID_PRUNE_INTERVAL_MS) {
    lastMessageIdPruneAt = now;
    void db
      .delete(processedMessageEventsTable)
      .where(
        lt(
          processedMessageEventsTable.processedAt,
          new Date(now - MESSAGE_ID_RETENTION_MS),
        ),
      )
      .catch((error: unknown) => {
        logger.warn(
          getSafeErrorDetails(error),
          "Falha ao limpar identificadores antigos de mensagens",
        );
      });
  }
  return true;
}
async function claimParticipantEvent(tx: Transaction, groupId: string, action: string, jid: string, now: Date): Promise<boolean> {
  const messageId = "automation_member:" + action + ":" + createHash("sha256").update(jid).digest("hex");
  const [row] = await tx.insert(processedMessageEventsTable).values({groupId,messageId,processedAt:now}).onConflictDoUpdate({
    target:[processedMessageEventsTable.groupId,processedMessageEventsTable.messageId],
    set:{processedAt:now},
    setWhere:lt(processedMessageEventsTable.processedAt,new Date(now.getTime()-120_000)),
  }).returning({messageId:processedMessageEventsTable.messageId});
  return Boolean(row);
}

const pendingSends = new Set<string>();
type QueuedReply = typeof replyOutboxTable.$inferSelect;

async function finishReply(reply: QueuedReply, status: "accepted" | "delivered" | "blocked" | "pending" | "failed", failure?: SendFailureDiagnostic): Promise<void> {
  const success = status === "accepted" || status === "delivered";
  await db.transaction(async tx => {
    const [changed] = await tx.update(replyOutboxTable).set({
      status,
      ...(failure ? { attempts: reply.attempts + 1, nextAttemptAt: new Date(Date.now() + Math.min(300_000, 10_000 * 2 ** (reply.attempts + 1))) } : {}),
      ...(status !== "pending" ? { text: "", mentions: [] } : {}),
    }).where(and(eq(replyOutboxTable.id, reply.id), inArray(replyOutboxTable.status, status === "delivered" ? ["pending", "accepted"] : ["pending"]))).returning();
    if (!changed || !reply.commandLogId) return;
    await tx.update(commandLogsTable).set({
      status: success ? reply.acceptedStatus : reply.failureStatus,
      ...(failure ? {
        errorName: failure.errorName,
        errorMessage: failure.errorMessage,
        errorCode: failure.errorCode === undefined ? null : String(failure.errorCode),
        errorStatusCode: failure.statusCode ?? null,
        errorContext: failure.context,
      } : {}),
    }).where(eq(commandLogsTable.id, reply.commandLogId));
  });
}

function eventForReply(reply: QueuedReply, sent: boolean): void {
  const event = { afk_activated: "afk.activated", afk_returned: "afk.returned", afk_mention: "afk.mentioned" }[reply.action] ?? "command.executed";
  publishEvent(event, { groupId: reply.groupId, action: reply.action, sent,
    status: sent ? reply.acceptedStatus : reply.failureStatus });
}

async function getGroupHeartbeatDiagnostics(groupId:string,excludeId:string):Promise<GroupDiagnostics>{
  const cutoff=new Date(Date.now()-24*60*60_000);
  const [stats,afk]=await Promise.all([
    db.select({
      sent:sql<number>`count(*) filter (where ${replyOutboxTable.status} in ('accepted','delivered') and ${replyOutboxTable.createdAt} >= ${cutoff.toISOString()}::timestamptz)::int`,
      delivered:sql<number>`count(*) filter (where ${replyOutboxTable.status} = 'delivered' and ${replyOutboxTable.createdAt} >= ${cutoff.toISOString()}::timestamptz)::int`,
      commands:sql<number>`count(*) filter (where ${replyOutboxTable.status} in ('accepted','delivered') and (${replyOutboxTable.action} like 'command_%' or ${replyOutboxTable.action} = 'afk_activated') and ${replyOutboxTable.createdAt} >= ${cutoff.toISOString()}::timestamptz)::int`,
      pending:sql<number>`count(*) filter (where ${replyOutboxTable.status} = 'pending')::int`,
      failed:sql<number>`count(*) filter (where ${replyOutboxTable.status} = 'failed' and ${replyOutboxTable.createdAt} >= ${cutoff.toISOString()}::timestamptz)::int`,
    }).from(replyOutboxTable).where(and(eq(replyOutboxTable.groupId,groupId),ne(replyOutboxTable.id,excludeId),ne(replyOutboxTable.action,TEST_HEARTBEAT_ACTION))),
    db.select({afk:sql<number>`count(*)::int`}).from(afkStatusesTable).where(eq(afkStatusesTable.groupId,groupId)),
  ]);
  if(!stats[0]||!afk[0])throw new Error("Diagnostic unavailable");
  return {...stats[0],afk:afk[0].afk};
}

async function attemptReply(socket: ActiveSocket, input: QueuedReply): Promise<void> {
  if (pendingSends.has(input.id)) return;
  pendingSends.add(input.id);
  try {
    const [reply] = await db.select().from(replyOutboxTable).where(and(eq(replyOutboxTable.id, input.id), eq(replyOutboxTable.status, "pending"))).limit(1);
    if (!reply) return;
    const [group] = await db.select({ allowed: authorizedGroupsTable.isAuthorized, name:authorizedGroupsTable.groupName })
      .from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId, reply.groupId)).limit(1);
    if (!group?.allowed || !reply.groupId.endsWith("@g.us")) {
      await finishReply(reply, "blocked", { errorName: "BlockedGroup", errorMessage: "Grupo não autorizado", context: reply.diagnosticContext ?? {} });
      eventForReply(reply, false);
      return;
    }
    const [panelRow] = await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
    const panel=readPanelConfig(panelRow?.config);
    const autoGated=reply.action.startsWith("command_") || reply.action.startsWith("afk_") || reply.action.startsWith("automation_faq_") || reply.action==="automation_rules" || reply.action.startsWith("community_") || reply.action===TEST_HEARTBEAT_ACTION;
    const verifiedAdmin=Boolean(panel.adminPhone && reply.diagnosticContext?.adminIdentityHash===createHash("sha256").update(panel.adminPhone).digest("hex"));
    if ((autoGated&&!panel.autoReply) || (panel.maintenance&&!verifiedAdmin) || (reply.action==="automation_welcome"&&!panel.welcome)) {
      await finishReply(reply,"blocked",{errorName:"PanelDisabled",errorMessage:"Recurso desativado",context:reply.diagnosticContext??{}});
      return;
    }
    if(reply.action===TEST_HEARTBEAT_ACTION){
      const matching=await db.select({id:authorizedGroupsTable.groupId}).from(authorizedGroupsTable).where(sql`lower(btrim(${authorizedGroupsTable.groupName})) = ${TEST_HEARTBEAT_GROUP}`).limit(2);
      if(!isTestHeartbeatGroup(group.name)||matching.length!==1||matching[0]?.id!==reply.groupId||Date.now()-reply.createdAt.getTime()>120_000){
        await finishReply(reply,"blocked",{errorName:"ExpiredTestHeartbeat",errorMessage:"Grupo de teste alterado ou aviso expirado",context:reply.diagnosticContext??{}});
        return;
      }
    }
    if (reply.action.startsWith("automation_")) {
      const [settings] = await db.select().from(groupAutomationsTable).where(eq(groupAutomationsTable.groupId,reply.groupId)).limit(1);
      const config = readAutomationConfig(settings?.config);
      const maxAge = reply.action.startsWith("automation_daily_") ? 120_000 : 600_000;
      if (!config || !applicableAutomation(config,reply.action) || Date.now()-reply.createdAt.getTime()>maxAge) {
        await finishReply(reply,"blocked",{errorName:"AutomationExpiredOrDisabled",errorMessage:"Automação desativada ou aviso expirado",context:reply.diagnosticContext??{}});
        return;
      }
    }
    if(reply.action.startsWith("community_") && Date.now()-reply.createdAt.getTime()>(reply.action==="community_conversation"?45_000:120_000)){
      await finishReply(reply,"blocked",{errorName:"ExpiredCommunityReply",errorMessage:"Resposta de comunidade expirada",context:reply.diagnosticContext??{}});
      return;
    }
    if(reply.action==="command_ping" && Date.now()-reply.createdAt.getTime()>120_000){
      await finishReply(reply,"blocked",{errorName:"ExpiredPing",errorMessage:"Teste de latência expirado",context:reply.diagnosticContext??{}});
      return;
    }
    try {
      const receivedAt=typeof reply.diagnosticContext?.pingReceivedAt==="number"?reply.diagnosticContext.pingReceivedAt:reply.createdAt.getTime();
      let text=reply.text;
      if(reply.action==="command_ping")text=await buildPingResponse(socket,receivedAt);
      if(reply.action===TEST_HEARTBEAT_ACTION){
        // Check the actual name also during retries, not only during scheduling.
        const metadata=await socket.groupMetadata(reply.groupId);
        if(!isTestHeartbeatGroup(metadata.subject)){
          await finishReply(reply,"blocked",{errorName:"RenamedTestHeartbeatGroup",errorMessage:"Nome do grupo alterado",context:reply.diagnosticContext??{}});
          return;
        }
        text=await buildHeartbeatDiagnostic(socket,whatsappState.connectedAt,()=>getGroupHeartbeatDiagnostics(reply.groupId,reply.id));
      }
      const result = await socket.sendMessage(reply.groupId,
        { text, ...(reply.mentions.length ? { mentions: reply.mentions } : {}) },
        { messageId: reply.id });
      if (!result || typeof result !== "object" || !("key" in result) || !result.key || typeof result.key !== "object" || !("id" in result.key) || !result.key.id) {
        throw new Error("WhatsApp did not return a message key");
      }
    } catch (error) {
      const details = getSafeErrorDetails(error);
      const failure: SendFailureDiagnostic = {
        ...details, errorMessage: sanitizeFailureMessage(details.errorMessage),
        context: {
          ...reply.diagnosticContext,
          socketConnectedAfter: socket.getSendDiagnostics?.()?.connected ?? null,
          socketGenerationAfter: socket.getSendDiagnostics?.()?.generation ?? null,
        },
      };
      await finishReply(reply, reply.attempts + 1 >= 5 ? "failed" : "pending", failure);
      logger.warn({ errorName: failure.errorName, errorCode: failure.errorCode, groupId: reply.groupId, action: reply.action }, "Falha de envio; fila atualizada");
      eventForReply(reply, false);
      return;
    }
    // Socket acceptance is not proof of delivery to a participant.
    await finishReply(reply, "accepted");
    eventForReply(reply, true);
  } finally { pendingSends.delete(input.id); }
}

export async function recordReplyAcknowledgment(id: string, groupId: string | null, status: number): Promise<void> {
  if (!groupId?.endsWith("@g.us") || status < 3) return;
  const [reply] = await db.select().from(replyOutboxTable).where(and(eq(replyOutboxTable.id, id), eq(replyOutboxTable.groupId, groupId))).limit(1);
  if (reply) await finishReply(reply, "delivered");
}

let retryRunning = false;
export async function retryPendingReplies(socket: ActiveSocket): Promise<void> {
  if (retryRunning) return;
  retryRunning = true;
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const expired = await db.select().from(replyOutboxTable).where(and(eq(replyOutboxTable.status, "pending"), lt(replyOutboxTable.createdAt, cutoff))).limit(100);
    for (const row of expired) await finishReply(row, "failed", { errorName: "ExpiredReply", errorMessage: "Resposta expirou na fila", context: row.diagnosticContext ?? {} });
    await db.delete(replyOutboxTable).where(and(ne(replyOutboxTable.status, "pending"), lt(replyOutboxTable.createdAt, cutoff)));
    const rows = await db.select().from(replyOutboxTable).where(and(
      eq(replyOutboxTable.status, "pending"), lte(replyOutboxTable.nextAttemptAt, new Date())
    )).orderBy(replyOutboxTable.createdAt).limit(20);
    for (const row of rows) {
      try {
        await attemptReply(socket, row);

      } catch { /* bounded backoff is persisted by attemptReply */ }
    }
  } finally { retryRunning = false; }
}

async function enqueueGroupReply(
  context: ProcessingContext,
  message: IncomingGroupMessage,
  text: string,
  options: { mentions?: string[]; action: string; commandName: string; commandId?: string | null; acceptedStatus: string; failureStatus: string },
): Promise<void> {
  if (!message.groupId.endsWith("@g.us")) throw new Error("Invalid group reply destination");
  const socketBefore = message.socket.getSendDiagnostics?.() ?? null;
  const diagnostic = {
    action: options.action, groupId: message.groupId, destinationJid: message.groupId,
    destinationType: "group",
    socketConnectedBefore: socketBefore?.connected ?? null,
    socketGenerationBefore: socketBefore?.generation ?? null,
    incomingMessageId: message.messageId ?? null,
    ...(options.action==="command_ping"?{pingReceivedAt:message.receivedAt??Date.now()}:{}),
    ...(message.verifiedAdminIdentityHash ? {adminIdentityHash:message.verifiedAdminIdentityHash}:{}),
    mentionCount: options.mentions?.length ?? 0,
    mentionDomains: [...new Set((options.mentions ?? []).map(jid => jid.split("@").at(-1) ?? "unknown"))],
  };
  const id = "BAE5B10C" + createHash("sha256")
    .update(JSON.stringify([message.groupId, message.messageId ?? randomBytes(16).toString("hex"), options.action]))
    .digest("hex").slice(0, 24).toUpperCase();
  const [row] = await context.tx.insert(replyOutboxTable).values({
    id, groupId: message.groupId, text, mentions: options.mentions ?? [],
    action: options.action, acceptedStatus: options.acceptedStatus, failureStatus: options.failureStatus,
    diagnosticContext: diagnostic, nextAttemptAt: new Date(Date.now() + 60_000),
  }).onConflictDoNothing().returning();
  if (!row) return; // Same event/action already durably queued.
  const [log] = await context.tx.insert(commandLogsTable).values({
    groupId: message.groupId, senderJid: message.senderJid, commandName: options.commandName,
    commandId: options.commandId ?? null, status: "queued",
  }).returning({ id: commandLogsTable.id });
  if (!log) throw new Error("Could not create reply log");
  await context.tx.update(replyOutboxTable).set({ commandLogId: log.id }).where(eq(replyOutboxTable.id, id));
  context.replies.push(id);
}

async function claimCommunityCooldown(tx:Transaction,groupId:string,key:string,durationMs:number):Promise<boolean>{
  const now=new Date();
  const [row]=await tx.insert(processedMessageEventsTable).values({groupId,messageId:"community_cooldown:"+key,processedAt:now}).onConflictDoUpdate({
    target:[processedMessageEventsTable.groupId,processedMessageEventsTable.messageId],set:{processedAt:now},
    setWhere:lt(processedMessageEventsTable.processedAt,new Date(now.getTime()-durationMs)),
  }).returning({messageId:processedMessageEventsTable.messageId});
  return Boolean(row);
}
export async function processIncomingCommand(message: IncomingGroupMessage): Promise<void> {
  message.receivedAt??=Date.now();
  cancelCommunityConversation(message.groupId);
  const result = await db.transaction(async tx => {
    const context: ProcessingContext = { tx, replies: [] };
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${message.groupId}, 0))`);
    await prepareIncomingCommand(context, message);
    return {ids:context.replies,conversation:context.conversation};
  });
  await dispatchQueuedReplies(message.socket,result.ids);
  if(result.conversation&&message.messageId){
    const text=result.conversation;
    communityConversation.schedule(message.groupId,async stillQuiet=>{
      const ids=await db.transaction(async tx=>{
        const context:ProcessingContext={tx,replies:[]};
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${message.groupId}, 0))`);
        if(!stillQuiet())return context.replies;
        const [group]=await tx.select({allowed:authorizedGroupsTable.isAuthorized}).from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,message.groupId)).limit(1);
        const [row]=await tx.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
        const config=readPanelConfig(row?.config);
        if(!group?.allowed||!config.autoReply||config.maintenance||!stillQuiet()||!message.messageId)return context.replies;
        // Persist the 15-minute interval across process restarts.
        if(!await claimMessageEvent(tx,message.groupId,message.messageId)||!await claimCommunityCooldown(tx,message.groupId,"conversation",15*60_000)||!stillQuiet())return context.replies;
        await enqueueGroupReply(context,message,text,{action:"community_conversation",commandName:"conversa",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
        return context.replies;
      });
      if(stillQuiet())await dispatchQueuedReplies(message.socket,ids);
      else for(const id of ids){
        const [reply]=await db.select().from(replyOutboxTable).where(eq(replyOutboxTable.id,id)).limit(1);
        if(reply)await finishReply(reply,"blocked",{errorName:"ConversationResumed",errorMessage:"Grupo voltou a conversar",context:reply.diagnosticContext??{}});
      }
    },error=>logger.warn(getSafeErrorDetails(error),"Falha na participação automática"));
  }
}
async function dispatchQueuedReplies(socket: ActiveSocket, ids: string[]): Promise<void> {
  // Transaction already committed: interrupted sends remain in the durable outbox.
  for (const id of ids) {
    const [row] = await db.select().from(replyOutboxTable).where(eq(replyOutboxTable.id,id)).limit(1);
    if (row) await attemptReply(socket,row);
  }
}
async function prepareIncomingCommand(context: ProcessingContext, message: IncomingGroupMessage): Promise<void> {
  const { tx } = context;
  const [panelRow] = await tx.select({ config:botSettingsTable.panelConfig,timezone:botSettingsTable.timezone }).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
  const panel = readPanelConfig(panelRow?.config);
  const parsed = message.text ? parseCommand(message.text,panel.prefix) : null;
  if (parsed) {
    logger.info(
      {
        groupId: message.groupId,
        messageId: message.messageId ?? null,
        commandName: parsed.name,
        senderPresent: Boolean(message.senderJid),
      },
      "Comando recebido no grupo",
    );
    publishEvent("command.received", {
      groupId: message.groupId,
      commandName: parsed.name,
    });
  }

  const [group] = await tx
    .select()
    .from(authorizedGroupsTable)
    .where(eq(authorizedGroupsTable.groupId, message.groupId))
    .limit(1);

  const eligible = isMessageEligibleForReply({
    remoteJid: message.groupId,
    fromMe: false,
    groupAuthorized: group?.isAuthorized === true,
  });
  if (!eligible) {
    if (parsed) {
      await writeCommandLog(
        tx,        message.groupId,
        message.senderJid,
        parsed.name,
        "blocked_group",
        null,
      );
      logger.info(
        { groupId: message.groupId, commandName: parsed.name },
        "Comando ignorado: grupo não autorizado",
      );
    }
    return;
  }

  const senderAliases = [...new Set([message.senderJid, ...(message.senderAliases ?? [])].filter((jid): jid is string => Boolean(jid)))];
  const verifiedAdmin=isConfiguredAdmin(panel,senderAliases);
  if (!panel.autoReply || (panel.maintenance && !verifiedAdmin)) return;
  if (verifiedAdmin) message.verifiedAdminIdentityHash=createHash("sha256").update(panel.adminPhone).digest("hex");
  const mentionedJids = [
    ...new Set(
      (message.mentionedJids ?? []).filter(
        (jid) => typeof jid === "string" && jid.length > 0 && !senderAliases.includes(jid),
      ),
    ),
  ];
  const hasUserContent =
    message.hasUserContent ?? Boolean(message.text?.trim());
  const ownAfkRows =
    message.senderJid && hasUserContent
      ? await tx
          .select()
          .from(afkStatusesTable)
          .where(
            and(
              eq(afkStatusesTable.groupId, message.groupId),
              or(inArray(afkStatusesTable.userJid, senderAliases), sql`${afkStatusesTable.aliases} && ARRAY[${sql.join(senderAliases.map(jid => sql`${jid}`), sql`, `)}]::text[]`),
            ),
          )
          .orderBy(sql`${afkStatusesTable.activatedAt} DESC`)
      : [];
  const ownAfk = ownAfkRows[0];
  const candidateAfkMentions =
    mentionedJids.length > 0
      ? await tx
          .select()
          .from(afkStatusesTable)
          .where(
            and(
              eq(afkStatusesTable.groupId, message.groupId),
              or(inArray(afkStatusesTable.userJid, mentionedJids), sql`${afkStatusesTable.aliases} && ARRAY[${sql.join(mentionedJids.map(jid => sql`${jid}`), sql`, `)}]::text[]`),
            ),
          )
      : [];
  const afkMentions = candidateAfkMentions.filter(row => !ownAfkRows.some(own => own.userJid === row.userJid));
  const isAfkActivation = parsed?.name === "afk";
  const hasAfkAction = Boolean(isAfkActivation || ownAfk || afkMentions.length);
  if (
    message.messageId &&
    (parsed || hasAfkAction) &&
    !(await claimMessageEvent(tx, message.groupId, message.messageId))
  ) {
    logger.debug(
      { groupId: message.groupId, messageId: message.messageId },
      "Evento Baileys duplicado ignorado",
    );
    return;
  }

  if (isAfkActivation) {
    if (!message.senderJid) {
      await writeCommandLog(
        tx,        message.groupId,
        null,
        "afk",
        "missing_sender",
        null,
      );
      logger.warn(
        { groupId: message.groupId, messageId: message.messageId ?? null },
        "Comando AFK ignorado: identificador do participante ausente",
      );
      return;
    }
    const reason = parsed.argumentsText.slice(0, 1000) || DEFAULT_AFK_REASON;
    const canonicalJid = ownAfk?.userJid ?? message.senderJid;
    const [afkStatus] = await tx
      .insert(afkStatusesTable)
      .values({
        groupId: message.groupId,
        userJid: canonicalJid,
        aliases: [...new Set([...senderAliases, ...ownAfkRows.flatMap(row => [row.userJid, ...row.aliases])])],
        reason,
        activatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [afkStatusesTable.groupId, afkStatusesTable.userJid],
        set: { reason, aliases: [...new Set([...senderAliases, ...ownAfkRows.flatMap(row => [row.userJid, ...row.aliases])])], activatedAt: new Date() },
      })
      .returning();
    if (ownAfkRows.length > 1) await tx.delete(afkStatusesTable).where(and(eq(afkStatusesTable.groupId, message.groupId), inArray(afkStatusesTable.userJid, ownAfkRows.slice(1).map(row => row.userJid))));
    const mention = participantMention(message.senderJid);
    await enqueueGroupReply(context, message,
      `😴 ${mention} está AFK!\n\n📝 Motivo: ${afkStatus?.reason ?? reason}`,
      { mentions: [message.senderJid], action: "afk_activated", commandName: "afk", acceptedStatus: "afk_activated", failureStatus: "afk_activation_send_failed" });

  }

  if (!isAfkActivation && ownAfk && message.senderJid && hasUserContent) {
    const returnedAt = new Date();
    const [removedAfk] = await tx
      .delete(afkStatusesTable)
      .where(
        and(
          eq(afkStatusesTable.groupId, message.groupId),
          inArray(afkStatusesTable.userJid, ownAfkRows.map(row => row.userJid)),
        ),
      )
      .returning();
    if (removedAfk) {
      const duration = formatAfkDuration(
        returnedAt.getTime() - ownAfk.activatedAt.getTime(),
      );
      await enqueueGroupReply(context, message,
        `👋 Bem-vindo de volta, ${participantMention(message.senderJid)}!\n\n✅ Seu status AFK foi removido.\n\n⏱️ Você ficou AFK por: ${duration}.`,
        { mentions: [message.senderJid], action: "afk_returned", commandName: "afk", acceptedStatus: "afk_returned", failureStatus: "afk_return_send_failed" });

    }
  }

  if (afkMentions.length > 0) {
    const uniqueAfkRows = [
      ...new Map(afkMentions.map((status) => [status.userJid, status])).values(),
    ];
    const mentionFor = (status: typeof uniqueAfkRows[number]) => mentionedJids.find(jid => jid === status.userJid || status.aliases.includes(jid)) ?? status.userJid;
    const text = uniqueAfkRows
      .map(
        (status) =>
          `😴 ${participantMention(mentionFor(status))} está AFK!\n\n📝 Motivo: ${status.reason.trim() || DEFAULT_AFK_REASON}`,
      )
      .join("\n\n");
    await enqueueGroupReply(context, message, text, {
      mentions: [...new Set(uniqueAfkRows.map(mentionFor))], action: "afk_mention",
      commandName: "afk_mention", acceptedStatus: "afk_mention_notified", failureStatus: "afk_mention_send_failed",
    });

  }

  if (!parsed) {
    if (!message.text||!message.messageId||!message.senderJid||message.text.trimStart().startsWith(panel.prefix))return;
    const senderJid=message.senderJid;
    const validSender=/^\d+@(?:s\.whatsapp\.net|lid)$/.test(senderJid);
    if(!validSender)return;
    const links=extractStreamLinks(message.text);
    const greeting=greetingFor(message.text);
    const mention=participantMention(senderJid);
    const called=message.botMentioned===true||/^(?:(?:oi|ola|olá|ei|opa)\s+)?(?:bot|chatbot|bob\s*lost\s+chatbot)(?:\b|$)/i.test(message.text.trim());
    const claim=()=>hasAfkAction?Promise.resolve(true):claimMessageEvent(tx,message.groupId,message.messageId!);
    if(links.length){
      if(!await claim())return;
      const registration=await registerStreams(tx,{groupId:message.groupId,senderJid,aliases:senderAliases,name:message.senderName,links});
      if(registration)await enqueueGroupReply(context,message,
        "✅ "+mention+", "+(registration.created?"seu link foi salvo e seu comando foi criado!":"seus links foram atualizados!")+"\n\n🎮 Digite *"+panel.prefix+registration.name+"* para acessar seus links.",
        {mentions:[senderJid],action:"community_stream",commandName:"stream_cadastro",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
      return;
    }
    if(hasAfkAction)return; // AFK notifications have priority over casual replies.
    if(greeting){
      if(!await claim())return;
      const identity=createHash("sha256").update(senderAliases.slice().sort()[0]??senderJid).digest("hex");
      if(await claimCommunityCooldown(tx,message.groupId,"greeting:"+identity+":"+greeting,120_000)){
        await enqueueGroupReply(context,message,greeting+", "+mention+"! "+(greeting.includes("noite")?"Espero que tenha uma ótima noite.":greeting.includes("tarde")?"Espero que tenha uma ótima tarde.":"Espero que tenha um ótimo dia!"),
          {mentions:[senderJid],action:"community_greeting",commandName:"saudacao",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
      }
      return;
    }
    const [row] = await tx.select().from(groupAutomationsTable).where(eq(groupAutomationsTable.groupId,message.groupId)).limit(1);
    const config = readAutomationConfig(row?.config);
    const match = config && matchAutoReply(config,message.text);
    if (config && match && await claim()) {
      const now = new Date();
      if (!row?.lastReplyAt || now.getTime()-row.lastReplyAt.getTime() >= config.cooldownSeconds*1000) {
        await tx.update(groupAutomationsTable).set({lastReplyAt:now}).where(eq(groupAutomationsTable.groupId,message.groupId));
        const text = renderAutomation(match.text,{group:group?.groupName||"grupo",member:message.senderName||"participante"});
        await enqueueGroupReply(context,message,text,{action:"automation_"+match.id,commandName:"auto_"+match.id,acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
      }
      return;
    }else if(match)return;
    const reply=conversationReply(message.text,called,panel.prefix);
    if(reply&&called){
      if(await claim()&&await claimCommunityCooldown(tx,message.groupId,"called:"+createHash("sha256").update(senderJid).digest("hex"),30_000)){
        await enqueueGroupReply(context,message,mention+", "+reply,{mentions:[senderJid],action:"community_called",commandName:"conversa",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
      }
    }else if(reply&&!panel.maintenance)context.conversation=reply;
    return;
  }
  if (isAfkActivation) return;

  const [command] = await tx
    .select()
    .from(commandsTable)
    .where(eq(commandsTable.name, parsed.name))
    .limit(1);

  const isNativeCommandList = Boolean(command && ["comandos", "menu"].includes(parsed.name));
  const isNativeStatus = parsed.name === "status";
  const isNativePing = parsed.name === "ping";
  if (command && !command.isActive && !isNativeStatus && !isNativePing) {
    await writeCommandLog(
        tx,      message.groupId,
      message.senderJid,
      parsed.name,
      "inactive_command",
      command.id,
    );
    logger.info(
      { groupId: message.groupId, commandName: parsed.name },
      "Comando ignorado: comando desativado",
    );
    return;
  }

  let responseContent = command?.responseContent;
  if (isNativePing) responseContent = "Diagnóstico de conexão";
  if (isNativeStatus) {
    responseContent = whatsappState.status === "connected"
      ? `🤖 *STATUS DO BOT*\n\n🔌 *Conexão:* ✅ Ativo\n⏱️ *Tempo conectado:* ${formatAfkDuration(Date.now() - (whatsappState.connectedAt ?? Date.now()))}`
      : "🤖 *STATUS DO BOT*\n🔌 Conexão: indisponível";
  }
  if (isNativeCommandList) {
    const activeCommands = await tx
      .select({ name: commandsTable.name })
      .from(commandsTable)
      .where(
        and(
          eq(commandsTable.isActive, true),
          ne(commandsTable.name, "afk"),
        ),
      )
      .orderBy(commandsTable.name);
    const commandNames = new Set(activeCommands.map(({ name }) => name));
    for (const name of ["afk", "status", "ping"]) commandNames.add(name);
    const dynamicList = `Comandos disponíveis: ${[...commandNames]
      .sort((left, right) => left.localeCompare(right))
      .map((name) => `${panel.prefix}${name}`)
      .join(", ")}`;
    const customIntro = command?.isActive ? command.responseContent.trim().replace(/!([a-z0-9][a-z0-9_-]{0,31})/gi,(_,name:string)=>panel.prefix+name).replace(/USAM !/g,"USAM "+panel.prefix) : "";
    responseContent = customIntro
      ? (customIntro.includes("{comandos}") ? customIntro.replaceAll("{comandos}", dynamicList) : `${customIntro}\n\n${dynamicList}`)
      : dynamicList;
  }

  if (!responseContent) {
    await writeCommandLog(
        tx,      message.groupId,
      message.senderJid,
      parsed.name,
      "unknown_command",
      null,
    );
    logger.info(
      { groupId: message.groupId, commandName: parsed.name },
      "Comando desconhecido: nenhuma resposta cadastrada",
    );
    return;
  }

  const timezone = panelRow?.timezone ?? "America/Sao_Paulo";
  const groupName = group?.groupName?.trim() || message.groupId;
  const response = renderCommandResponse(responseContent, {
    name: message.senderName?.trim() || "pessoa",
    group: groupName,
    now: new Date(),
    timezone,
  });

  await enqueueGroupReply(context, message, response, {
    action: `command_${parsed.name}`, commandName: parsed.name, commandId: isNativePing?null:command?.id,
    acceptedStatus: "executed", failureStatus: "send_failed",
  });
}

/** One grouped welcome/farewell; all replies use the existing authorized-group outbox. */
export async function processParticipantAutomation(socket: ActiveSocket,groupId:string,action:"add"|"remove",participants:string[]):Promise<void> {
  if (!groupId.endsWith("@g.us")) return;
  const ids = await db.transaction(async tx => {
    const context: ProcessingContext={tx,replies:[]};
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${groupId},0))`);
    const [group]=await tx.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,groupId)).limit(1);
    if (!group?.isAuthorized) return context.replies;
    const [row]=await tx.select().from(groupAutomationsTable).where(eq(groupAutomationsTable.groupId,groupId)).limit(1);
    const config=readAutomationConfig(row?.config);
    const kind=action==="add"?"welcome":"farewell";
    const [panelRow]=await tx.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
    const panel=readPanelConfig(panelRow?.config);
    if (!config?.enabled || !config[kind].enabled || panel.maintenance || (kind==="welcome" && !panel.welcome)) return context.replies;
    const now=new Date(), members:string[]=[];
    for (const jid of [...new Set(participants)].filter(jid=>/^[0-9]+(?:@s\.whatsapp\.net|@lid)$/.test(jid)).slice(0,20)) {
      if (await claimParticipantEvent(tx,groupId,action,jid,now)) members.push(jid);
    }
    if (!members.length) return context.replies;
    const member=members.map(participantMention).join(", ");
    let text=renderAutomation(config[kind].text,{member,group:group.groupName||"grupo"});
    if (kind==="welcome" && config.rules.enabled && config.sendRulesOnWelcome) text=(text+"\n\n"+renderAutomation(config.rules.text,{member,group:group.groupName||"grupo"})).slice(0,4000);
    await enqueueGroupReply(context,{socket,groupId,senderJid:null,senderName:null,text:null,messageId:"auto-member:"+randomBytes(18).toString("hex")},text,
      {mentions:members,action:"automation_"+kind,commandName:"auto_"+kind,acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
    return context.replies;
  });
  await dispatchQueuedReplies(socket,ids);
}

let heartbeatRunning=false;
let heartbeatTargetState="";
function reportHeartbeatTarget(state:string){
  if(state===heartbeatTargetState)return;
  heartbeatTargetState=state;
  logger.info({state},"Destino do aviso periódico de teste");
}
export async function runTestHeartbeat(socket:ActiveSocket,now=new Date()):Promise<void>{
  if(heartbeatRunning)return;
  heartbeatRunning=true;
  try{
    const [panelRow]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
    const panel=readPanelConfig(panelRow?.config);
    if(panel.maintenance||!panel.autoReply){reportHeartbeatTarget("paused");return;}
    const candidates=await db.select().from(authorizedGroupsTable).where(sql`lower(btrim(${authorizedGroupsTable.groupName})) = ${TEST_HEARTBEAT_GROUP}`).limit(2);
    if(candidates.length!==1||!candidates[0]?.isAuthorized||!candidates[0].groupId.endsWith("@g.us")){
      reportHeartbeatTarget(candidates.length===0?"not_found":candidates.length>1?"ambiguous":"not_authorized");
      return;
    }
    const groupId=candidates[0].groupId;
    const [last]=await db.select({at:processedMessageEventsTable.processedAt}).from(processedMessageEventsTable).where(and(eq(processedMessageEventsTable.groupId,groupId),eq(processedMessageEventsTable.messageId,TEST_HEARTBEAT_MARKER))).limit(1);
    if(!testHeartbeatDue(last?.at,now))return;
    // Confirm the actual current WhatsApp name instead of trusting stale metadata.
    const metadata=await socket.groupMetadata(groupId);
    if(!isTestHeartbeatGroup(metadata.subject)){reportHeartbeatTarget("name_changed");return;}
    reportHeartbeatTarget("ready");
    const ids=await db.transaction(async tx=>{
      const context:ProcessingContext={tx,replies:[]};
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${groupId},0))`);
      const matches=await tx.select().from(authorizedGroupsTable).where(sql`lower(btrim(${authorizedGroupsTable.groupName})) = ${TEST_HEARTBEAT_GROUP}`).limit(2);
      if(matches.length!==1||matches[0]?.groupId!==groupId||!matches[0].isAuthorized)return context.replies;
      const [settings]=await tx.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
      const current=readPanelConfig(settings?.config);
      if(current.maintenance||!current.autoReply)return context.replies;
      const [claim]=await tx.insert(processedMessageEventsTable).values({groupId,messageId:TEST_HEARTBEAT_MARKER,processedAt:now}).onConflictDoUpdate({
        target:[processedMessageEventsTable.groupId,processedMessageEventsTable.messageId],
        set:{processedAt:now},
        setWhere:lte(processedMessageEventsTable.processedAt,new Date(now.getTime()-TEST_HEARTBEAT_INTERVAL_MS)),
      }).returning({messageId:processedMessageEventsTable.messageId});
      if(!claim)return context.replies;
      await enqueueGroupReply(context,{socket,groupId,senderJid:null,senderName:null,text:null,messageId:"auto-test-heartbeat:"+now.getTime()},TEST_HEARTBEAT_TEXT,{
        action:TEST_HEARTBEAT_ACTION,commandName:"auto_test_heartbeat",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed",
      });
      return context.replies;
    });
    await dispatchQueuedReplies(socket,ids);
    if(ids.length){
      const [reply]=await db.select({status:replyOutboxTable.status}).from(replyOutboxTable).where(eq(replyOutboxTable.id,ids[0]!)).limit(1);
      logger.info({status:reply?.status??"unknown"},"Aviso periódico de teste processado");
    }
  }finally{heartbeatRunning=false;}
}

let dailyRunning=false;
export async function runScheduledAutomations(socket:ActiveSocket,now=new Date()):Promise<void> {
  if (dailyRunning) return;
  dailyRunning=true;
  try {
    const [panelRow]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
    if (readPanelConfig(panelRow?.config).maintenance) return;
    const groups=await db.select({groupId:groupAutomationsTable.groupId}).from(groupAutomationsTable)
      .innerJoin(authorizedGroupsTable,eq(authorizedGroupsTable.groupId,groupAutomationsTable.groupId)).where(eq(authorizedGroupsTable.isAuthorized,true));
    for (const item of groups) {
      const groupId=item.groupId;
      const ids=await db.transaction(async tx=>{
        const context:ProcessingContext={tx,replies:[]};
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${groupId},0))`);
        const [group]=await tx.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,groupId)).limit(1);
        if (!group?.isAuthorized || !groupId.endsWith("@g.us")) return context.replies;
        const [row]=await tx.select().from(groupAutomationsTable).where(eq(groupAutomationsTable.groupId,groupId)).limit(1);
        const config=readAutomationConfig(row?.config);
        if (!config?.enabled) return context.replies;
        const due=dailyDue(config,now);
        for (const rule of due.rules) {
          const messageId="auto-daily:"+rule.id+":"+due.date;
          if (!await claimMessageEvent(tx,groupId,messageId)) continue;
          await enqueueGroupReply(context,{socket,groupId,senderJid:null,senderName:null,text:null,messageId},
            renderAutomation(rule.text,{group:group.groupName||"grupo"}),
            {action:"automation_daily_"+rule.id,commandName:"auto_daily",acceptedStatus:"automation_sent",failureStatus:"automation_send_failed"});
        }
        return context.replies;
      });
      await dispatchQueuedReplies(socket,ids);
    }
  } finally {dailyRunning=false;}
}

export async function upsertBotSettings(): Promise<void> {
  await db
    .insert(botSettingsTable)
    .values({ id: "primary" })
    .onConflictDoNothing();
  await db.transaction(async tx => {
    const [settings] = await tx.select().from(botSettingsTable).where(eq(botSettingsTable.id, "primary")).for("update");
    const seedVersion = settings?.seedVersion ?? 0;
    if (seedVersion < 1) await tx.insert(commandsTable).values([
    { name: "liveon", description: "Anuncia a live", responseContent: "🔴 *BOB LOST ESTÁ AO VIVO!*\n\n🎮 Live iniciada na Twitch!\n\n📺 Assista agora:\nhttps://twitch.tv/ttv_boblost\n\n🔥 Cola na live e fortalece a comunidade!\n💬 Interage lá no chat!\n\n━━━━━━━━━━━━━━━━━━━━━━\n\n⚡ *BOB LOST LIVE SYSTEM*", isActive: true },
    { name: "menu", description: "Menu principal", responseContent: "🎮 *BOB LOST BOT*\n\n👋 Bem-vindo ao sistema da comunidade!\n\n📌 Digite !comandos para ver todos os comandos disponíveis\n\n{comandos}", isActive: true },
    { name: "comandos", description: "Lista de comandos ativos", responseContent: "📌 *LISTA COMPLETA DE COMANDOS*\n\n{comandos}\n\n📢 TODOS OS COMANDOS USAM !", isActive: true },
    ...["jogos", "vip", "sociais"].map(name => ({ name, description: "Configure a resposta antes de ativar.", responseContent: "", isActive: false })),
    ]).onConflictDoNothing();
    if (seedVersion < 2) {
      // Explicit owner-approved social profile update, only once. Future edits remain intact.
      const socialCommand = {
        name: "sociais", description: "Redes sociais oficiais do Bob Lost", isActive: true,
        responseContent: "Twitch:\nhttps://twitch.tv/ttv_boblost_\n\nYouTube:\nhttps://youtube.com/@ttv_boblost\n\nInstagram:\nhttps://instagram.com/ttv_boblost\n\nTikTok:\nhttps://www.tiktok.com/@ttv_boblost\n\nX:\nhttps://x.com/ttv_boblost",
      };
      await tx.insert(commandsTable).values(socialCommand).onConflictDoUpdate({
        target: commandsTable.name, set: {...socialCommand,updatedAt:new Date()},
      });
      await tx.update(botSettingsTable).set({seedVersion:2}).where(eq(botSettingsTable.id,"primary"));
    }
  });
}

export async function getCommandCount(): Promise<number> {
  const [result] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(commandsTable)
    .where(and(eq(commandsTable.isActive, true)));
  return result?.count ?? 0;
}
