import assert from "node:assert/strict";
import { test } from "node:test";
import { commandBase, conversationReply, extractStreamLinks, greetingFor, mergeStreamLinks } from "./community.js";
import { QuietConversation } from "./quiet-conversation.js";

test("recognizes greeting variations without matching messages about greetings",()=>{
  assert.equal(greetingFor("BOM DIA, galera! ☀️"),"☀️ Bom dia");
  assert.equal(greetingFor("Olá, boa tarde!"),"🌤️ Boa tarde");
  assert.equal(greetingFor("boa noite"),"🌙 Boa noite");
  assert.equal(greetingFor("Ele me deu bom dia"),null);
});
test("captures only recognized stream URL formats, canonicalizes and rejects spoofing",()=>{
  const links=extractStreamLinks("https://www.twitch.tv/Teste?ref=abc e kick.com/Stream_02 https://youtube.com/@teste/live https://www.tiktok.com/@teste/live");
  assert.deepEqual(links.map(l=>l.url),["https://twitch.tv/teste","https://kick.com/stream_02","https://youtube.com/@teste/live","https://www.tiktok.com/@teste/live"]);
  assert.equal(extractStreamLinks("https://twitch.tv.evil.example/teste https://evil.example/twitch.tv/teste https://twitch.tv@evil.example/teste https://twitch.tv/directory https://youtube.com/shorts/abcdefghijkl https://youtube.com/watch?v=abcdefghijk").length,0);
  assert.equal(extractStreamLinks("Live agora: https://youtu.be/abcdefghijk")[0]?.url,"https://youtube.com/watch?v=abcdefghijk");
  assert.equal(extractStreamLinks("https://youtube.com/live/abcdefghijk")[0]?.platform,"YouTube");
  assert.equal(mergeStreamLinks(links,extractStreamLinks("https://twitch.tv/outra")).length,4);
  assert.equal(commandBase("João da Silva","x"),"joaodasilva");
  assert.equal(commandBase("ping","x"),"pinglive");
});
test("conversation only addresses recognized community topics or a direct call",()=>{
  assert.equal(conversationReply("Estou com sono",false,"!"),null);
  assert.match(conversationReply("Alguém quer jogar?",false,"!")??"",/squad/);
  assert.match(conversationReply("Qual o link da live?",false,"#")??"",/#sociais/);
  assert.match(conversationReply("Bot, tudo bem?",true,"!")??"",/Tudo certo/);
  assert.equal(conversationReply("https://example.com",true,"!"),null);
});
test("a newer group message cancels pending spontaneous participation",async()=>{
  const queue=new QuietConversation(12);
  const seen:string[]=[];
  queue.schedule("a",async()=>{seen.push("old")},()=>{});
  queue.cancel("a");
  queue.schedule("b",async()=>{seen.push("other group")},()=>{});
  queue.schedule("a",async()=>{seen.push("new")},()=>{});
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.deepEqual(seen.sort(),["new","other group"]);
});
