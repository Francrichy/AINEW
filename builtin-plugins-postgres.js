const asyncRoute = handler => (req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);
const number = (value,label) => { const n=Number(String(value).replace(/,/g,'')); if(!Number.isFinite(n)) throw new Error(label+' si namba sahihi.'); return n; };
function arithmetic(expression){
 const input=String(expression||'').replace(/,/g,'').replace(/\^/g,'^');
 if(input.length>200||!/^[0-9+\-*/().\s^]+$/.test(input)) throw new Error('Mkato si sahihi.');
 let i=0;
 const ws=()=>{while(/\s/.test(input[i]||'')&&i<input.length)i++;};
 function primary(){ws();if(input[i]==='+'){i++;return primary();}if(input[i]==='-'){i++;return-primary();}if(input[i]==='('){i++;const v=add();ws();if(input[i++]!==')')throw new Error('Mabano hayajakamilika.');return v;}const m=input.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);if(!m)throw new Error('Mkato si sahihi.');i+=m[0].length;return Number(m[0]);}
 function power(){let a=primary();ws();if(input[i]==='^'){i++;a=Math.pow(a,power());}return a;}
 function mul(){let a=power();for(;;){ws();const op=input[i];if(op!=='*'&&op!=='/')return a;i++;const b=power();a=op==='*'?a*b:a/b;}}
 function add(){let a=mul();for(;;){ws();const op=input[i];if(op!=='+'&&op!=='-')return a;i++;const b=mul();a=op==='+'?a+b:a-b;}}
 const result=add();ws();if(i!==input.length||!Number.isFinite(result))throw new Error('Mkato si sahihi.');return result;
}
function schema(properties,required=[]){return{type:'object',properties,required,additionalProperties:false};}
const defs=[
 {plugin:'hali_ya_hewa',name:'weather',d:'Hali ya hewa ya sasa na utabiri wa siku 3 kwa mji',props:{city:{type:'string',description:'Jina la mji'}},required:['city']},
 {plugin:'kiwango_fedha',name:'exchange_rate',d:'Kiwango cha kubadilisha fedha',props:{from:{type:'string'},to:{type:'string'},amount:{type:'number'}}},
 {plugin:'habari',name:'news_sw',d:'Vichwa vya habari vya Kiswahili kutoka BBC Swahili au DW',props:{source:{type:'string',enum:['bbc','dw']}}},
 {plugin:'wikipedia',name:'wikipedia',d:'Tafuta na fupisha makala ya Wikipedia',props:{query:{type:'string'},lang:{type:'string',enum:['sw','en']}},required:['query']},
 {plugin:'hesabu',name:'calculator',d:'Kokotoa mkato wa hesabu (+ - * / ^ na mabano)',props:{expression:{type:'string'}},required:['expression']},
 {plugin:'biashara_zana',name:'vat_calc',d:'Kokotoa VAT kuongeza au kutoa',props:{amount:{type:'number'},mode:{type:'string',enum:['add','remove']}},required:['amount']},
 {plugin:'biashara_zana',name:'loan_calc',d:'Kokotoa malipo ya kila mwezi ya mkopo',props:{principal:{type:'number'},annual_rate_percent:{type:'number'},months:{type:'integer'}},required:['principal','annual_rate_percent','months']},
 {plugin:'saa_tarehe',name:'time_tz',d:'Saa na tarehe ya sasa Tanzania',props:{}},
];
export function createPostgresBuiltinPluginAdapter({db,plans=['free','kawaida','biashara','kampuni'],vatRate=0.18,env=process.env,fetchImpl=globalThis.fetch,now=()=>new Date(),logger=console}={}){
 if(!db?.query||typeof fetchImpl!=='function')throw new TypeError('PostgreSQL and fetch dependencies are required.');
 const descriptors=new Map();
 const toolList=defs.map(d=>({...d,w:false,schema:schema(d.props,d.required||[])}));
 const fx=env.FX_URL||'https://open.er-api.com/v6/latest',meteo=env.METEO_URL||'https://api.open-meteo.com/v1/forecast',geo=env.GEO_URL||'https://geocoding-api.open-meteo.com/v1/search';
 const feeds={bbc:env.NEWS_BBC||'https://feeds.bbci.co.uk/swahili/rss.xml',dw:env.NEWS_DW||'https://rss.dw.com/rdf/rss-sw-all'};
 const get=async url=>{const r=await fetchImpl(url,{headers:{'User-Agent':'Mlimani-AI/1.0 (https://www.mlimani.net)'},signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error('Huduma haipatikani (HTTP '+r.status+').');return r;};
 async function run(name,a={}){
  if(name==='calculator')return{expression:a.expression,result:arithmetic(a.expression)};
  if(name==='vat_calc'){const amount=number(a.amount,'kiasi');if(amount<0)throw new Error('Kiasi hakiwezi kuwa hasi.');if(a.mode==='remove'){const net=amount/(1+vatRate);return{gross:amount,net,vat:amount-net,rate:vatRate};}return{net:amount,vat:amount*vatRate,gross:amount*(1+vatRate),rate:vatRate};}
  if(name==='loan_calc'){const p=number(a.principal,'mkopo'),n=number(a.months,'miezi'),r=number(a.annual_rate_percent,'riba')/1200;if(p<=0||n<=0||n>600||r<0||r>1)throw new Error('Thamani za mkopo si sahihi.');const m=r===0?p/n:p*r/(1-Math.pow(1+r,-n));return{monthly_payment:m,total_paid:m*n,total_interest:m*n-p,months:n};}
  if(name==='time_tz')return{now:now().toLocaleString('sw-TZ',{timeZone:'Africa/Dar_es_Salaam',dateStyle:'full',timeStyle:'short'})};
  if(name==='exchange_rate'){const from=String(a.from||'USD').toUpperCase(),to=String(a.to||'TZS').toUpperCase();if(!/^[A-Z]{3}$/.test(from)||!/^[A-Z]{3}$/.test(to))throw new Error('Sarafu si sahihi.');const data=await(await get(fx+'/'+from)).json(),rate=data.rates?.[to];if(!rate)throw new Error('Kiwango hakipatikani.');const amount=a.amount===undefined?1:number(a.amount,'kiasi');return{from,to,rate,amount,result:amount*rate,updated:data.time_last_update_utc};}
  if(name==='weather'){const city=String(a.city||'').slice(0,60);if(!city)throw new Error('Weka jina la mji.');const g=(await(await get(geo+'?name='+encodeURIComponent(city)+'&count=1&language=en')).json()).results?.[0];if(!g)throw new Error('Mji haukupatikana.');const w=await(await get(meteo+'?latitude='+g.latitude+'&longitude='+g.longitude+'&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto&forecast_days=3')).json();return{place:[g.name,g.country].filter(Boolean).join(', '),current:w.current,daily:w.daily,note:'weather_code ni msimbo wa WMO'};}
  if(name==='news_sw'){const source=a.source==='dw'?'dw':'bbc',xml=await(await get(feeds[source])).text(),items=(xml.match(/<item[\s\S]*?<\/item>/g)||[]).slice(0,8).map(item=>{const tag=t=>{const m=item.match(new RegExp('<'+t+'[^>]*>([\\s\\S]*?)</'+t+'>'));return m?m[1].replace(/<!\[CDATA\[|\]\]>/g,'').replace(/<[^>]+>/g,'').trim():'';};return{title:tag('title'),link:tag('link'),date:tag('pubDate')||tag('dc:date')};});if(!items.length)throw new Error('Hakuna habari zilizopatikana.');return{source:source==='dw'?'DW Kiswahili':'BBC Swahili',items,note:'Toa vichwa na viungo tu, usinakili makala nzima.'};}
  if(name==='wikipedia'){const langs=a.lang==='en'?['en']:['sw','en'];for(const lang of langs){const base=env.WIKI_URL||'https://'+lang+'.wikipedia.org';const title=(await(await get(base+'/w/api.php?action=query&list=search&srsearch='+encodeURIComponent(String(a.query||'').slice(0,100))+'&format=json&srlimit=1')).json()).query?.search?.[0]?.title;if(!title)continue;const s=await(await get(base+'/api/rest_v1/page/summary/'+encodeURIComponent(title))).json();return{title:s.title,summary:s.extract,url:s.content_urls?.desktop?.page,lang};}throw new Error('Hakuna makala.');}
  throw new Error('Plugin haipo.');
 }
 return Object.freeze({
  async activeTools(user){if(!user||!plans.includes(user.plan))return{specs:[],notes:[]};const result=await db.query('SELECT plugin_id FROM plugin_prefs WHERE user_id=$1 AND enabled=1',[user.id]);const enabled=new Set(result.rows.map(r=>r.plugin_id));const active=toolList.filter(t=>enabled.has(t.plugin));descriptors.set(String(user.id),new Map(active.map(t=>[t.name,t])));return{specs:active.map(t=>({type:'function',function:{name:t.name,description:t.d,parameters:t.schema}})),notes:[]};},
  async getTool(user,name){return descriptors.get(String(user.id))?.get(name)||null;},
  async executeTool(userId,name,args){const t=descriptors.get(String(userId))?.get(name);if(!t)throw new Error('Plugin haijawashwa au haipatikani.');const access=await db.query('SELECT u.plan FROM users u JOIN plugin_prefs p ON p.user_id=u.id WHERE u.id=$1 AND p.plugin_id=$2 AND p.enabled=1',[userId,t.plugin]);if(!access.rows[0]||!plans.includes(access.rows[0].plan))throw new Error('Plugin imezimwa au haina ruhusa kwenye mpango huu.');return run(name,args);}
 });
}
