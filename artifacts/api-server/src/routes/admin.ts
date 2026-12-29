import { Router, type IRouter, type Response } from "express";
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod/v4";
import {
  disconnectWhatsApp,
  generatePhonePairingCode,
  ownsWhatsAppSessionProcess,
  restartWhatsApp,
  startWhatsAppBot,
  unlinkWhatsApp,
} from "../whatsapp/bot.js";
import { whatsappState } from "../whatsapp/state.js";
import {
  authorizedGroupsTable,
  botSettingsTable,
  commandLogsTable,
  commandsTable,
  replyOutboxTable,
  db,
} from "@workspace/db";
import { recordAdminAudit } from "../lib/admin-audit.js";

const router: IRouter = Router();
let connectionAction = Promise.resolve();
function serializeConnectionAction(action: () => Promise<void>): Promise<void> {
  const result = connectionAction.then(action);
  connectionAction = result.catch(() => {});
  return result;
}

function requireWhatsAppOwner(
  res: Response,
): boolean {
  if (ownsWhatsAppSessionProcess()) return true;
  res.status(409).json({
    success: false,
    error: {
      code: "WHATSAPP_INSTANCE_NOT_OWNER",
      message:
        "Esta instância não controla a sessão WhatsApp. Aguarde o processo ativo ou tente novamente.",
    },
  });
  return false;
}

router.get("/overview", async (_req, res): Promise<void> => {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [commands, activeCommands, groups, recentCommands, settings] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(commandsTable).where(notInArray(commandsTable.name, ["afk", "status", "ping"])),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(commandsTable)
      .where(and(eq(commandsTable.isActive, true), notInArray(commandsTable.name, ["afk", "status", "ping"]))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(authorizedGroupsTable)
      .where(eq(authorizedGroupsTable.isAuthorized, true)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(commandLogsTable)
      .where(and(gte(commandLogsTable.createdAt, since), inArray(commandLogsTable.status, ["executed", "afk_activated", "afk_returned", "afk_mention_notified", "automation_sent"]))),
    db.select({desiredConnection:botSettingsTable.desiredConnection}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1),
  ]);

  res.json({
    success: true,
    data: {
      status: whatsappState.status,
      connected: whatsappState.status === "connected",
      connectedAt: whatsappState.connectedAt,
      desiredConnection: settings[0]?.desiredConnection ?? true,
      phone: whatsappState.status === "connected" ? (whatsappState.sock?.user?.id?.match(/^([0-9]+)(?::[0-9]+)?@s\.whatsapp\.net$/)?.[1] ?? null) : null,
      qrAvailable:
        whatsappState.status === "waiting_qr" &&
        Boolean(whatsappState.qr) &&
        !whatsappState.qrExpired,
      qrUpdatedAt: whatsappState.qrTimestamp
        ? new Date(whatsappState.qrTimestamp).toISOString()
        : null,
      qrExpiresAt: whatsappState.qrExpiresAt
        ? new Date(whatsappState.qrExpiresAt).toISOString()
        : null,
      lastError: whatsappState.lastError,
      commandCount: (commands[0]?.count ?? 0) + 3,
      activeCommandCount: (activeCommands[0]?.count ?? 0) + 3,
      authorizedGroupCount: groups[0]?.count ?? 0,
      recentCommandCount: recentCommands[0]?.count ?? 0,
    },
  });
});

router.get("/whatsapp/queue", async (_req, res) => {
  const rows = await db.select({ status: replyOutboxTable.status, count: sql<number>`count(*)::int` })
    .from(replyOutboxTable).where(gte(replyOutboxTable.createdAt, new Date(Date.now() - 86_400_000)))
    .groupBy(replyOutboxTable.status);
  const counts = Object.fromEntries(rows.map(row => [row.status, row.count]));
  res.json({ success: true, data: {
    pending: counts.pending ?? 0, accepted: counts.accepted ?? 0,
    delivered: counts.delivered ?? 0, failed: (counts.failed ?? 0) + (counts.blocked ?? 0),
  } });
});

