/**
 * DOM regression of the actual owner APK bundle, using a mock native bridge
 * and API. Run VITE_OWNER_APP=true PORT=5000 BASE_PATH=./ pnpm --filter
 * @workspace/boblost-admin build, then install jsdom in a temporary directory
 * and set JSDOM_MODULE to its lib/api.js.
 */
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {JSDOM}=require(process.env.JSDOM_MODULE||'jsdom');
const root=resolve(import.meta.dirname,'../artifacts/boblost-admin/dist/public');
const html=readFileSync(root+'/index.html','utf8');
const js=readdirSync(root+'/assets').find(x=>/^index-.*\.js$/.test(x));
assert(js);
const dom=new JSDOM(html,{url:'https://localhost/',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document,$=id=>d.getElementById(id);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const eventually=async(fn,name)=>{const end=Date.now()+5000;while(Date.now()<end){const x=fn();if(x)return x;await wait(15);}throw Error('Timed out: '+name);};
const server='https://boblost-chatbot-api.test',groupId='123456789@g.us';
let overview={status:'connected',connected:true,connectedAt:Date.now()-3600000,desiredConnection:true,phone:'5511999999999',activeCommandCount:1,authorizedGroupCount:1,recentCommandCount:42};
let policy={prefix:'!',adminPhone:'',autoReply:true,antiLink:false,welcome:true,maintenance:false};
let commands=[{id:'a',name:'jogos',description:'Jogos',responseContent:'Original',isActive:true,isNative:false}];
let group={groupId,groupName:'Comunidade',isAuthorized:true};
let config={enabled:false,welcome:{enabled:false,text:'Bem-vindo'},farewell:{enabled:false,text:'Tchau'},rules:{enabled:false,text:'Regras'},sendRulesOnWelcome:false,faq:[],daily:[],cooldownSeconds:30,timezone:'America/Bahia'};
let checks=0,requests=[];
Object.assign(w,{Request,Response,Headers,AbortController,structuredClone,scrollTo:()=>{},confirm:()=>true,prompt:()=>'!jogos',matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})});
const viewport=new w.EventTarget();Object.assign(viewport,{height:760,offsetTop:0});Object.defineProperty(w,'visualViewport',{value:viewport});
w.androidBridge={};w.Capacitor={PluginHeaders:[{name:'OwnerAccess',methods:[{name:'get',rtype:'promise'}]}],nativePromise:async()=>({serverUrl:server,token:'bl_device_'+'a'.repeat(43)})};
w.fetch=async(input,options={})=>{
  const u=new URL(typeof input==='string'?input:input.url,server),path=u.pathname,method=options.method??'GET';
  assert.equal(u.origin,server);
  const body=options.body?JSON.parse(options.body):undefined;
  requests.push([path,method,body]);
  if(path!=='/api/healthz')assert.match(options.headers.Authorization,/^Bearer bl_device_/);
  let data;
  if(path==='/api/healthz')data={status:'ok'};
  else if(path==='/api/admin/session')data={authenticated:true};
  else if(path==='/api/admin/overview'){checks++;data=overview;}
  else if(path==='/api/admin/whatsapp/queue')data={failed:2};
  else if(path==='/api/admin/panel'){if(method==='PUT')policy=body;data=policy;}
  else if(path==='/api/admin/commands'&&method==='GET')data=commands;
  else if(path==='/api/admin/commands/a'&&method==='PATCH'){commands=[{...commands[0],...body}];data=commands[0];}
  else if(path==='/api/admin/commands/a/deactivate'){commands[0].isActive=false;data=commands[0];}
  else if(path==='/api/admin/groups')data=[group];
  else if(path==='/api/admin/automations/'+encodeURIComponent(groupId)||path==='/api/admin/automations/'+groupId){if(method==='PUT')config=body;data=config;}
  else if(path==='/api/admin/command-logs')data=[{id:'1',createdAt:new Date().toISOString(),commandName:'jogos',status:'executed',groupId}];
  else if(path==='/api/admin/panel/simulate')data={simulation:true,result:'Comando ativo: '+commands[0].responseContent};
  else if(path==='/api/admin/whatsapp/qr')data=overview.connected?{status:'connected',qrSvg:null}:{status:'waiting_qr',qrSvg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',expiresAt:new Date(Date.now()+45000).toISOString()};
  else if(path==='/api/admin/whatsapp/pair-code')data={code:'ZXCV1234'};
  else if(path==='/api/admin/whatsapp/disconnect'){overview={...overview,connected:false,status:'disconnected',desiredConnection:false};data={status:'disconnected'};}
  else if(path==='/api/admin/whatsapp/connect'){overview={...overview,connected:false,status:'waiting_qr',desiredConnection:true};data={status:'waiting_qr'};}
  else throw Error('Unexpected endpoint '+method+' '+path);
  return new Response(JSON.stringify({success:true,data}),{headers:{'Content-Type':'application/json'}});
};
const setInterval=w.setInterval.bind(w);w.setInterval=(fn,ms,...args)=>setInterval(fn,ms===15000?100:ms,...args);
const type=(node,value)=>{node.focus();node.value=value;node.dispatchEvent(new w.Event('input',{bubbles:true}));};
try {
  w.eval(readFileSync(root+'/assets/'+js,'utf8'));
  await eventually(()=>!$('dashboard').hidden&&$('metricMsgs').textContent==='42','real overview');
  assert.equal($('metricErrors').textContent,'2');
  w.switchView('commands',d.querySelectorAll('.nav-item')[1]);
  const edit=await eventually(()=>Array.from(d.querySelectorAll('#commandsList button')).find(x=>x.textContent==='Editar'),'edit');
  edit.click();
  const field=$('cmdResponseInput'),trigger=$('cmdTriggerInput');type(field,'Texto de teste sem perder o foco');type(trigger,'jogos');type(field,'Texto de teste sem perder o foco');
  const initial=checks;viewport.height=380;viewport.offsetTop=12;viewport.dispatchEvent(new w.Event('resize'));
  await eventually(()=>checks>initial,'background polling');
  assert.equal($('cmdResponseInput'),field);assert.equal(field.value,'Texto de teste sem perder o foco');assert.equal(d.activeElement,field);assert($('cmdModal').classList.contains('open'));assert.equal(d.documentElement.style.getPropertyValue('--dialog-height'),'380px');
  await w.saveCommand();await eventually(()=>commands[0].responseContent==='Texto de teste sem perder o foco','save');assert(!$('cmdModal').classList.contains('open'));
  await w.toggleCommand('a',false);assert.equal(commands[0].isActive,false);
  w.switchView('settings');await eventually(()=>!$('feature-autoReply').disabled,'policy loaded');
  w.selectPrefix('#');await eventually(()=>policy.prefix==='#'&&!$('saveSettingsBtn').disabled,'set prefix');
  type($('adminPhone'),'5511999999999');w.saveSettings();await eventually(()=>policy.adminPhone==='5511999999999'&&!$('saveSettingsBtn').disabled,'save settings');
  w.setFeature('maintenance',true);await eventually(()=>policy.maintenance&&!$('saveSettingsBtn').disabled,'maintenance');
  w.switchView('automations');await eventually(()=>$('autoEditor').querySelector('textarea'),'automation editor');
  const auto=$('autoEditor').querySelector('textarea');type(auto,'Bem-vindo, {membro}!');
  const count=checks;await eventually(()=>checks>count,'poll during automation');assert.equal(auto.value,'Bem-vindo, {membro}!');
  const save=Array.from($('autoEditor').querySelectorAll('button')).find(x=>x.textContent==='Salvar automações');save.click();await eventually(()=>config.welcome.text==='Bem-vindo, {membro}!','save automation');
  w.switchView('logs');await eventually(()=>$('terminal').textContent.includes('executed'),'real history');
  await w.simulateLog();assert.match($('terminal').textContent,/SIMULAÇÃO/);w.clearLogs();assert(!$('terminal').textContent.includes('SIMULAÇÃO'));
  w.switchView('home');await w.toggleBotPower();await eventually(()=>overview.desiredConnection===false,'pause');
  await w.toggleBotPower();await eventually(()=>overview.status==='waiting_qr','start');
  await w.openPairModal();w.togglePairTab('qr');await eventually(()=>$('qrDisplay').querySelector('img'),'QR');
  w.togglePairTab('code');await eventually(()=>!$('generateCodeBtn').disabled,'code control ready');type($('pairPhone'),'5511999999999');await w.requestPairCode();assert.equal($('pairCodeText').textContent,'ZXCV1234');
  w.closeModal('pairModal');assert.equal($('pairCodeText').textContent,'—');
  assert(requests.some(([path,method])=>path==='/api/admin/panel'&&method==='PUT'));
  console.log('PASS: exact HTML bundle, real API contracts, native authorization, polling/keyboard draft stability, commands, settings, automation, logs, and pairing UI.');
}finally{dom.window.close();}
