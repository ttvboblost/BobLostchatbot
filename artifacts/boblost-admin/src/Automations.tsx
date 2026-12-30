import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch, useListGroups } from '@workspace/api-client-react';

type Message = { enabled: boolean; text: string };
type FAQ = Message & { id: string; keywords: string[] };
type Daily = Message & { id: string; time: string };
type Config = {
  enabled: boolean; welcome: Message; farewell: Message; rules: Message;
  sendRulesOnWelcome: boolean; faq: FAQ[]; daily: Daily[]; cooldownSeconds: number; timezone: string;
};
type Response = { success: boolean; data: Config };

const zones: Record<string, string> = {
  'America/Bahia': 'Bahia (UTC−3)', 'America/Sao_Paulo': 'Brasília (UTC−3)', 'America/Manaus': 'Manaus (UTC−4)',
  'America/Rio_Branco': 'Acre (UTC−5)', UTC: 'UTC',
};
export function Automations({ notify }: { notify: (message:string,error?:boolean)=>void }) {
  const groups = useListGroups();
  const [selected,setSelected] = useState('');
  const allowed = groups.data?.data?.filter(group=>group.isAuthorized) ?? [];
  const groupId = selected || allowed[0]?.groupId || '';
  return <div className="automations-page">
    <div className="page-heading"><div><div className="eyebrow">Comunidade / Automação</div><h1 className="page-title">Automações</h1><p className="page-description">Configure respostas e avisos para cada grupo autorizado.</p></div></div>
    {groups.isLoading ? <div className="panel auto-panel">Carregando grupos…</div> : groups.isError ? <div className="panel auto-panel">Não foi possível listar grupos. <button className="button button-secondary" onClick={()=>void groups.refetch()}>Tentar novamente</button></div> :
      !allowed.length ? <div className="panel auto-panel">Autorize um grupo na aba Groups antes de configurar automações.</div> :
      <>
        <div className="panel auto-panel"><label htmlFor="auto-group">Grupo autorizado</label>
          <select id="auto-group" value={groupId} onChange={event=>setSelected(event.target.value)}>{allowed.map(group=><option value={group.groupId} key={group.groupId}>{group.groupName || group.groupId}</option>)}</select>
        </div>
        <AutomationEditor key={groupId} groupId={groupId} notify={notify}/>
      </>
    }
  </div>;
}
function AutomationEditor({groupId,notify}:{groupId:string;notify:(message:string,error?:boolean)=>void}) {
  const path = '/api/admin/automations/'+encodeURIComponent(groupId);
  const key = ['group-automations',groupId];
  const query=useQuery({queryKey:key,queryFn:()=>customFetch<Response>(path),refetchOnWindowFocus:false,staleTime:60000});
  if(query.isLoading) return <div className="panel auto-panel">Carregando configuração…</div>;
  if(query.isError&&!query.data) return <div className="panel auto-panel">Falha ao carregar. <button className="button button-secondary" onClick={()=>void query.refetch()}>Tentar novamente</button></div>;
  if(!query.data) return null;
  // Mount only when group changes. A background query must not overwrite a draft.
  return <AutomationForm key={groupId} initial={query.data.data} path={path} groupId={groupId} notify={notify}/>;
}
function AutomationForm({initial,path,groupId,notify}:{initial:Config;path:string;groupId:string;notify:(message:string,error?:boolean)=>void}) {
  const qc=useQueryClient();
  const [draft,setDraft]=useState<Config>(()=>structuredClone(initial));
  const [saving,setSaving]=useState(false);
  const [keywordDrafts,setKeywordDrafts]=useState<Record<string,string>>(()=>Object.fromEntries(initial.faq.map(rule=>[rule.id,rule.keywords.join(', ')])));
  const toggle=(kind:'welcome'|'farewell'|'rules',message:Message)=>setDraft(prev=>({...prev,[kind]:message}));
  const faqUpdate=(id:string,patch:Partial<FAQ>)=>setDraft(prev=>({...prev,faq:prev.faq.map(rule=>rule.id===id?{...rule,...patch}:rule)}));
  const scheduleUpdate=(id:string,patch:Partial<Daily>)=>setDraft(prev=>({...prev,daily:prev.daily.map(rule=>rule.id===id?{...rule,...patch}:rule)}));
  const addFaq=()=>{const id=crypto.randomUUID();setKeywordDrafts(prev=>({...prev,[id]:''}));setDraft(prev=>({...prev,faq:[...prev.faq,{id,enabled:false,keywords:[],text:''}]}));};
  async function save(event:FormEvent) {
    event.preventDefault(); if(saving)return;
    const data={...draft,faq:draft.faq.map(rule=>({...rule,keywords:(keywordDrafts[rule.id]||'').split(/[,\n]/).map(word=>word.trim()).filter(Boolean)}))};
    if(data.faq.some(rule=>!rule.keywords.length||rule.keywords.length>12||rule.keywords.some(word=>word.length<2||word.length>100))){
      notify('Cada dúvida precisa de 1 a 12 palavras-chave (mínimo 2 caracteres).',true);return;
    }
    setSaving(true);
    try {const response=await customFetch<Response>(path,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      qc.setQueryData(['group-automations',groupId],response);setDraft(structuredClone(response.data));notify('Automações salvas.');
    } catch {notify('Não foi possível salvar. Confira os campos e o acesso do grupo.',true);}
    finally {setSaving(false);}
  }
  return <form onSubmit={save} className="auto-editor">
    <section className="panel auto-panel">
      <label className="auto-toggle"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft(prev=>({...prev,enabled:e.target.checked}))}/><strong>Ativar automações neste grupo</strong></label>
      <label htmlFor="auto-cooldown">Intervalo entre respostas automáticas (segundos)</label>
      <input id="auto-cooldown" type="number" min={10} max={300} required value={draft.cooldownSeconds} onChange={e=>setDraft(prev=>({...prev,cooldownSeconds:Number(e.target.value)}))}/>
      <p className="sub-cell">Uma resposta por mensagem. Comandos e AFK têm prioridade; o bot não responde às próprias mensagens.</p>
    </section>
    <section className="panel auto-panel">
      <h2>Entrada e saída</h2>
      <MessageField label="Boas-vindas" message={draft.welcome} onChange={message=>toggle('welcome',message)}/>
      <MessageField label="Despedida" message={draft.farewell} onChange={message=>toggle('farewell',message)}/>
      <p className="sub-cell">Use <code>{'{membro}'}</code> para mencionar o participante e <code>{'{grupo}'}</code> para o nome do grupo.</p>
    </section>
    <section className="panel auto-panel">
      <h2>Regras da comunidade</h2>
      <MessageField label="Responder quando perguntarem pelas regras" message={draft.rules} onChange={message=>toggle('rules',message)}/>
      <label className="auto-toggle"><input type="checkbox" checked={draft.sendRulesOnWelcome} onChange={e=>setDraft(prev=>({...prev,sendRulesOnWelcome:e.target.checked}))}/>Incluir regras nas boas-vindas</label>
    </section>
    <section className="panel auto-panel">
      <div className="auto-section-head"><h2>Dúvidas frequentes</h2><button className="button button-secondary button-small" type="button" onClick={addFaq} disabled={draft.faq.length>=30}>+ Resposta</button></div>
      {!draft.faq.length && <p className="sub-cell">Adicione perguntas ou palavras-chave que o bot reconheça sem precisar de !.</p>}
      {draft.faq.map(rule=><div className="auto-rule" key={rule.id}>
        <div className="auto-section-head"><label className="auto-toggle"><input type="checkbox" checked={rule.enabled} onChange={e=>faqUpdate(rule.id,{enabled:e.target.checked})}/>Ativa</label><button type="button" className="button button-ghost button-small" onClick={()=>setDraft(prev=>({...prev,faq:prev.faq.filter(item=>item.id!==rule.id)}))}>Excluir</button></div>
        <label htmlFor={'faq-key-'+rule.id}>Palavras-chave separadas por vírgula</label>
        <input id={'faq-key-'+rule.id} value={keywordDrafts[rule.id]??''} onChange={e=>setKeywordDrafts(prev=>({...prev,[rule.id]:e.target.value}))} placeholder="qual seu canal, onde assistir"/>
        <label htmlFor={'faq-text-'+rule.id}>Resposta</label>
        <textarea id={'faq-text-'+rule.id} value={rule.text} maxLength={3000} required={rule.enabled} rows={4} onChange={e=>faqUpdate(rule.id,{text:e.target.value})}/>
      </div>)}
    </section>
    <section className="panel auto-panel">
      <div className="auto-section-head"><h2>Avisos diários</h2><button type="button" className="button button-secondary button-small" disabled={draft.daily.length>=10} onClick={()=>setDraft(prev=>({...prev,daily:[...prev.daily,{id:crypto.randomUUID(),enabled:false,time:'18:00',text:''}]}))}>+ Aviso</button></div>
      <label htmlFor="auto-timezone">Fuso horário</label>
      <select id="auto-timezone" value={draft.timezone} onChange={e=>setDraft(prev=>({...prev,timezone:e.target.value}))}>{Object.entries(zones).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
      <p className="sub-cell">Os avisos só são enviados no horário se o servidor estiver online e o WhatsApp conectado. Não enviamos avisos antigos ao acordar.</p>
      {draft.daily.map(rule=><div className="auto-rule" key={rule.id}>
        <div className="auto-section-head"><label className="auto-toggle"><input type="checkbox" checked={rule.enabled} onChange={e=>scheduleUpdate(rule.id,{enabled:e.target.checked})}/>Ativo</label><button type="button" className="button button-ghost button-small" onClick={()=>setDraft(prev=>({...prev,daily:prev.daily.filter(item=>item.id!==rule.id)}))}>Excluir</button></div>
        <label htmlFor={'daily-time-'+rule.id}>Horário diário</label><input id={'daily-time-'+rule.id} type="time" required value={rule.time} onChange={e=>scheduleUpdate(rule.id,{time:e.target.value})}/>
        <label htmlFor={'daily-text-'+rule.id}>Mensagem</label><textarea id={'daily-text-'+rule.id} required={rule.enabled} value={rule.text} maxLength={3000} rows={4} onChange={e=>scheduleUpdate(rule.id,{text:e.target.value})}/>
      </div>)}
    </section>
    <button className="button button-primary" type="submit" disabled={saving}>{saving?'Salvando…':'Salvar automações'}</button>
  </form>;
}
function MessageField({label,message,onChange}:{label:string;message:Message;onChange:(message:Message)=>void}) {
  return <div className="auto-rule"><label className="auto-toggle"><input type="checkbox" checked={message.enabled} onChange={e=>onChange({...message,enabled:e.target.checked})}/>{label}</label>
    <textarea aria-label={label} value={message.text} maxLength={3000} required={message.enabled} rows={4} onChange={e=>onChange({...message,text:e.target.value})}/>
  </div>;
}
