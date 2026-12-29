import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import { botSettingsTable, commandsTable, db, authorizedGroupsTable } from "@workspace/db";
import { readPanelConfig,panelConfigSchema } from "../panel/config.js";
import { parseCommand } from "../commands/processor.js";
import { recordAdminAudit } from "../lib/admin-audit.js";
const router:IRouter=Router();
router.get("/panel",async (_req,res)=>{
  const [row]=await db.select().from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
  res.json({success:true,data:readPanelConfig(row?.panelConfig)});
});
router.put("/panel",async (req,res)=>{
  const parsed=panelConfigSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({success:false,error:{message:"Configuração inválida. Informe o número com DDI para manutenção."}});return;}
  await db.insert(botSettingsTable).values({id:"primary",panelConfig:parsed.data}).onConflictDoUpdate({target:botSettingsTable.id,set:{panelConfig:parsed.data,updatedAt:new Date()}});
  await recordAdminAudit({action:"panel.update",resourceType:"bot_settings",metadata:{prefix:parsed.data.prefix,autoReply:parsed.data.autoReply,antiLink:parsed.data.antiLink,welcome:parsed.data.welcome,maintenance:parsed.data.maintenance}});
  res.json({success:true,data:parsed.data});
});
router.post("/panel/simulate",async(req,res)=>{
  const parsed=z.object({text:z.string().trim().min(1).max(4000),groupId:z.string().regex(/^[0-9a-zA-Z:_-]{6,128}@g\.us$/)}).strict().safeParse(req.body);
  if(!parsed.success){res.status(400).json({success:false,error:{message:"Informe texto e grupo autorizado."}});return;}
  const [group]=await db.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,parsed.data.groupId)).limit(1);
  if(!group?.isAuthorized){res.status(403).json({success:false,error:{message:"Grupo não autorizado."}});return;}
  const [row]=await db.select().from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
  const config=readPanelConfig(row?.panelConfig), command=parseCommand(parsed.data.text,config.prefix);
  let result="Nenhum comando reconhecido.";
  if(!config.autoReply) result="Respostas desativadas.";
  else if(config.maintenance) result="Modo manutenção: apenas o administrador configurado.";
  else if(command?.name==="afk"||command?.name==="status"||command?.name==="ping") result="Comando nativo reconhecido (sem alterar AFK ou enviar mensagens).";
  else if(command){const [saved]=await db.select().from(commandsTable).where(eq(commandsTable.name,command.name)).limit(1);result=saved?.isActive&&saved.responseContent?"Comando ativo: "+saved.responseContent:"Comando ausente ou desativado.";}
  res.json({success:true,data:{simulation:true,result}});
});
export default router;
