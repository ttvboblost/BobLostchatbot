import { Router, type IRouter } from "express";
import { eq, sql } from "drizzle-orm";
import { authorizedGroupsTable, groupAutomationsTable, db } from "@workspace/db";
import { automationConfigSchema, defaultAutomations, readAutomationConfig } from "../automations/config.js";
import { recordAdminAudit } from "../lib/admin-audit.js";

const router: IRouter = Router();
const validGroup = (value: unknown): value is string => typeof value === "string" && /^[0-9a-zA-Z:_-]{6,128}@g\.us$/.test(value);
router.get("/automations/:groupId", async (req,res) => {
  const groupId = req.params.groupId;
  if (!validGroup(groupId)) { res.status(400).json({success:false,error:{message:"Grupo inválido."}}); return; }
  const [group] = await db.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,groupId)).limit(1);
  if (!group) { res.status(404).json({success:false,error:{message:"Grupo não encontrado."}}); return; }
  const [row] = await db.select().from(groupAutomationsTable).where(eq(groupAutomationsTable.groupId,groupId)).limit(1);
  res.json({success:true,data:readAutomationConfig(row?.config) ?? defaultAutomations()});
});
router.put("/automations/:groupId", async (req,res) => {
  const groupId = req.params.groupId;
  const config = automationConfigSchema.safeParse(req.body);
  if (!validGroup(groupId) || !config.success) { res.status(400).json({success:false,error:{message:"Confira os campos, mensagens, palavras-chave e horários."}}); return; }
  const result = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${groupId},0))`);
    const [group] = await tx.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,groupId)).limit(1);
    if (!group || (config.data.enabled && !group.isAuthorized)) return false;
    await tx.insert(groupAutomationsTable).values({groupId,config:config.data}).onConflictDoUpdate({
      target:groupAutomationsTable.groupId,set:{config:config.data,updatedAt:new Date()},
    });
    return true;
  });
  if (!result) { res.status(409).json({success:false,error:{message:"Autorize o grupo antes de ativar automações."}}); return; }
  await recordAdminAudit({action:"automations.update",resourceType:"group",resourceId:groupId,metadata:{enabled:config.data.enabled,faqCount:config.data.faq.length,dailyCount:config.data.daily.length}});
  res.json({success:true,data:config.data});
});
export default router;
