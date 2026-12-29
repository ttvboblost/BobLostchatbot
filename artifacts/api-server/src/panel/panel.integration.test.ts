import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test,after } from "node:test";
import { eq,inArray } from "drizzle-orm";
import { authorizedGroupsTable,botSettingsTable,commandLogsTable,db,groupAutomationsTable,pool,processedMessageEventsTable,replyOutboxTable } from "@workspace/db";
import { migrateDatabase } from "../lib/migrations.js";
import { processIncomingCommand,processParticipantAutomation,upsertBotSettings } from "../commands/service.js";
import { defaultAutomations } from "../automations/config.js";
import { defaultPanelConfig,containsInviteLink } from "./config.js";
import { moderateInvite,shouldRemoveInvite } from "./moderation.js";
import app from "../app.js";

after(()=>pool.end());
test("anti-link recognizes only invite URLs and verifies administrator privileges",()=>{
  assert.equal(containsInviteLink("https://chat.whatsapp.com/abcdEFgh123456"),true);
  assert.equal(containsInviteLink("https://example.com/chat.whatsapp.com/abcdEFgh123456"),false);
  assert.equal(containsInviteLink("https://twitch.tv/ttv_boblost_"),false);
  const own="123456789@s.whatsapp.net",sender="987654321@s.whatsapp.net";
  assert.equal(shouldRemoveInvite([{id:own,admin:"admin"},{id:sender}],[own],[sender]),true);
  assert.equal(shouldRemoveInvite([{id:own},{id:sender}],[own],[sender]),false);
  assert.equal(shouldRemoveInvite([{id:own,admin:"admin"},{id:sender,admin:"admin"}],[own],[sender]),false);
});
test("real API persists controls; prefix, maintenance, welcome, moderation and preview obey authorization",async()=>{
  await migrateDatabase();await upsertBotSettings();
  const suffix=randomUUID().replaceAll("-","").slice(0,15),a=suffix+"a@g.us",b=suffix+"b@g.us";
  const owner="5511999999999@s.whatsapp.net",member="5511888888888@s.whatsapp.net";
  const sent:string[]=[];const socket={sendMessage:async(_jid:string,content:{text:string})=>{sent.push(content.text);return{key:{id:"sent"}}},groupMetadata:async()=>({subject:"Test"}),logout:async()=>{},end:()=>{}};
  const groups=[a,b];const old=(await db.select().from(botSettingsTable).where(eq(botSettingsTable.id,"primary")))[0]?.panelConfig;
  await db.insert(authorizedGroupsTable).values([{groupId:a,isAuthorized:true,groupName:"A"},{groupId:b,isAuthorized:false,groupName:"B"}]);
  const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/admin";
  const request=(path:string,method="GET",body?:unknown,auth=true)=>fetch(base+path,{method,headers:{...(auth?{authorization:"Bearer "+process.env.ADMIN_TOKEN}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const update=async(config:typeof defaultPanelConfig)=>{const r=await request("/panel","PUT",config);assert.equal(r.status,200);};
  const incoming=(id:string,text:string,senderJid=member,groupId=a)=>processIncomingCommand({socket,groupId,messageId:suffix+id,senderJid,senderName:"Test",text});
  try{
    assert.equal((await request("/panel","GET",undefined,false)).status,401);
    assert.equal((await request("/panel","PUT",{...defaultPanelConfig,maintenance:true})).status,400);
    await update({...defaultPanelConfig,prefix:"/"});
    await incoming("one","!sociais");assert.equal(sent.length,0);
    await incoming("two","/sociais");assert.equal(sent.length,1);
    await incoming("three","/menu");assert.match(sent.at(-1)??"",/\/comandos/);
    await incoming("blocked","/status",member,b);assert.equal(sent.length,2);
    await update({...defaultPanelConfig,prefix:"/",maintenance:true,adminPhone:owner.split("@")[0]!});
    await incoming("four","/status");assert.equal(sent.length,2);
    await incoming("five","/status",owner);assert.equal(sent.length,3);
    await update({...defaultPanelConfig,autoReply:false});await incoming("six","!status",owner);assert.equal(sent.length,3);
    const cfg=defaultAutomations();cfg.enabled=true;cfg.welcome.enabled=true;
    await db.insert(groupAutomationsTable).values({groupId:a,config:cfg});
    await update({...defaultPanelConfig,welcome:false});await processParticipantAutomation(socket,a,"add",[member]);assert.equal(sent.length,3);
    await update({...defaultPanelConfig,welcome:true,antiLink:true});await processParticipantAutomation(socket,a,"add",[member]);assert.equal(sent.length,4);
    let deleted=0;
    const moderation={groupId:a,messageId:suffix+"invite",text:"https://chat.whatsapp.com/abcdefghijk123456",senderJids:[member],ownJids:[owner],loadMembers:async()=>[{id:owner,admin:"admin"},{id:member}],remove:async()=>{deleted++;return {key:{id:"deleted"}}}};
    assert.equal(await moderateInvite({...moderation,groupId:b}),false);assert.equal(deleted,0);
    assert.equal(await moderateInvite(moderation),true);assert.equal(deleted,1);
    assert.equal(await moderateInvite(moderation),true);assert.equal(deleted,1);
    const preview=await request("/panel/simulate","POST",{text:"!sociais",groupId:a});assert.equal(preview.status,200);assert.match((await preview.json() as any).data.result,/Twitch/);assert.equal(sent.length,4);
    assert.equal((await request("/panel/simulate","POST",{text:"!sociais",groupId:b})).status,403);
    assert.equal((await request("/whatsapp/pair-code","POST",{phone:"abc"})).status,400);
    const overview=await request("/overview");assert.equal(overview.status,200);assert.equal(typeof (await overview.json() as any).data.desiredConnection,"boolean");
  }finally{
    await db.update(botSettingsTable).set({panelConfig:old??null}).where(eq(botSettingsTable.id,"primary"));
    await db.delete(replyOutboxTable).where(inArray(replyOutboxTable.groupId,groups));await db.delete(commandLogsTable).where(inArray(commandLogsTable.groupId,groups));await db.delete(processedMessageEventsTable).where(inArray(processedMessageEventsTable.groupId,groups));await db.delete(authorizedGroupsTable).where(inArray(authorizedGroupsTable.groupId,groups));await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
