import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { eq,inArray } from "drizzle-orm";
import { authorizedGroupsTable,botSettingsTable,commandLogsTable,db,pool,processedMessageEventsTable,replyOutboxTable } from "@workspace/db";
import { migrateDatabase } from "../lib/migrations.js";
import { defaultPanelConfig } from "../panel/config.js";
import { runTestHeartbeat,upsertBotSettings } from "../commands/service.js";
import { TEST_HEARTBEAT_INTERVAL_MS,TEST_HEARTBEAT_TEXT,isTestHeartbeatGroup,testHeartbeatDue } from "./test-heartbeat.js";
after(()=>pool.end());
test("test heartbeat name is exact, and cadence is 30 minutes",()=>{
  assert.ok(isTestHeartbeatGroup(" Teste Chatbot "));
  assert.ok(!isTestHeartbeatGroup("Outro teste chatbot"));
  const now=new Date();
  assert.equal(testHeartbeatDue(now,new Date(now.getTime()+TEST_HEARTBEAT_INTERVAL_MS-1)),false);
  assert.equal(testHeartbeatDue(now,new Date(now.getTime()+TEST_HEARTBEAT_INTERVAL_MS)),true);
});
test("heartbeat sends only to the exact authorized group, persists interval, and rejects ambiguous/renamed targets",async()=>{
  await migrateDatabase();await upsertBotSettings();
  const suffix=randomUUID().replaceAll("-",""),group=suffix+"a@g.us",other=suffix+"b@g.us";
  const ids=[group,other];
  const sent:{jid:string;text:string}[]=[];
  let actualName="Teste Chatbot";
  const socket={sendMessage:async(jid:string,content:{text:string})=>{sent.push({jid,text:content.text});return{key:{id:"sent-"+sent.length}}},groupMetadata:async()=>({subject:actualName}),logout:async()=>{},end:()=>{}};
  const [old]=await db.select({config:botSettingsTable.panelConfig}).from(botSettingsTable).where(eq(botSettingsTable.id,"primary"));
  await db.update(botSettingsTable).set({panelConfig:defaultPanelConfig}).where(eq(botSettingsTable.id,"primary"));
  await db.insert(authorizedGroupsTable).values([{groupId:group,groupName:"Teste Chatbot",isAuthorized:true},{groupId:other,groupName:"Outro grupo",isAuthorized:true}]);
  try{
    const t=Date.now(),tick=(offset:number)=>runTestHeartbeat(socket,new Date(t+offset));
    await tick(0);
    assert.deepEqual(sent,[{jid:group,text:TEST_HEARTBEAT_TEXT}]);
    await tick(0);await tick(TEST_HEARTBEAT_INTERVAL_MS-1);assert.equal(sent.length,1);
    await tick(TEST_HEARTBEAT_INTERVAL_MS);assert.equal(sent.length,2);
    await db.update(authorizedGroupsTable).set({groupName:"teste chatbot"}).where(eq(authorizedGroupsTable.groupId,other));
    await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    await db.update(authorizedGroupsTable).set({groupName:"Outro grupo"}).where(eq(authorizedGroupsTable.groupId,other));
    actualName="Renomeado";await tick(TEST_HEARTBEAT_INTERVAL_MS*2);assert.equal(sent.length,2);
    actualName="Teste Chatbot";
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
