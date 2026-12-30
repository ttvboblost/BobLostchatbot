import { performance } from "node:perf_hooks";
import { HEALTHY_PING_MS } from "../whatsapp/ping.js";
import type { ActiveSocket } from "../whatsapp/state.js";

/** Personalized schedule. No other group can become its destination. */
export const TEST_HEARTBEAT_GROUP = "chatbot para whatsapp";
export const TEST_HEARTBEAT_INTERVAL_MS = 10 * 60_000;
export const TEST_HEARTBEAT_ACTION = "test_heartbeat";
export const TEST_HEARTBEAT_MARKER = "auto-test-heartbeat:last";
// Only the outbox placeholder; actual data is measured immediately before send.
export const TEST_HEARTBEAT_TEXT = "Diagnóstico automático pendente";

export function isTestHeartbeatGroup(name: string | null | undefined): boolean {
  return typeof name === "string" && name.trim().toLowerCase() === TEST_HEARTBEAT_GROUP;
}
export function testHeartbeatDue(last:Date|undefined,now:Date):boolean {
  return !last || now.getTime()-last.getTime() >= TEST_HEARTBEAT_INTERVAL_MS;
}

export interface GroupDiagnostics {
  sent: number;
  delivered: number;
  commands: number;
  pending: number;
  failed: number;
  afk: number;
}

function duration(ms:number|null):string {
  if(ms===null || !Number.isFinite(ms))return "Indisponível";
  const s=Math.max(0,Math.floor(ms/1000));
  return `${Math.floor(s/3600)}h ${Math.floor(s%3600/60)}min ${s%60}s`;
}

export async function buildHeartbeatDiagnostic(
  socket:ActiveSocket,
  connectedAt:number|null,
  readGroupDiagnostics:()=>Promise<GroupDiagnostics>,
):Promise<string>{
  const [ping,db]=await Promise.all([
    (async()=>{
      try{
        const value=await socket.pingConnection?.();
        return typeof value==="number"&&Number.isFinite(value)&&value>=0?Math.round(value):null;
      }catch{return null;}
    })(),
    (async()=>{
      const start=performance.now();
      try{
        const stats=await readGroupDiagnostics();
        return {stats,ms:Math.max(0,Math.round(performance.now()-start))};
      }catch{return null;}
    })(),
  ]);
  const now=Date.now();
  const date=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Bahia",dateStyle:"short",timeStyle:"medium"}).format(now);
  const connected=socket.getSendDiagnostics?.().connected;
  const health=ping===null?"⚠️ Sem retorno do teste":ping<=HEALTHY_PING_MS?"✅ Saudável":"⚠️ Latência elevada";
  const mem=process.memoryUsage();
  return [
    "🤖 *BOBLOST CHATBOT — DIAGNÓSTICO*",
    "",
    "📅 "+date+" (Bahia)",
    "🔌 *WhatsApp:* "+(connected===true?"✅ Conectado":connected===false?"❌ Desconectado":"⚠️ Estado indisponível"),
    "📡 *Latência WhatsApp:* "+(ping===null?"Indisponível":ping+" ms"),
    "🩺 *Saúde da conexão:* "+health,
    "🗄️ *Banco de dados:* "+(db?"✅ Operacional ("+db.ms+" ms na consulta)":"⚠️ Consulta indisponível"),
    "⏱️ *Servidor ativo há:* "+duration(process.uptime()*1000),
    "🔄 *WhatsApp conectado há:* "+duration(connected===true&&connectedAt!==null?now-connectedAt:null),
    "💾 *Memória do processo:* "+Math.round(mem.rss/1048576)+" MB",
    "",
    "📊 *Atividade deste grupo (últimas 24h)*",
    "⚡ Comandos respondidos: "+(db?.stats.commands??"Indisponível"),
    "📨 Respostas aceitas: "+(db?.stats.sent??"Indisponível"),
    "✅ Entregas confirmadas: "+(db?.stats.delivered??"Indisponível"),
    "❌ Falhas definitivas: "+(db?.stats.failed??"Indisponível"),
    "📦 Pendentes agora: "+(db?.stats.pending??"Indisponível"),
    "😴 AFK ativos agora: "+(db?.stats.afk??"Indisponível"),
    "",
    "━━━━━━━━━━━━━━━━━━━━━━",
    "🔁 Diagnóstico automático a cada 10 minutos enquanto o servidor estiver ativo.",
  ].join("\n");
}