router.get("/whatsapp", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    success: true,
    data: {
      status: whatsappState.status,
      connected: whatsappState.status === "connected",
      qrAvailable:
        whatsappState.status === "waiting_qr" && Boolean(whatsappState.qr),
      qrUpdatedAt: whatsappState.qrTimestamp
        ? new Date(whatsappState.qrTimestamp).toISOString()
        : null,
      qrExpiresAt: whatsappState.qrExpiresAt
        ? new Date(whatsappState.qrExpiresAt).toISOString()
        : null,
      lastError: whatsappState.lastError,
    },
  });
});

router.get("/whatsapp/qr", async (_req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  if (whatsappState.status === "connected") {
    res.json({
      success: true,
      data: {
        status: "connected",
        qr: null,
        qrSvg: null,
        timestamp: null,
        expiresAt: null,
        expired: false,
      },
    });
    return;
  }

  const qr = whatsappState.qrExpiresAt && whatsappState.qrExpiresAt > Date.now() ? whatsappState.qr : null;
  const qrSvg = qr
    ? await QRCode.toString(qr, { type: "svg", margin: 1, errorCorrectionLevel: "M" })
    : null;
  res.json({
    success: true,
    data: {
      status: whatsappState.status,
      qr,
      qrSvg,
      timestamp: whatsappState.qrTimestamp
        ? new Date(whatsappState.qrTimestamp).toISOString()
        : null,
      expiresAt: whatsappState.qrExpiresAt
        ? new Date(whatsappState.qrExpiresAt).toISOString()
        : null,
      expired: whatsappState.qrExpired,
    },
  });
});

router.post("/whatsapp/pair-code",async(req,res)=>{
  const parsed=z.object({phone:z.string().regex(/^[1-9]\d{7,14}$/)}).strict().safeParse(req.body);
  if(!parsed.success){res.status(400).json({success:false,error:{message:"Informe o telefone com DDI e DDD."}});return;}
  if(!requireWhatsAppOwner(res))return;
  if(whatsappState.status!=="waiting_qr"){res.status(409).json({success:false,error:{message:"O código só pode ser solicitado quando a sessão aguarda pareamento."}});return;}
  try{
    let code="";
    await serializeConnectionAction(async()=>{code=await generatePhonePairingCode(parsed.data.phone);});
    res.json({success:true,data:{code}});
  }catch{
    res.status(409).json({success:false,error:{message:"Não foi possível gerar o código. Aguarde 30 segundos, confira o número e tente novamente, ou use o QR."}});
  }
});

router.post("/whatsapp/connect", async (_req, res): Promise<void> => {
  await serializeConnectionAction(startWhatsAppBot);
  await recordAdminAudit({
    action: "whatsapp.connect",
    resourceType: "whatsapp_session",
  });
  res.status(202).json({
    success: true,
    data: {
      status: whatsappState.status,
      message:
        whatsappState.lastError ??
        "Conexão com o WhatsApp iniciada ou já em andamento.",
    },
  });
});

router.post("/whatsapp/disconnect", async (_req, res): Promise<void> => {
  if (!requireWhatsAppOwner(res)) return;
  await serializeConnectionAction(disconnectWhatsApp);
  await recordAdminAudit({
    action: "whatsapp.disconnect",
    resourceType: "whatsapp_session",
    metadata: { credentialsPreserved: true },
  });
  res.json({
    success: true,
    data: {
      status: "disconnected",
      message: "WhatsApp desconectado; sessão preservada.",
    },
  });
});

router.post("/whatsapp/restart", async (_req, res): Promise<void> => {
  if (!requireWhatsAppOwner(res)) return;
  await serializeConnectionAction(restartWhatsApp);
  await recordAdminAudit({
    action: "whatsapp.restart",
    resourceType: "whatsapp_session",
    metadata: { credentialsPreserved: true },
  });
  res.status(202).json({
    success: true,
    data: { status: whatsappState.status, message: "Reconexão iniciada." },
  });
});

router.post("/whatsapp/unlink", async (_req, res): Promise<void> => {
  if (!requireWhatsAppOwner(res)) return;
  await serializeConnectionAction(unlinkWhatsApp);
  await recordAdminAudit({
    action: "whatsapp.unlink",
    resourceType: "whatsapp_session",
    metadata: { credentialsDeleted: true },
  });
  res.json({
    success: true,
    data: { status: "disconnected", message: "Sessão removida." },
  });
});

export default router;
