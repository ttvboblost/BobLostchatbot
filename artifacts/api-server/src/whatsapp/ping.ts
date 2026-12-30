import { performance } from "node:perf_hooks";
import type { ActiveSocket } from "./state.js";

export const WHATSAPP_PING_TIMEOUT_MS=2500;
export const HEALTHY_PING_MS=500;
export type PingProbe=(timeoutMs:number)=>Promise<unknown>;

/** Round-trip time of a real WhatsApp protocol query, rather than an estimate. */
export async function measureWhatsAppPing(probe:PingProbe):Promise<number> {
  const start=performance.now();
  const result=await probe(WHATSAPP_PING_TIMEOUT_MS);
  if (!result || typeof result!=="object" || !("tag" in result) || result.tag!=="iq" ||
      !("attrs" in result) || typeof result.attrs!=="object" || result.attrs===null ||
      !("type" in result.attrs) || result.attrs.type!=="result") throw new Error("WhatsApp did not return a successful ping.");
  return Math.max(0,Math.round(performance.now()-start));
}

/** The final message is assembled immediately before sending, so preparation time
 * includes the actual queue, DB processing and ping, but never claims to measure delivery. */
export async function buildPingResponse(socket:ActiveSocket,receivedAt:number):Promise<string> {
  let latency:number|null=null;
  try {
    const value=await socket.pingConnection?.();
    if(typeof value==="number"&&Number.isFinite(value)&&value>=0)latency=Math.round(value);
  }catch{ /* A timeout is a diagnostic result, not a fake latency. */ }
  const elapsed=Math.max(0,Date.now()-receivedAt);
  const health=latency===null?"⚠️ Teste sem retorno":latency<=HEALTHY_PING_MS?"✅ Saudável":"⚠️ Latência elevada";
  return "🏓 *PONG!*\n\n⚡ *Tempo de preparo da resposta:* "+elapsed+" ms\n📡 *Latência WhatsApp:* "+(latency===null?"Indisponível":latency+" ms")+"\n🔌 *Conexão:* "+health+"\n\n━━━━━━━━━━━━━━━━━━━━━━\n🤖 *BOB LOST CHATBOT*";
}
