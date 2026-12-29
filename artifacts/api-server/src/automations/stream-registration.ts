import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { commandsTable, db, streamRegistrationsTable } from "@workspace/db";
import { commandBase, mergeStreamLinks, safeDisplayName, streamResponse, type StreamLink } from "./community.js";
type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
const hash=(jid:string)=>createHash("sha256").update(jid).digest("hex");
export async function registerStreams(tx:Transaction,input:{groupId:string;senderJid:string;aliases:string[];name:string|null;links:StreamLink[]}):Promise<{name:string;created:boolean}|null>{
  const {groupId,senderJid,links}=input;
  if(!links.length||!/^\d+@(?:s\.whatsapp\.net|lid)$/.test(senderJid))return null;
  // The group transaction already holds an advisory lock. Use verified JIDs, never the display name as ownership.
  const aliases=[...new Set([senderJid,...input.aliases].filter(jid=>/^\d+@(?:s\.whatsapp\.net|lid)$/.test(jid)).map(hash))];
  const [registered]=await tx.select().from(streamRegistrationsTable).where(and(eq(streamRegistrationsTable.groupId,groupId),sql`${streamRegistrationsTable.aliases} && ARRAY[${sql.join(aliases.map(a=>sql`${a}`),sql`, `)}]::text[]`)).limit(1);
  const name=safeDisplayName(input.name,links[0]!.handle);
  if(registered){
    const [command]=await tx.select().from(commandsTable).where(eq(commandsTable.id,registered.commandId)).for("update").limit(1);
    // An explicit admin edit or deactivation takes precedence over the automation.
    if(!command?.isActive||command.responseContent!==registered.generatedText)return null;
    const merged=mergeStreamLinks(registered.links,links);
    if(merged.length===registered.links.length&&merged.every((link,i)=>link.url===registered.links[i]?.url))return null;
    const generated=streamResponse(name,merged);
    await tx.update(commandsTable).set({responseContent:generated,updatedAt:new Date()}).where(eq(commandsTable.id,command.id));
    await tx.update(streamRegistrationsTable).set({links:merged,generatedText:generated,aliases:[...new Set([...registered.aliases,...aliases])],updatedAt:new Date()}).where(eq(streamRegistrationsTable.id,registered.id));
    return {name:command.name,created:false};
  }
  const [count]=await tx.select({total:sql<number>`count(*)::int`}).from(streamRegistrationsTable).where(eq(streamRegistrationsTable.groupId,groupId));
  if((count?.total??0)>=250)return null;
  const base=commandBase(input.name,links[0]!.handle);
  const responseContent=streamResponse(name,links);
  for(let i=1;i<=1000;i++){
    const commandName=i===1?base:base+i;
    const [command]=await tx.insert(commandsTable).values({name:commandName,description:"Link de stream cadastrado automaticamente: "+name,responseContent,isActive:true}).onConflictDoNothing().returning({id:commandsTable.id,name:commandsTable.name});
    if(!command)continue;
    await tx.insert(streamRegistrationsTable).values({groupId,commandId:command.id,senderKey:hash(senderJid),aliases,links,generatedText:responseContent});
    return {name:command.name,created:true};
  }
  return null;
}
