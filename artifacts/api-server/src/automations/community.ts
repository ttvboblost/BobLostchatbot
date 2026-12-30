import { normalizedText } from "./config.js";

export type StreamLink = { platform: string; url: string; handle: string };
const STREAM_RESERVED = new Set(["afk","status","ping","menu","comandos","sociais","jogos","vip","liveon","liveoff"]);
const twitchReserved = new Set(["directory","videos","clips","downloads","settings","subscriptions","inventory","drops","search","wallet","login","signup","turbo","products","prime","store","p","jobs","about","privacy","terms","moderator","dashboard"]);
const kickReserved = new Set(["categories","search","browse","dashboard","settings","following","subscriptions","login","signup","terms-of-service","privacy-policy","about","community-guidelines","clips","video","videos"]);
const handlePattern = /^[a-zA-Z0-9_.-]{2,64}$/;

export function greetingFor(text:string):string|null {
  // Recognize actual greetings at the start, not quotations or mentions in the middle.
  const value = normalizedText(text);
  const match = /^(?:(?:oi|ola|opa|e ai|salve) )?(bom dia|boa tarde|boa noite)(?: |$)/.exec(value);
  if(!match || /^(?:nao|nunca) /.test(value))return null;
  return {"bom dia":"☀️ Bom dia","boa tarde":"🌤️ Boa tarde","boa noite":"🌙 Boa noite"}[match[1]!]??null;
}

