import { eq } from "drizzle-orm";
import { authorizedGroupsTable,botSettingsTable,commandLogsTable,processedMessageEventsTable,db } from "@workspace/db";
import { containsInviteLink,isConfiguredAdmin,readPanelConfig } from "./config.js";
import { logger } from "../lib/logger.js";
type Member={id:string;lid?:string;jid?:string;phoneNumber?:string;admin?:string|null};
const normalize=(jid:string|undefined|null)=>jid?.replace(/:\d+(?=@)/,"")??"";
const aliases=(member:Member)=>[member.id,member.lid,member.jid,member.phoneNumber].map(normalize).filter(Boolean);
export function shouldRemoveInvite(members:Member[],ownJids:string[],senderJids:string[]):boolean {
  const me=members.find(m=>aliases(m).some(jid=>ownJids.map(normalize).includes(jid)));
  const sender=members.find(m=>aliases(m).some(jid=>senderJids.map(normalize).includes(jid)));
  return Boolean(me?.admin && sender && !sender.admin && sender!==me);
}
export async function moderateInvite(input:{
  groupId:string;messageId:string;text:string|null;senderJids:string[];ownJids:string[];
  loadMembers:()=>Promise<Member[]>;remove:()=>Promise<unknown>;fromMe?:boolean|null;
}):Promise<boolean> {
  if(input.fromMe||!input.groupId.endsWith("@g.us")||!input.text||!containsInviteLink(input.text))return false;
  const [settings]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary")).limit(1);
  const config=readPanelConfig(settings?.config);
  if(!config.antiLink||config.maintenance||isConfiguredAdmin(config,input.senderJids))return false;
  const [group]=await db.select().from(authorizedGroupsTable).where(eq(authorizedGroupsTable.groupId,input.groupId)).limit(1);
  if(!group?.isAuthorized)return false;
  const members=await input.loadMembers().catch(()=>[]);
  if(!shouldRemoveInvite(members,input.ownJids,input.senderJids))return false;
  const [claim]=await db.insert(processedMessageEventsTable).values({groupId:input.groupId,messageId:"anti-link:"+input.messageId}).onConflictDoNothing().returning();
  if(!claim)return true;
  let removed=false;
  try{const result=await input.remove();removed=Boolean(result&&typeof result==="object"&&"key" in result);}catch{logger.warn("Anti-link: não foi possível excluir o convite.");}
  await db.insert(commandLogsTable).values({groupId:input.groupId,senderJid:input.senderJids[0]??null,commandName:"anti_link",status:removed?"moderation_deleted":"moderation_failed"});
  return removed;
}
