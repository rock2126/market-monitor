import type {Tick} from './model';

const windowMs=30000;
const retentionMs=7*86400000;
export class TickReplay {
 private sql:SqlStorage;
 private capturingUntil=0;
 constructor(sql:SqlStorage){
  this.sql=sql;
  sql.exec('CREATE TABLE IF NOT EXISTS replay_windows(id TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS replay_quotes(seq INTEGER PRIMARY KEY, window_id TEXT NOT NULL REFERENCES replay_windows(id) ON DELETE CASCADE,source TEXT NOT NULL,bid REAL NOT NULL,ask REAL NOT NULL,time INTEGER NOT NULL,received INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS replay_page ON replay_quotes(window_id,seq)');
  this.capturingUntil=Number(sql.exec('SELECT MAX(at) AS at FROM replay_windows').one().at)+windowMs;
 }
 start(id:string,at:number,history:Tick[]){
  if(this.sql.exec('SELECT id FROM replay_windows WHERE id=?',id).toArray().length)return;
  this.sql.exec('DELETE FROM replay_windows WHERE at<?',Date.now()-retentionMs);
  this.sql.exec('INSERT INTO replay_windows VALUES(?,?)',id,at);
  this.write(id,at,history);
  this.capturingUntil=Math.max(this.capturingUntil,at+windowMs);
 }
 private write(id:string,at:number,ticks:Tick[]){
  for(const t of ticks)if(Math.abs(t.received-at)<=windowMs){
   this.sql.exec('INSERT INTO replay_quotes(window_id,source,bid,ask,time,received) VALUES(?,?,?,?,?,?)',id,t.source,t.bid,t.ask,t.time,t.received);
  }
 }
 append(ticks:Tick[]){
  if(!ticks.length||ticks.every(t=>t.received>this.capturingUntil))return;
  const earliest=Math.min(...ticks.map(t=>t.received));
  for(const w of this.sql.exec<{id:string;at:number}>('SELECT id,at FROM replay_windows WHERE at>=?',earliest-windowMs))this.write(w.id,w.at,ticks);
 }
 page(id:string,cursor:number){
  const w=this.sql.exec<{at:number}>('SELECT at FROM replay_windows WHERE id=? AND at>=?',id,Date.now()-retentionMs).toArray()[0];
  if(!w)return Response.json({error:'该事件没有已保存的 Tick 回放'},{status:404});
  const rows=this.sql.exec<{seq:number;source:string;bid:number;ask:number;time:number;received:number}>('SELECT seq,source,bid,ask,time,received FROM replay_quotes WHERE window_id=? AND seq>? ORDER BY seq LIMIT 201',id,cursor).toArray();
  const more=rows.length>200;if(more)rows.pop();
  const sources=this.sql.exec(`SELECT source,SUM(received<=?) AS beforeTicks,SUM(received>?) AS afterTicks,
   MAX(CASE WHEN received<=? THEN received END) AS lastBefore,MIN(CASE WHEN received>? THEN received END) AS firstAfter
   FROM replay_quotes WHERE window_id=? GROUP BY source ORDER BY source`,w.at,w.at,w.at,w.at,id).toArray();
  return Response.json({at:w.at,sources,windowSeconds:30,recording:Date.now()<w.at+windowMs,rows,next:more?rows.at(-1)!.seq:null});
 }
}
