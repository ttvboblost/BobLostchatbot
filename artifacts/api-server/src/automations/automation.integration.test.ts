import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { and,eq,inArray } from "drizzle-orm";
import { authorizedGroupsTable,commandLogsTable,commandsTable,db,groupAutomationsTable,pool,processedMessageEventsTable,replyOutboxTable } from "@workspace/db";
import { migrateDatabase } from "../lib/migrations.js";
import { processIncomingCommand,processParticipantAutomation,runScheduledAutomations,upsertBotSettings } from "../commands/service.js";
import { defaultAutomations } from "./config.js";

after(()=>pool.end());
test("automations persist, stay in authorized group, respect cooldown, deduplicate, and seed socials",async()=>{
  await migrateDatabase();await upsertBotSettings();
  const suffix=randomUUID().replaceAll("-","").slice(0,15);
  const a=suffix+"a@g.us",b=suffix+"b@g.us",user="123456789@s.whatsapp.net";
  const groups=[a,b];const sent:Array<{jid:string;text:string;mentions?:string[]}>=[];
  const socket={sendMessage:async(jid:string,content:{text:string;mentions?:string[]})=>{sent.push({jid,...content});return{key:{id:"sent-"+sent.length}}},groupMetadata:async()=>({subject:"Test"}),logout:async()=>{},end:()=>{}};
  await db.insert(authorizedGroupsTable).values([{groupId:a,groupName:"A",isAuthorized:true},{groupId:b,groupName:"B",isAuthorized:false}]);
  const cfg=defaultAutomations(); cfg.enabled=true;cfg.welcome.enabled=true;cfg.farewell.enabled=true;cfg.rules.enabled=true;cfg.sendRulesOnWelcome=true;
  cfg.faq=[{id:"canal",enabled:true,keywords:["canal"],text:"Veja !sociais"}];
  cfg.daily=[{id:"daily",enabled:true,time:"15:00",text:"Aviso diário"}];
  try{
    await db.insert(groupAutomationsTable).values([{groupId:a,config:cfg},{groupId:b,config:cfg}]);
    await processParticipantAutomation(socket,a,"add",[user,user]);
    assert.equal(sent.length,1);assert.equal(sent[0]?.jid,a);assert.deepEqual(sent[0]?.mentions,[user]);assert.match(sent[0]?.text??"",/Respeite/);
    await processParticipantAutomation(socket,a,"add",[user]);assert.equal(sent.length,1);
    await processParticipantAutomation(socket,b,"add",[user]);assert.equal(sent.length,1);
    await processParticipantAutomation(socket,a,"remove",[user]);assert.equal(sent.length,2);
    const incoming=(groupId:string,messageId:string,text:string)=>processIncomingCommand({socket,groupId,messageId,senderJid:user,senderName:"Teste",text});
    await incoming(a,"one-"+suffix,"Qual é o canal?");assert.equal(sent.length,3);assert.equal(sent.at(-1)?.text,"Veja !sociais");
    await incoming(a,"one-"+suffix,"Qual é o canal?");await incoming(a,"two-"+suffix,"canal");await incoming(b,"three-"+suffix,"canal");assert.equal(sent.length,3);
    await runScheduledAutomations(socket,new Date("2026-12-29T18:00:30Z"));
    assert.equal(sent.length,4);assert.equal(sent.at(-1)?.text,"Aviso diário");
    await runScheduledAutomations(socket,new Date("2026-12-29T18:01:10Z"));assert.equal(sent.length,4);
    await incoming(a,"social-"+suffix,"!sociais");assert.equal(sent.length,5);
    assert.match(sent.at(-1)?.text??"",/Twitch:\nhttps:\/\/twitch.tv\/ttv_boblost_\n\nYouTube:/);
    assert.ok(sent.at(-1)?.text.includes("https://x.com/ttv_boblost"));
    assert.ok(sent.every(item=>item.jid===a));
    const [social]=await db.select().from(commandsTable).where(eq(commandsTable.name,"sociais"));
    assert.equal(social?.isActive,true);
    // Disabled config prevents all automatic sends, including participant notifications.
    await db.update(groupAutomationsTable).set({config:{...cfg,enabled:false}}).where(eq(groupAutomationsTable.groupId,a));
    await processParticipantAutomation(socket,a,"add",["111222333@s.whatsapp.net"]);assert.equal(sent.length,5);
  }finally{
    await db.delete(replyOutboxTable).where(inArray(replyOutboxTable.groupId,groups));
    await db.delete(commandLogsTable).where(inArray(commandLogsTable.groupId,groups));
    await db.delete(processedMessageEventsTable).where(inArray(processedMessageEventsTable.groupId,groups));
    await db.delete(authorizedGroupsTable).where(inArray(authorizedGroupsTable.groupId,groups));
  }
});
