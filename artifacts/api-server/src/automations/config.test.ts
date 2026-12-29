import assert from "node:assert/strict";
import { test } from "node:test";
import { applicableAutomation, automationConfigSchema, dailyDue, defaultAutomations, matchAutoReply, renderAutomation } from "./config.js";

test("default configuration sends nothing; invalid settings are rejected", () => {
  const c=defaultAutomations();
  assert.equal(matchAutoReply(c,"regras"),null);
  assert.equal(automationConfigSchema.safeParse({...c,cooldownSeconds:0}).success,false);
  assert.equal(automationConfigSchema.safeParse({...c,daily:[{id:"bad",enabled:true,time:"25:00",text:"x"}]}).success,false);
});
test("FAQ matches accent and case insensitive word phrases; one reply; commands ignored", () => {
  const c=defaultAutomations(); c.enabled=true; c.rules.enabled=true;
  c.faq=[{id:"channel",enabled:true,keywords:["qual o canal","dúvida"],text:"Veja !sociais"},{id:"other",enabled:true,keywords:["dúvida"],text:"Other"}];
  assert.equal(matchAutoReply(c,"QUAL O CANAL?")?.id,"faq_channel");
  assert.equal(matchAutoReply(c,"Tenho uma DUVIDA!")?.id,"faq_channel");
  assert.equal(matchAutoReply(c,"duvidando"),null);
  assert.equal(matchAutoReply(c,"!liveon dúvida"),null);
  assert.equal(matchAutoReply(c,"Quais as regras?")?.id,"rules");
  assert.equal(applicableAutomation(c,"automation_faq_channel"),true);
  c.enabled=false;
  assert.equal(applicableAutomation(c,"automation_faq_channel"),false);
});
test("schedules use chosen timezone and skip missed notices", () => {
  const c=defaultAutomations();c.enabled=true;c.daily=[{id:"daily",enabled:true,time:"15:00",text:"Olá"}];
  const due=dailyDue(c,new Date("2026-12-29T18:00:10Z"));
  assert.equal(due.date,"2026-12-29");assert.equal(due.rules.length,1);
  assert.equal(dailyDue(c,new Date("2026-12-29T18:02:01Z")).rules.length,0);
  assert.equal(renderAutomation("Oi {membro}, grupo {grupo}",{member:"@123",group:"Teste"}),"Oi @123, grupo Teste");
});
