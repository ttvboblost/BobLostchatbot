import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPingResponse,measureWhatsAppPing,WHATSAPP_PING_TIMEOUT_MS } from "./ping.js";
import type { ActiveSocket } from "./state.js";

const socket:ActiveSocket={sendMessage:async()=>({key:{id:"test"}}),groupMetadata:async()=>({}),logout:async()=>{},end:()=>{}};

test("measures actual elapsed protocol RTT and requires a successful IQ result",async()=>{
  const latency=await measureWhatsAppPing(async timeout=>{
    assert.equal(timeout,WHATSAPP_PING_TIMEOUT_MS);
    await new Promise(resolve=>setTimeout(resolve,15));
    return {tag:"iq",attrs:{type:"result"}};
  });
  assert.ok(latency>=10);
  await assert.rejects(()=>measureWhatsAppPing(async()=>({tag:"iq",attrs:{type:"error"}})));
});
test("ping response reports real preparation duration, healthy, slow and unavailable probes",async()=>{
  let result=await buildPingResponse({...socket,pingConnection:async()=>124},Date.now()-40);
  assert.match(result,/Tempo de preparo da resposta:\* \d+ ms/);
  assert.match(result,/124 ms/);assert.match(result,/Saudável/);
  result=await buildPingResponse({...socket,pingConnection:async()=>701},Date.now());
  assert.match(result,/701 ms/);assert.match(result,/Latência elevada/);
  result=await buildPingResponse({...socket,pingConnection:async()=>{throw Error("timeout");}},Date.now());
  assert.match(result,/Indisponível/);assert.match(result,/Teste sem retorno/);
});
