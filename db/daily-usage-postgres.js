function eatDate(now=Date.now()){return new Date(now+3*3600e3).toISOString().slice(0,10);}
export async function getDailyUsage(db,key,now=Date.now()){
 const result=await db.query('SELECT n FROM daily WHERE k=$1 AND d=$2',[String(key),eatDate(now)]);
 return Number(result.rows[0]?.n||0);
}
export async function incrementDailyUsage(db,key,by=1,now=Date.now()){
 const amount=Number(by);
 if(!Number.isInteger(amount)||amount===0)throw new TypeError('Daily usage increment must be a non-zero integer.');
 const result=await db.query(
  'INSERT INTO daily(k,d,n) VALUES($1,$2,$3) ON CONFLICT(k,d) DO UPDATE SET n=daily.n+EXCLUDED.n RETURNING n',
  [String(key),eatDate(now),amount],
 );
 return Number(result.rows[0]?.n||0);
}
export async function getDailyUsageSnapshot(db,keys,now=Date.now()){
 const date=eatDate(now),unique=[...new Set(keys.map(String))];
 if(!unique.length)return{};
 const result=await db.query('SELECT k,n FROM daily WHERE d=$1 AND k=ANY($2::text[])',[date,unique]);
 return Object.fromEntries(unique.map(key=>[key,Number(result.rows.find(row=>row.k===key)?.n||0)]));
}
