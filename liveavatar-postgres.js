import { randomUUID as defaultRandomUUID } from 'node:crypto';
import { consumeWalletCreditsInTransaction } from './db/billing-postgres.js';

const asyncRoute = handler => (req,res,next) => Promise.resolve(handler(req,res,next)).catch(next);
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export function registerPostgresLiveAvatarRoutes(app, {
  db, need, env=process.env, wallet, catalog, createContext, providerRequest,
  randomUUID=defaultRandomUUID, now=()=>Date.now(), logger=console,
}) {
  if (!db?.query || typeof need!=='function' || !wallet?.cashWalletBalance || !wallet?.walletAvailable || !wallet?.walletModeEnabled || !catalog || !createContext || !providerRequest) {
    throw new TypeError('PostgreSQL, auth, wallet and LiveAvatar provider dependencies are required.');
  }

  async function finish(userId, sessionId) {
    return db.transaction(async tx => {
      const found=await tx.query('SELECT * FROM live_talk_sessions WHERE session_id=$1 AND user_id=$2 FOR UPDATE',[sessionId,userId]);
      const row=found.rows[0];
      if (!row || ['closed','cancelled'].includes(row.status)) return {billedMinutes:number(row?.billed_minutes),status:row?.status||'missing'};
      let minutes=0;
      if (row.connected_at) {
        const endAt=Math.min(now(),number(row.expires_at));
        const elapsed=Math.max(0,endAt-number(row.connected_at));
        minutes=Math.min(Math.ceil(elapsed/60000),Math.max(1,Math.ceil(number(row.max_duration_seconds)/60)));
        if(minutes>0) {
          const service=row.billing_mode==='cash'?'cash':'live_talk';
          const price=minutes*(row.billing_mode==='cash'?number(row.unit_price_tzs):1);
          await consumeWalletCreditsInTransaction(tx,userId,service,price,'Live Talk ('+minutes+' dakika)');
        }
      }
      const status=row.connected_at?'closed':'cancelled';
      await tx.query('UPDATE live_talk_sessions SET status=$1,billed_minutes=$2,ended_at=$3 WHERE session_id=$4 AND user_id=$5',[status,minutes,now(),sessionId,userId]);
      return {billedMinutes:minutes,status};
    });
  }

  app.post('/api/liveavatar/connected',need,asyncRoute(async(req,res)=>{
    const id=String(req.body?.billingSessionId||'');
    if(!/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({error:'Kikao cha Live Talk si sahihi.'});
    const stamp=now();
    const result=await db.query("UPDATE live_talk_sessions SET status='active',connected_at=COALESCE(connected_at,$1) WHERE session_id=$2 AND user_id=$3 AND status='pending' AND expires_at>$1 RETURNING session_id",[stamp,id,req.user.id]);
    if(!result.rows.length) {
      const existing=await db.query('SELECT status FROM live_talk_sessions WHERE session_id=$1 AND user_id=$2',[id,req.user.id]);
      return existing.rows[0]?.status==='active'?res.json({ok:true}):res.status(404).json({error:'Kikao hakipatikani au muda wake umeisha.'});
    }
    return res.json({ok:true});
  }));

  app.post('/api/liveavatar/end',need,asyncRoute(async(req,res)=>{
    const id=String(req.body?.billingSessionId||'');
    if(!/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({error:'Kikao cha Live Talk si sahihi.'});
    try {
      const result=await finish(req.user.id,id);
      const session=await db.query('SELECT billing_mode,unit_price_tzs FROM live_talk_sessions WHERE session_id=$1 AND user_id=$2',[id,req.user.id]);
      const mode=session.rows[0]?.billing_mode;
      const price=number(session.rows[0]?.unit_price_tzs);
      const remainingMinutes=mode==='cash'&&price>0?Math.floor(await wallet.cashWalletBalance(req.user.id)/price):await wallet.walletAvailable(req.user.id,'live_talk');
      return res.json({ok:true,...result,remainingMinutes,walletBalanceTzs:await wallet.cashWalletBalance(req.user.id)});
    } catch(error) {
      logger.error('PostgreSQL Live Talk billing:',error.message);
      return res.status(error.code==='INSUFFICIENT_WALLET'?402:500).json({error:error.message||'Imeshindikana kufunga kikao cha Live Talk.'});
    }
  }));

  app.get('/api/liveavatar/catalog',need,asyncRoute(async(_req,res)=>{
    try { return res.json({connected:true,...await catalog()}); }
    catch(error){return res.status(502).json({connected:false,error:error.message});}
  }));

  app.post('/api/liveavatar/session-token',need,asyncRoute(async(req,res)=>{
    try {
      const requestedCharacter=['Ethan','Ngina'].includes(req.body?.character)?req.body.character:null;
      const language=['sw','en'].includes(req.body?.language)?req.body.language:'sw';
      const available=await catalog();
      const requestedAvatarId=String(req.body?.avatarId||'').trim();
      let character=requestedCharacter||'Mlimani Presenter',avatarId=null,selectedAvatar=null,production=true;
      if(requestedCharacter) {
        const configured=env['LIVEAVATAR_'+requestedCharacter.toUpperCase()+'_AVATAR_ID']||'';
        if(!configured) return res.status(503).json({error:'Avatar halisi ya '+requestedCharacter+' bado haijaunganishwa. Admin ataunganisha avatar yake maalumu kabla ya Live Talk kuwashwa.'});
        avatarId=String(configured);
        selectedAvatar=available.avatars.find(a=>String(a.id)===avatarId&&['READY','ACTIVE'].includes(String(a.status).toUpperCase()));
        if(!selectedAvatar) return res.status(503).json({error:'Avatar halisi ya Mlimani ('+requestedCharacter+') bado haiko tayari kwenye LiveAvatar.'});
      } else {
        if(!requestedAvatarId) return res.status(400).json({error:'Chagua avatar kutoka kwenye maktaba ya Live Talk.'});
        selectedAvatar=available.avatars.find(a=>String(a.id)===requestedAvatarId&&['READY','ACTIVE'].includes(String(a.status).toUpperCase()));
        if(!selectedAvatar) return res.status(400).json({error:'Avatar uliyochagua haipatikani au haiko tayari kwenye akaunti hii.'});
        avatarId=String(selectedAvatar.id);character=String(selectedAvatar.name||'Mlimani Presenter').slice(0,70);
      }
      let maxSessionDuration=production?180:60;
      const legacyMinutes=await wallet.walletAvailable(req.user.id,'live_talk');
      const legacyLive=await wallet.walletModeEnabled(req.user.id,'live_talk')&&legacyMinutes>=1;
      const priceResult=await db.query("SELECT customer_price FROM admin_pricing WHERE config_key='live_talk_minute_tzs'");
      const liveMinutePrice=number(priceResult.rows[0]?.customer_price);
      const cashBalance=await wallet.cashWalletBalance(req.user.id);
      const cashLive=production&&!legacyLive&&liveMinutePrice>0&&cashBalance>=liveMinutePrice;
      const billLiveTalk=production&&(legacyLive||cashLive);
      if(production&&!legacyLive&&liveMinutePrice<=0) return res.status(503).json({error:'Bei ya Live Talk bado haijawekwa na Admin.'});
      if(production&&!legacyLive&&!cashLive) return res.status(402).json({error:'Salio la Wallet halitoshi kuanza Live Talk. Ongeza salio kuendelea.'});
      if(billLiveTalk) {
        const availableMinutes=cashLive?Math.floor(cashBalance/liveMinutePrice):Math.floor(legacyMinutes);
        const active=await db.query("SELECT 1 FROM live_talk_sessions WHERE user_id=$1 AND status IN ('pending','active') AND expires_at>$2 LIMIT 1",[req.user.id,now()]);
        if(active.rows.length) return res.status(409).json({error:'Una kikao cha Live Talk kinachoendelea. Maliza kwanza kabla ya kuanza kingine.'});
        maxSessionDuration=Math.min(180,availableMinutes*60);
      }
      const gender=String(selectedAvatar?.gender||'').toLowerCase();
      const voiceGender=requestedCharacter?(requestedCharacter==='Ethan'?'male':'female'):(['male','man'].includes(gender)?'male':['female','woman'].includes(gender)?'female':'');
      const voiceLanguage=v=>{const value=v?.language;if(typeof value==='string')return value.toLowerCase().trim();if(value&&typeof value==='object')return String(value.code||value.name||value.language||'').toLowerCase().trim();return '';};
      const voiceCandidates=available.voices.filter(v=>{const value=voiceLanguage(v);return language==='sw'?(value==='sw'||value.startsWith('sw-')||value.includes('swahili')):(value==='en'||value.startsWith('en-')||value.includes('english'));});
      const multilingual=available.voices.filter(v=>voiceLanguage(v).includes('multilingual'));
      const preferred=voiceCandidates.length?voiceCandidates:(language==='sw'?multilingual:[]);
      const voice=(voiceGender?preferred.find(v=>String(v.gender||'').toLowerCase()===voiceGender):null)||preferred[0];
      const voiceFallback=language==='sw'&&!voiceCandidates.length&&Boolean(voice?.id);
      if(!voice?.id) throw new Error(language==='sw'?'Hakuna sauti ya Kiswahili au sauti ya lugha nyingi inayopatikana kwenye akaunti hii ya LiveAvatar. Admin ahakikishe voice inayounga mkono Kiswahili imeongezwa.':'Hakuna sauti ya English inayopatikana kwenye akaunti hii ya LiveAvatar.');
      const contextId=await createContext(requestedCharacter||'Mlimani Presenter',language);
      const result=await providerRequest('/v1/sessions/token',{method:'POST',body:JSON.stringify({mode:'FULL',is_sandbox:!production,avatar_id:avatarId,avatar_persona:{voice_id:voice.id,context_id:contextId,language},interactivity_type:'CONVERSATIONAL',video_settings:{quality:'high',encoding:'H264'},max_session_duration:maxSessionDuration})});
      if(!result?.data?.session_token) throw new Error('LiveAvatar haikurudisha session token.');
      let billingSessionId=null;
      if(billLiveTalk) {
        billingSessionId=randomUUID();const started=now();
        await db.query("INSERT INTO live_talk_sessions(session_id,user_id,started_at,expires_at,max_duration_seconds,status,billing_mode,unit_price_tzs) VALUES($1,$2,$3,$4,$5,'pending',$6,$7)",[billingSessionId,req.user.id,started,started+maxSessionDuration*1000,maxSessionDuration,cashLive?'cash':'legacy',cashLive?liveMinutePrice:0]);
      }
      return res.json({sessionToken:result.data.session_token,sessionId:result.data.session_id||null,character,avatarId,avatarName:selectedAvatar?.name||character,voiceName:voice.name||voice.id,language,voiceFallback,voiceNotice:voiceFallback?'Sauti maalum ya Kiswahili haikupatikana; mfumo umetumia sauti ya lugha nyingi. Tafadhali hakiki matamshi kabla ya kuitumia kwa wateja.':null,sandbox:!production,maxSessionDuration,billingSessionId});
    } catch(error) {
      logger.error('PostgreSQL LiveAvatar session token error:',error.message);
      return res.status(502).json({error:error.message||'Imeshindikana kuanzisha LiveAvatar.'});
    }
  }));

  return app;
}
