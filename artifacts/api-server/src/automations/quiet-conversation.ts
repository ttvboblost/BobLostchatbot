/** A later human message cancels a spontaneous reply; no chatter replay after restart. */
export class QuietConversation {
  private pending=new Map<string,{timer:ReturnType<typeof setTimeout>}>();
  constructor(private delayMs=25_000){}
  cancel(group:string){
    const current=this.pending.get(group);
    if(current)clearTimeout(current.timer);
    this.pending.delete(group);
  }
  schedule(group:string,reply:(stillQuiet:()=>boolean)=>Promise<void>,onError:(err:unknown)=>void){
    this.cancel(group);
    if(this.pending.size>=500)return;
    const entry={timer:setTimeout(async()=>{
      const stillQuiet=()=>this.pending.get(group)===entry;
      try{if(stillQuiet())await reply(stillQuiet);}catch(err){onError(err);}
      finally{if(stillQuiet())this.pending.delete(group);}
    },this.delayMs)};
    entry.timer.unref?.();
    this.pending.set(group,entry);
  }
}
