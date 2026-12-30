import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { eq,inArray } from "drizzle-orm";
import { authorizedGroupsTable,botSettingsTable,commandLogsTable,db,pool,processedMessageEventsTable,replyOutboxTable } from "@workspace/db";
import { migrateDatabase } from "../lib/migrations.js";
import { defaultPanelConfig } from "../panel/config.js";
import { runTestHeartbeat,upsertBotSettings } from "../commands/service.js";
import { TEST_HEARTBEAT_INTERVAL_MS,buildHeartbeatDiagnostic,isTestHeartbeatGroup,testHeartbeatDue } from "./test-heartbeat.js";
after(()=>pool.end());
test("test heartbeat name is exact, and cadence is 10 minutes",()=>{
  assert.ok(isTestHeartbeatGroup(" Chatbot para WhatsApp "));
  assert.ok(!isTestHeartbeatGroup("Outro chatbot para whatsapp"));
  assert.equal(TEST_HEARTBEAT_INTERVAL_MS,600_000);
  const now=new Date();
  assert.equal(testHeartbeatDue(now,new Date(now.getTime()+TEST_HEARTBEAT_INTERVAL_MS-1)),false);
  assert.equal(testHeartbeatDue(now,new Date(now.getTime()+TEST_HEARTBEAT_INTERVAL_MS)),true);
});
test("heartbeat sends only to the exact authorized group, persists interval, and rejects ambiguous/renamed targets",async()=>{
  await migrateDatabase();await upsertBotSettings();
  const suffix=randomUUID().replaceAll("-",""),group=suffix+"a@g.us",other=suffix+"b@g.us";
  const ids=[group,other];
  const sent:{jid:string;text:string}[]=[];
  let actualName="Chatbot para WhatsApp";
  const socket={sendMessage:async(jid:string,content:{text:string})=>{sent.push({jid,text:content.text});return{key:{id:"sent-"+sent.length}}},groupMetadata:async()=>({subject:actualName}),pingConnection:async()=>82,getSendDiagnostics:()=>({connected:true,generation:1}),logout:async()=>{},end:()=>{}};
  const [old]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary"));
  await db.update(botSettingsTable).set({panelConfig:defaultPanelConfig}).where(eq(botSettingsTable.id,"primary"));
  await db.insert(authorizedGroupsTable).values([{groupId:group,groupName:"Chatbot para WhatsApp",isAuthorized:true},{groupId:other,groupName:"Outro grupo",isAuthorized:true}]);
  try{
    const t=Date.now(),tick=(offset:number)=>runTestHeartbeat(socket,new Date(t+offset));
    await tick(0);
    assert.equal(sent.length,1);
    assert.equal(sent[0]?.jid,group);
    assert.match(sent[0]!.text,/DIAGNÓSTICO/);
    assert.match(sent[0]!.text,/82 ms/);
    assert.match(sent[0]!.text,/Banco de dados:\* ✅ Operacional/);
    assert.match(sent[0]!.text,/Comandos respondidos: 0/);
    assert.match(sent[0]!.text,/Pendentes agora: 0/);
    assert.match(sent[0]!.text,/AFK ativos agora: 0/);
    assert.match(sent[0]!.text,/10 minutos/);
    await tick(0);await tick(TEST_HEARTBEAT_INTERVAL_MS-1);assert.equal(sent.length,1);
    await tick(TEST_HEARTBEAT_INTERVAL_MS);assert.equal(sent.length,2);
    await db.update(authorizedGroupsTable).set({groupName:"chatbot para whatsapp"}).where(eq(authorizedGroupsTable.groupId,other));
    await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    await db.update(authorizedGroupsTable).set({groupName:"Outro grupo"}).where(eq(authorizedGroupsTable.groupId,other));
    actualName="Renomeado";await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    actualName="Chatbot para WhatsApp";
    await db.update(authorizedGroupsTable).set({isAuthorized:false}).where(eq(authorizedGroupsTable.groupId,group));
    await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    await db.update(authorizedGroupsTable).set({isAuthorized:true}).where(eq(authorizedGroupsTable.groupId,group));
    await db.update(botSettingsTable).set({panelConfig:{...defaultPanelConfig,autoReply:false}}).where(eq(botSettingsTable.id,"primary"));
    await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    await db.update(botSettingsTable).set({panelConfig:defaultPanelConfig}).where(eq(botSettingsTable.id,"primary"));
    await tick(TEST_HEARTBEAT_INTERVAL_MS*20);assert.equal(sent.length,3); // no backlog after downtime
    assert.ok(sent.every(m=>m.jid===group));
  }finally{
    await db.update(botSettingsTable).set({panelConfig:old?.config??null}).where(eq(botSettingsTable.id,"primary"));
    await db.delete(replyOutboxTable).where(inArray(replyOutboxTable.groupId,ids));await db.delete(commandLogsTable).where(inArray(commandLogsTable.groupId,ids));await db.delete(processedMessageEventsTable).where(inArray(processedMessageEventsTable.groupId,ids));await db.delete(authorizedGroupsTable).where(inArray(authorizedGroupsTable.groupId,ids));
  }
});

test("diagnostic labels unavailable probes rather than inventing measurements",async()=>{
  const socket={sendMessage:async()=>{},groupMetadata:async()=>({}),logout:async()=>{},end:()=>{},pingConnection:async()=>{throw new Error("timeout")},getSendDiagnostics:()=>({connected:true,generation:1})};
  const text=await buildHeartbeatDiagnostic(socket,null,async()=>{throw new Error("DB unavailable")});
  assert.match(text,/Latência WhatsApp:\* Indisponível/);
  assert.match(text,/Banco de dados:\* ⚠️ Consulta indisponível/);
  assert.match(text,/Pendentes agora: Indisponível/);
  assert.match(text,/WhatsApp conectado há:\* Indisponível/);
});