export function commandBase(name:string|null,fallback:string):string {
  const normalize=(value:string)=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]/g,"").slice(0,26);
  const base=normalize(name??"")||normalize(fallback)||"streamer";
  return STREAM_RESERVED.has(base)?base+"live":base;
}
export function safeDisplayName(name:string|null,fallback:string):string {
  return (name??"").replace(/[^\p{L}\p{N} _.-]/gu,"").replace(/\s+/g," ").trim().slice(0,70)||fallback.slice(0,70);
}
function parsedStream(candidate:string,withLiveContext:boolean):StreamLink|null {
  let url:URL;
  try {url=new URL(/^https?:\/\//i.test(candidate)?candidate:"https://"+candidate);}catch{return null;}
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password||url.port)return null;
  const host=url.hostname.toLowerCase().replace(/^www\./,"").replace(/^m\./,"");
  const parts=url.pathname.split("/").filter(Boolean);
  const first=parts[0]??"";
  const channel=(platform:string,domain:string,handle:string,path:string)=>({platform,url:"https://"+domain+path,handle});
  if(host==="twitch.tv"&&handlePattern.test(first)&&!twitchReserved.has(first.toLowerCase())&&(parts.length===1||(parts.length===2&&parts[1]==="live")))return channel("Twitch","twitch.tv",first,"/"+first.toLowerCase());
  if(host==="kick.com"&&handlePattern.test(first)&&!kickReserved.has(first.toLowerCase())&&parts.length===1)return channel("Kick","kick.com",first,"/"+first.toLowerCase());
  if(host==="youtube.com"){
    if(/^@[a-z0-9_.-]{2,64}$/i.test(first)&&(parts.length===1||(parts.length===2&&parts[1]==="live")))return channel("YouTube","youtube.com",first.slice(1),"/"+first+(parts[1]==="live"?"/live":""));
    if(["channel","c","user"].includes(first)&&handlePattern.test(parts[1]??"")&&(parts.length===2||(parts.length===3&&parts[2]==="live")))return channel("YouTube","youtube.com",parts[1]!,"/"+first+"/"+parts[1]+(parts[2]==="live"?"/live":""));
    if(first==="live"&&parts.length===2&&/^[a-zA-Z0-9_-]{11}$/.test(parts[1]!))return channel("YouTube","youtube.com","youtube","/live/"+parts[1]);
    const id=url.searchParams.get("v");
    if(withLiveContext&&first==="watch"&&id&&/^[a-zA-Z0-9_-]{11}$/.test(id))return channel("YouTube","youtube.com","youtube","/watch?v="+id);
  }
  if(host==="youtu.be"&&withLiveContext&&parts.length===1&&/^[a-zA-Z0-9_-]{11}$/.test(first))return channel("YouTube","youtube.com","youtube","/watch?v="+first);
  if(host==="tiktok.com"&&/^@[a-z0-9_.-]{2,64}$/i.test(first)&&parts.length===2&&parts[1]==="live")return channel("TikTok","www.tiktok.com",first.slice(1),"/"+first+"/live");
  if(host==="facebook.com"&&parts.length===2&&handlePattern.test(first)&&parts[1]==="live")return channel("Facebook","www.facebook.com",first,"/"+first+"/live");
  if(host==="trovo.live"&&parts.length===2&&first==="s"&&handlePattern.test(parts[1]!))return channel("Trovo","trovo.live",parts[1]!,"/s/"+parts[1]);
  if(host==="dlive.tv"&&parts.length===1&&handlePattern.test(first)&&!["browse","search","about","login"].includes(first.toLowerCase()))return channel("DLive","dlive.tv",first,"/"+first);
  if(host==="rumble.com"&&parts.length===2&&["c","user"].includes(first)&&handlePattern.test(parts[1]!))return channel("Rumble","rumble.com",parts[1]!,"/"+first+"/"+parts[1]);
  return null;
}
export function extractStreamLinks(text:string):StreamLink[] {
  const withLiveContext=/(?:^| )(?:live|ao vivo|stream|transmissao|streaming)(?: |$)/.test(normalizedText(text));
  const candidates=text.slice(0,12000).match(/(?:https?:\/\/[^\s<>"'\x60]+|(?<![\w@./-])(?:www\.|m\.)?(?:twitch\.tv|kick\.com|youtube\.com|youtu\.be|tiktok\.com|facebook\.com|trovo\.live|dlive\.tv|rumble\.com)\/[^\s<>"'\x60]+)/gi)??[];
  const result=new Map<string,StreamLink>();
  for(const candidate of candidates.slice(0,24)){
    const link=parsedStream(candidate.replace(/[.,;!?)\]}*]+$/g,""),withLiveContext);
    if(link)result.set(link.platform,link);
  }
  return [...result.values()].slice(0,8);
}
export function streamResponse(name:string,links:StreamLink[]):string {
  return "🎮 *Lives de "+name+"*\n\n"+links.map(link=>link.platform+":\n"+link.url).join("\n\n")+"\n\n🔥 Fortaleça a comunidade!";
}
export function mergeStreamLinks(old:StreamLink[],fresh:StreamLink[]):StreamLink[]{
  const platforms=new Map(old.map(link=>[link.platform,link]));
  for(const link of fresh)platforms.set(link.platform,link);
  return [...platforms.values()].slice(0,8);
}

export function conversationReply(text:string,called:boolean,prefix:string):string|null {
  const value=normalizedText(text);
  if(!value||value.length>260||/https?:\/\//i.test(text))return null;
  // Narrow, safe intents. Never speculate about a live, personal topics, or unknown facts.
  if(/\b(?:onde (?:assistir|ver) (?:a |as )?live|qual (?:o |é o )?link da live|qual (?:o )?canal|onde (?:e )?a live)\b/.test(value))return "📺 Para encontrar os canais da comunidade, use "+prefix+"sociais ou "+prefix+"comandos.";
  if(/\b(?:alguem (?:quer|vai|bora|topa) jogar|bora jogar|quem (?:quer|vai) jogar)\b/.test(value))return "🎮 Se forem montar uma squad, mandem o nome do jogo e a plataforma para facilitar!";
  if(/\b(?:quais (?:sao )?(?:os )?comandos|como (?:usar|funciona) (?:o )?bot|que comandos)\b/.test(value))return "🤖 Digite "+prefix+"comandos para ver tudo o que posso fazer.";
  if(called&&/\b(?:obrigado|obrigada|valeu|tmj)\b/.test(value))return "🙌 Tamo junto!";
  if(called&&/\b(?:tudo bem|como vai|como voce esta|beleza)\b/.test(value))return "🤖 Tudo certo por aqui! Espero que com você também.";
  if(called)return "🤖 Estou por aqui! Use "+prefix+"comandos para ver como posso ajudar a comunidade.";
  return null;
}
