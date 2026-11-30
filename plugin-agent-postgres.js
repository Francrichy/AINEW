export function createPostgresPluginAgentAdapter(adapters=[]){
 const list=adapters.filter(Boolean),owners=new Map();
 if(!list.length)throw new TypeError('At least one PostgreSQL plugin adapter is required.');
 return Object.freeze({
  async activeTools(user){
   const specs=[],notes=[],byName=new Map();
   for(const adapter of list){
    const load=typeof adapter.activeTools==='function'?adapter.activeTools:adapter.toolsForUser;
    if(typeof load!=='function')continue;
    const result=await load.call(adapter,user);
    for(const spec of result.specs||[]){
     const name=spec?.function?.name;
     if(!name||byName.has(name))continue;
     byName.set(name,adapter);specs.push(spec);
    }
    for(const note of result.notes||[])if(note&&!notes.includes(note))notes.push(note);
   }
   owners.set(String(user.id),byName);
   return{specs,notes};
  },
  async getTool(user,name){
   const adapter=owners.get(String(user.id))?.get(name);
   if(!adapter||typeof adapter.getTool!=='function')return null;
   return adapter.getTool(user,name);
  },
  async executeTool(userId,name,args,options={approved:false}){
   const adapter=owners.get(String(userId))?.get(name);
   if(!adapter||typeof adapter.executeTool!=='function')throw new Error('Plugin haipo au muunganisho haujaidhinishwa.');
   return adapter.executeTool(userId,name,args,options);
  },
 });
}
