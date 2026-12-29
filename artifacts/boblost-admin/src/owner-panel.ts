import { OwnerAccess, isAndroidOwnerApp, normalizeServerUrl, validDeviceToken, type DeviceAccess } from './owner-access';
import { waitForBackend } from './backend-wake';

type Command = {id:string;name:string;description:string;responseContent:string;isActive:boolean;isNative?:boolean};
type Group = {groupId:string;groupName:string;isAuthorized:boolean};
type Policy = {prefix:string;adminPhone:string;autoReply:boolean;antiLink:boolean;welcome:boolean;maintenance:boolean};
type Log = {id:string;createdAt:string;commandName:string;status:string;groupId:string;errorMessage?:string};
type Message = {enabled:boolean;text:string};
type Automation = {enabled:boolean;welcome:Message;farewell:Message;rules:Message;sendRulesOnWelcome:boolean;faq:Array<Message&{id:string;keywords:string[]}>;daily:Array<Message&{id:string;time:string}>;cooldownSeconds:number;timezone:string};
type Overview = {status:string;connected:boolean;connectedAt:number|null;desiredConnection:boolean;phone:string|null;activeCommandCount:number;authorizedGroupCount:number;recentCommandCount:number;lastError?:string};
const el = <T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const input=(id:string)=>el<HTMLInputElement>(id);
const txt=(id:string,value:string|number)=>{el(id).textContent=String(value);};
const make=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text=''):HTMLElementTagNameMap[K]=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;};
const btn=(text:string,handler:()=>unknown,cls='btn btn-sm')=>{const n=make('button',cls,text);n.type='button';n.onclick=()=>void handler();return n;};
const option=(value:string,label:string)=>{const n=make('option','',label);n.value=value;return n;};
let access:DeviceAccess|null=null, overview:Overview|null=null, policy:Policy|null=null;
let commands:Command[]=[], groups:Group[]=[], logs:Log[]=[], logFilter='all', logClearedAt=0;
let localLogs:{time:string;type:string;text:string}[]=[];
let view='home', refreshing=false, policyBusy=false, commandBusy=false, pairBusy=false, pairCode='', pairCodeAt=0, activeAutoGroup='', autoLoadGeneration=0, autoDirty=false;
let toastTimer:number|undefined, backgroundAt=0, revoked=false;
const errorText=(e:unknown)=>e instanceof Error?e.message:'Não foi possível concluir. Tente novamente.';
function showToast(message:string){txt('toast',message);el('toast').classList.add('show');window.clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>el('toast').classList.remove('show'),3200);}
class ApiError extends Error{constructor(message:string,public status:number){super(message);}}
async function request<T>(path:string,method='GET',body?:unknown,auth=true):Promise<T>{
  if(!access)throw new Error('Ative o dispositivo primeiro.');
  const controller=new AbortController();const timeout=window.setTimeout(()=>controller.abort(),20000);
  try{
    const response=await fetch(access.serverUrl+'/api'+path,{method,credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal,headers:{...(auth?{Authorization:'Bearer '+access.token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const data=await response.json().catch(()=>null);
    if(!response.ok||!data?.success){if(response.status===401&&auth){revoked=true;showToast('Acesso revogado. Reative o aplicativo.');}throw new ApiError(data?.error?.message||'Servidor indisponível. Tente novamente.',response.status);}
    return data.data as T;
  }finally{window.clearTimeout(timeout);}
}
const api=<T>(path:string,method='GET',body?:unknown)=>request<T>('/admin'+path,method,body);
function activeModal(id:string){return el(id).classList.contains('open');}
function showModal(id:string){el(id).classList.add('open');syncViewport();}
function closeModal(id:string){if(id==='cmdModal'&&commandBusy)return;if(id==='pairModal'){pairCode='';txt('pairCodeText','—');input('copyPairBtn').disabled=true;}el(id).classList.remove('open');}
function syncViewport(){const v=window.visualViewport;document.documentElement.style.setProperty('--dialog-height',(v?.height??window.innerHeight)+'px');document.documentElement.style.setProperty('--dialog-top',(v?.offsetTop??0)+'px');}
window.visualViewport?.addEventListener('resize',syncViewport);window.visualViewport?.addEventListener('scroll',syncViewport);window.addEventListener('resize',syncViewport);
function activationMessage(message:string){txt('activationMessage',message);}
function showActivation(message:string,allowCode:boolean){el('activation').hidden=false;el('dashboard').hidden=true;el('activationForm').hidden=!allowCode;el('wakeBtn').hidden=allowCode||!access;activationMessage(message);}
async function wakeSaved(){
  if(!access)return;el('wakeBtn').hidden=true;activationMessage('Acordando servidor gratuito…');
  try{await waitForBackend(access.serverUrl);await api('/session');revoked=false;el('activation').hidden=true;el('dashboard').hidden=false;await refresh();await Promise.allSettled([loadPolicy(),loadCommands(),loadGroups()]);}
  catch(e){if(e instanceof ApiError&&e.status===401){await OwnerAccess.clear().catch(()=>{});access=null;showActivation('A autorização foi revogada. Use um novo código.',true);}else{activationMessage(errorText(e));el('wakeBtn').hidden=false;}}
}
async function init(){
  if(!isAndroidOwnerApp()){showActivation('Abra este painel no APK Android privado.',false);return;}
  try{const saved=await OwnerAccess.get();if(saved.serverUrl&&validDeviceToken(saved.token)){access={serverUrl:normalizeServerUrl(saved.serverUrl),token:saved.token};await wakeSaved();}else showActivation('Configure uma única vez. Não é necessário login.',true);}
  catch{showActivation('Não foi possível acessar o armazenamento seguro. Reinicie o aplicativo.',false);}
}
el<HTMLFormElement>('activationForm').addEventListener('submit',async event=>{
  event.preventDefault();if(input('activateBtn').disabled)return;
  input('activateBtn').disabled=true;
  try{
    const serverUrl=normalizeServerUrl(input('serverUrl').value),code=input('activationCode').value.trim();
    if(!/^[a-f0-9]{32,128}$/i.test(code))throw new Error('Informe um código de ativação válido.');
    activationMessage('Acordando o servidor…');await waitForBackend(serverUrl);
    const response=await fetch(serverUrl+'/api/owner/activate',{method:'POST',credentials:'omit',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    const result=await response.json();if(!response.ok||!validDeviceToken(result?.data?.token))throw new Error(result?.error?.message||'Ativação recusada.');
    const next={serverUrl,token:result.data.token};await OwnerAccess.save(next);input('activationCode').value='';access=next;await wakeSaved();
  }catch(e){activationMessage(errorText(e));}finally{input('activateBtn').disabled=false;}
});
function renderOverview(){
  if(!overview)return;const {connected,status,desiredConnection}=overview;
  const state=connected?'Online • Conectado':status==='waiting_qr'?'Aguardando pareamento':status==='connecting'?'Conectando…':desiredConnection?'Desconectado':'Pausado • Offline';
  txt('statusText',state);el('statusPill').classList.toggle('offline',!connected);txt('sessionBadge',connected?'ATIVO':status==='waiting_qr'?'PAREAR':'OFFLINE');txt('sessionPhone',overview.phone?'+'+overview.phone:connected?'Sessão conectada':'Sem sessão ativa');
  const seconds=overview.connectedAt?Math.floor((Date.now()-overview.connectedAt)/1000):0;
  txt('sessionMeta',connected?'Uptime: '+Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m':overview.lastError||state);
  txt('powerLabel',desiredConnection?'Pausar':'Iniciar');el('powerBtn').classList.toggle('active',desiredConnection);input('powerBtn').disabled=false;
  txt('metricMsgs',overview.recentCommandCount);txt('metricCmds',overview.activeCommandCount);txt('metricGroups',overview.authorizedGroupCount);
}
async function refresh(){
  if(!access||refreshing||document.hidden||el('dashboard').hidden)return;refreshing=true;
  try{const [state,queue]=await Promise.all([api<Overview>('/overview'),api<{failed:number}>('/whatsapp/queue')]);overview=state;renderOverview();txt('metricErrors',queue.failed);
    if(view==='logs')await loadLogs();
    if(activeModal('pairModal'))await refreshPair(false);
  }catch(e){txt('statusText',revoked?'Acesso revogado':'Reconectando…');el('statusPill').classList.add('offline');input('powerBtn').disabled=true;if(revoked)showToast(errorText(e));}
  finally{refreshing=false;}
}
async function toggleBotPower(){
  if(!overview||input('powerBtn').disabled)return;input('powerBtn').disabled=true;
  const desired=overview.desiredConnection;
  try{await api('/whatsapp/'+(desired?'disconnect':'connect'),'POST');showToast(desired?'Sessão pausada; vínculo preservado.':'Conexão iniciada.');overview=await api('/overview');renderOverview();}
  catch(e){showToast(errorText(e));input('powerBtn').disabled=false;}
}
async function loadPolicy(){try{policy=await api('/panel');renderPolicy(true);}catch(e){showToast(errorText(e));}}
function renderPolicy(includePhone=false){
  if(!policy)return;
  for(const key of ['autoReply','antiLink','welcome','maintenance'] as const){const n=input('feature-'+key);n.checked=policy[key];n.disabled=policyBusy;}
  document.querySelectorAll<HTMLButtonElement>('.prefix-btn').forEach(n=>{n.classList.toggle('active',n.textContent===policy?.prefix);n.disabled=policyBusy;});
  input('saveSettingsBtn').disabled=policyBusy;
  if(includePhone&&document.activeElement!==input('adminPhone'))input('adminPhone').value=policy.adminPhone;
}
async function writePolicy(next:Policy){
  if(policyBusy)return;policyBusy=true;renderPolicy();
  try{policy=await api('/panel','PUT',next);renderCommands();showToast('Configuração salva.');}
  catch(e){showToast(errorText(e));}finally{policyBusy=false;renderPolicy();}
}
function setFeature(key:keyof Policy,value:boolean){
  if(!policy)return;if(key==='maintenance'&&value&&!policy.adminPhone){renderPolicy();showToast('Salve o número do administrador em Ajustes.');return;}
  if(key==='antiLink'&&value&&!confirm('Ativar remoção de convites de outros grupos, apenas em grupos autorizados onde o bot é administrador?')){renderPolicy();return;}
  void writePolicy({...policy,[key]:value});
}
function selectPrefix(prefix:string){if(policy)void writePolicy({...policy,prefix});}
function saveSettings(){if(!policy||policyBusy)return;const phone=input('adminPhone').value.replace(/\D/g,'');if(phone&&!/^[1-9]\d{7,14}$/.test(phone)){showToast('Informe DDI e DDD válidos.');return;}void writePolicy({...policy,adminPhone:phone});}
async function loadCommands(){try{commands=await api<Command[]>('/commands');renderCommands();}catch(e){showToast(errorText(e));}}
function switchElement(checked:boolean,disabled:boolean,onChange:(value:boolean)=>unknown){const label=make('label','switch');const checkbox=make('input');checkbox.type='checkbox';checkbox.checked=checked;checkbox.disabled=disabled;checkbox.onchange=()=>void onChange(checkbox.checked);label.append(checkbox,make('span','slider'));return label;}
function renderCommands(){
  const search=input('cmdSearch').value.trim().toLowerCase(),list=el('commandsList');list.replaceChildren();
  for(const command of commands.filter(c=>(c.name+' '+c.description+' '+c.responseContent).toLowerCase().includes(search))){
    const card=make('div','cmd-item'),top=make('div','cmd-top'),tag=make('span','cmd-trigger',(policy?.prefix??'!')+command.name);
    top.append(tag,switchElement(command.isActive,Boolean(command.isNative||(!command.isActive&&!command.responseContent)),enabled=>toggleCommand(command.id,enabled)));
    card.append(top,make('div','cmd-desc',command.responseContent||command.description));
    const actions=make('div','cmd-actions');if(command.isNative)actions.append(make('span','switch-desc','Comando nativo e protegido'));else actions.append(btn('Editar',()=>editCommand(command.id)),btn('Excluir',()=>deleteCommand(command.id),'btn btn-sm btn-danger'));
    card.append(actions);list.append(card);
  }
  if(!list.childElementCount)list.append(make('div','card','Nenhum comando encontrado.'));
}
function openCmdModal(){txt('cmdModalTitle','Novo Comando');input('cmdEditId').value='';input('cmdTriggerInput').value='';input('cmdDescriptionInput').value='';input('cmdResponseInput').value='';showModal('cmdModal');}
function editCommand(id:string){const c=commands.find(c=>c.id===id);if(!c||c.isNative)return;txt('cmdModalTitle','Editar Comando');input('cmdEditId').value=c.id;input('cmdTriggerInput').value=c.name;input('cmdDescriptionInput').value=c.description;input('cmdResponseInput').value=c.responseContent;showModal('cmdModal');}
async function toggleCommand(id:string,enabled:boolean){try{await api('/commands/'+encodeURIComponent(id)+'/'+(enabled?'activate':'deactivate'),'POST');await loadCommands();showToast('Comando atualizado.');}catch(e){showToast(errorText(e));renderCommands();}}
async function saveCommand(){
  if(commandBusy)return;const id=input('cmdEditId').value, name=input('cmdTriggerInput').value.trim().replace(/^[/!.#]/,'').toLowerCase(),responseContent=input('cmdResponseInput').value.trim(),description=input('cmdDescriptionInput').value.trim()||'Comando '+name;
  if(!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)||!responseContent||responseContent.length>4000){showToast('Preencha um gatilho válido e resposta de até 4000 caracteres.');return;}
  commandBusy=true;input('saveCommandBtn').disabled=true;
  try{const data={name,description,responseContent,...(!id?{isActive:true}:{})};await api('/commands'+(id?'/'+encodeURIComponent(id):''),id?'PATCH':'POST',data);commandBusy=false;closeModal('cmdModal');await loadCommands();showToast('Comando salvo.');}
  catch(e){showToast(errorText(e));}finally{commandBusy=false;input('saveCommandBtn').disabled=false;}
}
async function deleteCommand(id:string){if(!confirm('Excluir este comando?'))return;try{await api('/commands/'+encodeURIComponent(id),'DELETE');await loadCommands();showToast('Comando excluído.');}catch(e){showToast(errorText(e));}}
async function loadGroups(){try{groups=await api<Group[]>('/groups');renderGroups();}catch(e){showToast(errorText(e));}}
function renderGroups(){const list=el('groupsList');list.replaceChildren();for(const group of groups){const card=make('div','card'),row=make('div','switch-row'),desc=make('div');desc.append(make('div','switch-label',group.groupName||'Grupo'),make('div','switch-desc',group.isAuthorized?'Autorizado':'Bloqueado'));row.append(desc,switchElement(group.isAuthorized,false,async allowed=>{try{await api('/groups/'+encodeURIComponent(group.groupId)+'/'+(allowed?'authorize':'block'),'POST');await loadGroups();}catch(e){showToast(errorText(e));renderGroups();}}));card.append(row);list.append(card);}if(!groups.length)list.append(make('div','card','Ainda não há grupos identificados.'));}
function switchView(name:string,button?:HTMLElement){
  if(view==='automations'&&autoDirty&&name!==view&&!confirm('Sair sem salvar as alterações das automações?'))return;
  if(name!==view)autoDirty=false;
  view=name;document.querySelectorAll('.view').forEach(n=>n.classList.remove('active'));el('view-'+name).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));(button||document.querySelector('.nav-item'))?.classList.add('active');
  if(name==='commands')void loadCommands();if(name==='groups')void loadGroups();if(name==='logs')void loadLogs();if(name==='settings')void loadPolicy();
  if(name==='automations'){void loadGroups().then(()=>{const select=el<HTMLSelectElement>('autoGroup');select.replaceChildren(...groups.filter(g=>g.isAuthorized).map(g=>option(g.groupId,g.groupName||g.groupId)));void loadAutomation();});}
  window.scrollTo(0,0);
}
function logType(status:string){return /failed|error|blocked/i.test(status)?'err':/executed|sent|activated|returned|notified|deleted/i.test(status)?'msg':'info';}
async function loadLogs(){try{logs=await api<Log[]>('/command-logs?limit=100');renderLogs();}catch(e){showToast(errorText(e));}}
function renderLogs(){
  const term=el('terminal'),atBottom=term.scrollHeight-term.scrollTop-term.clientHeight<40;
  const entries=[...logs.filter(l=>Date.parse(l.createdAt)>logClearedAt).slice().reverse().map(l=>({time:new Date(l.createdAt).toLocaleTimeString('pt-BR'),type:logType(l.status),text:(policy?.prefix??'!')+l.commandName+' • '+l.status+(l.errorMessage?' • '+l.errorMessage:'')})),...localLogs];
  term.replaceChildren();for(const l of entries.filter(l=>logFilter==='all'||l.type===logFilter)){const row=make('div','log-entry');row.append(make('span','log-time','['+l.time+']'),make('span','log-'+l.type,l.text));term.append(row);}if(!term.childElementCount)term.append(make('div','log-time','Nenhum registro.'));if(atBottom)term.scrollTop=term.scrollHeight;
}
function setLogFilter(filter:string,button:HTMLElement){logFilter=filter;button.parentElement?.querySelectorAll('.pill').forEach(n=>n.classList.remove('active'));button.classList.add('active');renderLogs();}
function clearLogs(){logClearedAt=Date.now();localLogs=[];renderLogs();showToast('Visualização limpa. Histórico do servidor preservado.');}
async function simulateLog(){
  await loadGroups();const available=groups.filter(g=>g.isAuthorized);if(!available.length){showToast('Autorize um grupo primeiro.');return;}
  const value=prompt('Simular comando sem enviar mensagem:',(policy?.prefix??'!')+'status');if(!value?.trim())return;
  try{const result=await api<{result:string}>('/panel/simulate','POST',{text:value,groupId:available[0]!.groupId});localLogs.push({time:new Date().toLocaleTimeString('pt-BR'),type:'info',text:'SIMULAÇÃO (sem envio): '+result.result});renderLogs();}catch(e){showToast(errorText(e));}
}
async function refreshPair(restart=false){
  if(pairBusy)return;pairBusy=true;input('generateCodeBtn').disabled=true;
  try{
    if(restart && overview?.status!=='connected'){pairCode='';txt('pairCodeText','—');input('copyPairBtn').disabled=true;await api('/whatsapp/restart','POST');}
    const data=await api<{status:string;qrSvg:string|null;expiresAt:string|null}>('/whatsapp/qr');
    txt('pairStatus',data.status==='connected'?'WhatsApp conectado. Não é preciso parear novamente.':data.status==='waiting_qr'?'Escaneie ou solicite o código de pareamento.':'Aguardando conexão…');
    input('generateCodeBtn').disabled=data.status!=='waiting_qr';const qr=el('qrDisplay');qr.replaceChildren();
    if(data.status==='connected'){pairCode='';txt('pairCodeText','—');input('copyPairBtn').disabled=true;qr.textContent='Conectado';}
    else if(data.qrSvg&&data.expiresAt&&Date.parse(data.expiresAt)>Date.now()){
      const img=make('img');img.alt='QR Code de vinculação do WhatsApp';img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(data.qrSvg);qr.append(img);
    }else qr.textContent='Aguardando um novo QR Code';
    if(pairCode&&Date.now()-pairCodeAt>180000){pairCode='';txt('pairCodeText','Expirado');input('copyPairBtn').disabled=true;}
  }catch(e){txt('pairStatus',errorText(e));}finally{pairBusy=false;}
}
async function openPairModal(){showModal('pairModal');if(!overview?.desiredConnection){try{await api('/whatsapp/connect','POST');}catch(e){showToast(errorText(e));}}await refreshPair();}
function togglePairTab(tab:string){el('tabCode').classList.toggle('active',tab==='code');el('tabQr').classList.toggle('active',tab==='qr');el('pairCodeBox').style.display=tab==='code'?'block':'none';el('pairQrBox').style.display=tab==='qr'?'block':'none';if(tab==='qr')void refreshPair();}
async function requestPairCode(){if(pairBusy)return;const phone=input('pairPhone').value.replace(/\D/g,'');if(!/^[1-9]\d{7,14}$/.test(phone)){showToast('Informe o telefone com DDI e DDD.');return;}pairBusy=true;input('generateCodeBtn').disabled=true;try{const data=await api<{code:string}>('/whatsapp/pair-code','POST',{phone});if(!activeModal('pairModal'))return;pairCode=data.code;pairCodeAt=Date.now();txt('pairCodeText',pairCode);input('copyPairBtn').disabled=false;showToast('Código gerado pelo WhatsApp.');}catch(e){showToast(errorText(e));}finally{pairBusy=false;input('generateCodeBtn').disabled=false;}}
async function copyPairCode(){if(!pairCode)return;try{await navigator.clipboard.writeText(pairCode);showToast('Código copiado!');}catch{showToast('Selecione e copie o código exibido.');}}
async function testBridge(){try{const saved=await OwnerAccess.get();if(!validDeviceToken(saved.token))throw new Error('Dispositivo ainda não ativado.');await api('/session');showToast('Ponte nativa e servidor conectados.');}catch(e){showToast(errorText(e));}}
async function loadAutomation(){
  const select=el<HTMLSelectElement>('autoGroup'),id=select.value;
  if(autoDirty&&id!==activeAutoGroup&&!confirm('Descartar alterações ainda não salvas?')){select.value=activeAutoGroup;return;}
  autoDirty=false;activeAutoGroup=id;const generation=++autoLoadGeneration;const editor=el('autoEditor');editor.replaceChildren();
  if(!id){editor.append(make('div','card','Autorize um grupo antes de configurar automações.'));return;}
  editor.append(make('div','card','Carregando configuração…'));
  try{const config=await api<Automation>('/automations/'+encodeURIComponent(id));if(generation===autoLoadGeneration)renderAutomationEditor(config,id);}catch(e){if(generation===autoLoadGeneration)editor.replaceChildren(make('div','card',errorText(e)));}
}
function automationText(label:string,value:string,onChange:(value:string)=>void,multiline=true){
  const wrapper=make('div','form-group');wrapper.append(make('label','form-label',label));const field=multiline?make('textarea','textarea'):make('input','input');field.value=value;field.maxLength=3000;field.addEventListener('input',()=>{onChange(field.value);autoDirty=true;});wrapper.append(field);return wrapper;
}
function autoToggle(label:string,checked:boolean,handler:(v:boolean)=>void){
  const row=make('div','switch-row');row.append(make('span','switch-label',label),switchElement(checked,false,v=>{handler(v);autoDirty=true;}));return row;
}
function renderAutomationEditor(config:Automation,groupId:string){
  const editor=el('autoEditor'),card=make('div','card');
  const createMessage=(label:string,msg:Message)=>{const area=make('div','auto-box');area.append(autoToggle(label,msg.enabled,v=>msg.enabled=v),automationText('Mensagem',msg.text,v=>msg.text=v));return area;};
  card.append(autoToggle('Ativar automações neste grupo',config.enabled,v=>config.enabled=v),createMessage('Boas-vindas',config.welcome),createMessage('Despedidas',config.farewell),createMessage('Regras (palavra-chave “regras”)',config.rules),autoToggle('Enviar regras nas boas-vindas',config.sendRulesOnWelcome,v=>config.sendRulesOnWelcome=v),make('p','switch-desc','Variáveis disponíveis: {membro} e {grupo}.'));
  const faq=make('div','auto-box'),fqList=make('div'),daily=make('div','auto-box'),dailyList=make('div');
  const drawFAQ=()=>{fqList.replaceChildren();for(const rule of config.faq){const row=make('div','auto-box');row.append(autoToggle('Resposta por palavra-chave',rule.enabled,v=>rule.enabled=v),automationText('Palavras-chave separadas por vírgula',rule.keywords.join(', '),v=>rule.keywords=v.split(',').map(x=>x.trim()).filter(Boolean),false),automationText('Resposta',rule.text,v=>rule.text=v),btn('Excluir resposta',()=>{config.faq=config.faq.filter(x=>x!==rule);autoDirty=true;row.remove();},'btn btn-sm btn-danger'));fqList.append(row);}};
  const drawDaily=()=>{dailyList.replaceChildren();for(const rule of config.daily){const row=make('div','auto-box'),time=make('input','input');time.type='time';time.value=rule.time;time.oninput=()=>{rule.time=time.value;autoDirty=true;};row.append(autoToggle('Aviso diário',rule.enabled,v=>rule.enabled=v),make('label','form-label','Horário'),time,automationText('Mensagem do aviso',rule.text,v=>rule.text=v),btn('Excluir aviso',()=>{config.daily=config.daily.filter(x=>x!==rule);autoDirty=true;row.remove();},'btn btn-sm btn-danger'));dailyList.append(row);}};
  const id=()=>crypto.randomUUID();
  faq.append(make('div','card-title','Perguntas frequentes'),fqList,btn('+ Nova resposta',()=>{if(config.faq.length>=30)return;config.faq.push({id:id(),enabled:false,text:'',keywords:[]});autoDirty=true;drawFAQ();}));
  daily.append(make('div','card-title','Mensagens programadas'),dailyList,btn('+ Novo aviso',()=>{if(config.daily.length>=10)return;config.daily.push({id:id(),enabled:false,text:'',time:'18:00'});autoDirty=true;drawDaily();}));
  drawFAQ();drawDaily();
  const cooldown=make('input','input');cooldown.type='number';cooldown.min='10';cooldown.max='300';cooldown.value=String(config.cooldownSeconds);cooldown.oninput=()=>{config.cooldownSeconds=Number(cooldown.value);autoDirty=true;};
  const tz=make('select','input');for(const z of ['America/Bahia','America/Sao_Paulo','America/Manaus','America/Rio_Branco','UTC'])tz.append(option(z,z));tz.value=config.timezone;tz.onchange=()=>{config.timezone=tz.value;autoDirty=true;};
  const save=btn('Salvar automações',async()=>{save.disabled=true;try{await api('/automations/'+encodeURIComponent(groupId),'PUT',config);autoDirty=false;showToast('Automações salvas.');}catch(e){showToast(errorText(e));}finally{save.disabled=false;}},'btn btn-primary');
  card.append(faq,daily,make('div','auto-box'),make('label','form-label','Intervalo mínimo de resposta (10 a 300 segundos)'),cooldown,make('label','form-label','Fuso horário'),tz,make('p','switch-desc','Avisos agendados dependem de o servidor estar online.'),save);save.style.width='100%';save.style.marginTop='14px';
  editor.replaceChildren(card);
}
Object.assign(window,{switchView,toggleBotPower,setFeature,renderCommands,openCmdModal,saveCommand,editCommand,deleteCommand,toggleCommand,clearLogs,simulateLog,setLogFilter,selectPrefix,saveSettings,openPairModal,closeModal,togglePairTab,copyPairCode,requestPairCode,refreshPair,loadGroups,loadAutomation,testBridge,wakeSaved});
// Compatibility adapter for the original HTML bridge events; privileged access
// is still supplied only by the native encrypted OwnerAccess plugin.
Object.assign(window,{AndroidBridge:{onEvent(json:string){
  try{const event=JSON.parse(json);switch(event.action){
    case 'ping':return testBridge();
    case 'bot_power':if(overview&&typeof event.payload?.online==='boolean'&&event.payload.online!==overview.desiredConnection)return toggleBotPower();break;
    case 'set_prefix':if(['!','/','.','#'].includes(event.payload?.prefix))return selectPrefix(event.payload.prefix);break;
    case 'toggle_feature':{const map:Record<string,keyof Policy>={auto_reply:'autoReply',anti_link:'antiLink',welcome:'welcome',maintenance:'maintenance'};const k=map[event.payload?.feature];if(k&&typeof event.payload.value==='boolean')return setFeature(k,event.payload.value);break;}
    case 'request_pair_code':return openPairModal();
  }}catch{showToast('Evento inválido.');}
}}});
document.addEventListener('visibilitychange',()=>{if(document.hidden){backgroundAt=Date.now();return;}if(access&&Date.now()-backgroundAt>600000){txt('statusText','Acordando servidor…');void waitForBackend(access.serverUrl).then(()=>refresh()).catch(e=>showToast(errorText(e)));}else void refresh();});
window.setInterval(()=>void refresh(),15000);syncViewport();void init();
