import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { eq,inArray } from "drizzle-orm";
import { authorizedGroupsTable,botSettingsTable,commandsTable,commandLogsTable,db,pool,processedMessageEventsTable,replyOutboxTable,streamRegistrationsTable } from "@workspace/db";
import { migrateDatabase } from "../lib/migrations.js";
import { defaultPanelConfig } from "../panel/config.js";
import { cancelCommunityConversation,processIncomingCommand,upsertBotSettings } from "../commands/service.js";
after(()=>pool.end());
test("community features persist commands, mention the real sender, respect groups, and preserve manual edits",async()=>{
  await migrateDatabase();await upsertBotSettings();
  const suffix=randomUUID().replaceAll("-","").slice(0,10),group=suffix+"a@g.us",blocked=suffix+"b@g.us",name="Teste"+suffix,base=name.toLowerCase();
  const groups=[group,blocked],a="123456789@s.whatsapp.net",b="987654321@lid";
  const sent:Array<{jid:string;text:string;mentions?:string[]}>=[],createdIds:string[]=[];
  const socket={sendMessage:async(jid:string,content:{text:string;mentions?:string[]})=>{sent.push({jid,...content});return{key:{id:"sent-"+sent.length}}},groupMetadata:async()=>({}),logout:async()=>{},end:()=>{}};
  const [old]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary"));
  await db.update(botSettingsTable).set({panelConfig:defaultPanelConfig}).where(eq(botSettingsTable.id,"primary"));
  await db.insert(authorizedGroupsTable).values([{groupId:group,groupName:"A",isAuthorized:true},{groupId:blocked,groupName:"B",isAuthorized:false}]);
  const [manual]=await db.insert(commandsTable).values({name:base,description:"Manual",responseContent:"NÃO MODIFICAR"}).returning();
  createdIds.push(manual!.id);
  const incoming=(id:string,text:string,senderJid=a,groupId=group,botMentioned=false)=>processIncomingCommand({socket,groupId,messageId:suffix+id,senderName:name,senderJid,text,botMentioned});
  try{
    await incoming("g1","Bom dia!");assert.match(sent.at(-1)?.text??"",/Bom dia/);assert.deepEqual(sent.at(-1)?.mentions,[a]);
    await incoming("g1","Bom dia!");await incoming("g2","Bom dia!");assert.equal(sent.length,1);
    await incoming("g3","Boa tarde!",b);assert.match(sent.at(-1)?.text??"",/Boa tarde/);assert.deepEqual(sent.at(-1)?.mentions,[b]);
    await incoming("g4","Boa noite",b);assert.match(sent.at(-1)?.text??"",/Boa noite/);
    await incoming("unallowed","https://twitch.tv/teste",b,blocked);assert.equal(sent.length,3);
    await incoming("first","https://twitch.tv/teste");assert.match(sent.at(-1)?.text??"",new RegExp("!"+base+"2"));assert.deepEqual(sent.at(-1)?.mentions,[a]);
    const [reg]=await db.select().from(streamRegistrationsTable).where(eq(streamRegistrationsTable.groupId,group));assert.ok(reg);createdIds.push(reg!.commandId);
    const [created]=await db.select().from(commandsTable).where(eq(commandsTable.id,reg!.commandId));assert.equal(created?.name,base+"2");assert.match(created?.responseContent??"",/https:\/\/twitch.tv\/teste/);
    await incoming("first","https://twitch.tv/teste");await incoming("duplicate","https://twitch.tv/teste");assert.equal(sent.length,4);
    await incoming("new","https://kick.com/teste");assert.equal(sent.length,5);assert.match(sent.at(-1)?.text??"",/atualizados/);
    await incoming("use","!"+base+"2",b);assert.match(sent.at(-1)?.text??"",/https:\/\/twitch.tv\/teste/);assert.match(sent.at(-1)?.text??"",/https:\/\/kick.com\/teste/);
    await incoming("other","https://twitch.tv/outra",b);const regs=await db.select().from(streamRegistrationsTable).where(eq(streamRegistrationsTable.groupId,group));assert.equal(regs.length,2);createdIds.push(...regs.map(r=>r.commandId));assert.match(sent.at(-1)?.text??"",new RegExp("!"+base+"3"));assert.deepEqual(sent.at(-1)?.mentions,[b]);
    await db.update(commandsTable).set({responseContent:"Editado pelo dono"}).where(eq(commandsTable.id,reg!.commandId));await incoming("updated","https://twitch.tv/changed");assert.equal(sent.length,7);
    const [ownerEdit]=await db.select().from(commandsTable).where(eq(commandsTable.id,reg!.commandId));assert.equal(ownerEdit?.responseContent,"Editado pelo dono");const [untouched]=await db.select().from(commandsTable).where(eq(commandsTable.id,manual!.id));assert.equal(untouched?.responseContent,"NÃO MODIFICAR");
    await incoming("bot","Bot, tudo bem?",a);assert.equal(sent.length,8);assert.deepEqual(sent.at(-1)?.mentions,[a]);
    await incoming("conv","Alguém quer jogar?",a);assert.equal(sent.length,8);
    await incoming("quiet-end","Vamos conversar mais um pouco",b);cancelCommunityConversation(group);
    await db.update(botSettingsTable).set({panelConfig:{...defaultPanelConfig,autoReply:false}}).where(eq(botSettingsTable.id,"primary"));
    await incoming("disabled","Boa noite",a);await incoming("disabled-link","https://twitch.tv/blocked",a);assert.equal(sent.length,8);
    assert.ok(sent.every(s=>s.jid===group));
  }finally{
    cancelCommunityConversation(group);cancelCommunityConversation(blocked);
    await db.update(botSettingsTable).set({panelConfig:old?.config??null}).where(eq(botSettingsTable.id,"primary"));
    await db.delete(replyOutboxTable).where(inArray(replyOutboxTable.groupId,groups));await db.delete(commandLogsTable).where(inArray(commandLogsTable.groupId,groups));await db.delete(processedMessageEventsTable).where(inArray(processedMessageEventsTable.groupId,groups));await db.delete(authorizedGroupsTable).where(inArray(authorizedGroupsTable.groupId,groups));
    if(createdIds.length)await db.delete(commandsTable).where(inArray(commandsTable.id,[...new Set(createdIds)]));
  }
});
