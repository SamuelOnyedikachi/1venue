const crypto=require('node:crypto');
const db=require('../../../db');
const data=require('./billing-data');
const config=require('../../config');
const store=require('../../rooms/store');
const {cleanup,roomClient}=require('../../livekit/cleanup');
const {fail}=require('./rules');
const ownerId=crypto.randomUUID();
let busy=false;
let lastMediaSweep=0;
let mediaBusy=false,stopping=false;
async function start({user,code,name,hostName}) {
  return data.open({userId:user?.id ?? null,code,name,hostName,ownerId});
}
async function check(meeting) {
  if(!meeting?.billingId)return null;
  const live=store.getMeeting(meeting.code);
  const force=!!(live&&String(live.billingId)===String(meeting.billingId));
  // A room live in this process is always joinable: take over a stale owner or
  // reopen a leftover closing/manual-stop row instead of 409/410.
  const ensured=await data.ensureLive(meeting,{ownerId,force});
  if(!ensured||ensured.state!=='active') {
    await require('../../rooms/lifecycle').endMeeting(meeting.code,ensured?.end_reason||'credits-exhausted',{trigger:'billing-check',billingState:ensured&&ensured.state});
    throw fail(410,'This meeting has ended because its credits ran out or it was closed');
  }
  let row;
  try { row=await data.settle(meeting.billingId,{ownerId}); }
  catch(e) {
    console.warn('[billing] settle', meeting.code, e.message);
    row=ensured;
  }
  if(!row||row.state!=='active') {
    await require('../../rooms/lifecycle').endMeeting(meeting.code,row?.end_reason||'credits-exhausted',{trigger:'billing-check',billingState:row&&row.state});
    throw fail(410,'This meeting has ended because its credits ran out or it was closed');
  }
  return row;
}
/**
 * Ending a meeting always closes its billing, whichever process owns the row (force), so a
 * second container can't keep billing a meeting the host ended. Retried, then closed without
 * an owner check as a last resort; billing.tick also closes any row whose history is ended.
 */
async function end(meeting,reason,now=Date.now()) {
  if(!meeting.billingId)return;
  let lastErr;
  for(let attempt=0;attempt<3;attempt++){
    try { return await data.settle(meeting.billingId,{now,endReason:reason,ownerId,force:true}); }
    catch(e) { lastErr=e; await new Promise(r=>setTimeout(r,50*(attempt+1))); }
  }
  console.warn('[billing] end', meeting.code, lastErr&&lastErr.message);
  try { return await data.closeEnded(meeting.billingId,{now,endedMs:now,reason}); }
  catch(e) { console.warn('[billing] end fallback', meeting.code, e.message); return null; }
}
/** Whether anyone is in this room right now: a WebSocket client here, or LiveKit / in-memory presence. */
async function observe(meeting,now=Date.now()) {
  let ws=false;
  for(const [pid,p] of meeting.participants||[]) if(p&&p.status==='ACTIVE'&&store.getClient(pid)){ws=true;break;}
  let counts={publishers:1,viewers:0,present:false};
  try { counts=await require('./media-counts').countsFor(meeting); } catch(e){ console.warn('[billing] counts', e.message); }
  meeting._counts=counts; meeting._present=ws||!!counts.present; meeting._presenceAt=now;
  return meeting._present;
}
/** Every process stamps last_seen_ms for rooms it sees people in, so the billing owner (maybe another container) bills them. */
async function refreshPresence(now=Date.now()) {
  const every=config.RESTART.presenceWriteMs;
  for(const [,meeting] of store.allMeetings()) {
    if(!meeting||!meeting.billingId)continue;
    if(meeting._presenceAt&&now-meeting._presenceAt<every)continue;
    try { if(await observe(meeting,now)) await data.markPresent(meeting.billingId,now); }
    catch(e){ console.warn('[billing] presence', meeting.code, e.message); }
  }
}
let lastGhostSweep=0;
/**
 * Drop local copies of meetings that were really ended elsewhere (host/admin/inactivity/credits on
 * another container). Restart-only closes (restart-lost/expired, manual-stop) are left to cleanupTick,
 * which reopens them if people are still here.
 */
async function sweepEndedCopies(now=Date.now()) {
  if(now-lastGhostSweep<2000)return; lastGhostSweep=now;
  const local=[...store.allMeetings()].filter(([,m])=>m&&m.historyId!=null);
  if(!local.length)return;
  const ids=local.map(([,m])=>Number(m.historyId));
  const rows=(await db.q('SELECT h.id, h.ended_at, s.state, s.end_reason FROM meeting_history h LEFT JOIN credit_billing_sessions s ON s.history_id=h.id WHERE h.id = ANY($1::int[])',[ids])).rows;
  const byId=new Map(rows.map(r=>[Number(r.id),r]));
  for(const [code,m] of local) {
    const r=byId.get(Number(m.historyId));
    if(!r||!r.ended_at)continue;
    if(r.state&&r.state!=='active'&&data.RESTARTISH.has(r.end_reason))continue;
    if(r.state==='active')continue; // tick closes it first (closeEnded), then ends the copy
    console.log(`[billing] ${code} ended on another server; closing the local copy`);
    await require('../../rooms/lifecycle').endMeeting(code,r.end_reason||'history-ended',{trigger:'ended-on-another-server'}).catch(e=>console.warn('[billing] end copy',code,e.message));
  }
}
async function closeMedia(row,now=Date.now(),client) {
  try {await cleanup(row,client);await data.markCleaned(row.id,now);}
  catch(e){await data.queueCleanup(row.id,now);throw e;}
}
async function sweepRetired(client=roomClient(),now=Date.now()) {
  if(!client)return;
  const rooms=await client.listRooms();
  const bases=[...new Set(rooms.map(room=>room.name.replace(/-bo-\d+$/,'')).filter(name=>/^b-[a-f0-9]{32}$/.test(name)))];
  if(!bases.length)return;
  const retired=(await db.q("SELECT * FROM credit_billing_sessions WHERE media_room = ANY($1::text[]) AND state<>'active'",[bases])).rows;
  for(const row of retired) {
    // A row that is closing/closed while its room is still live in this process is cleanupTick's call
    // (it reopens billing if people are there, or ends the room first). Never pull the media out from under a live room.
    const liveHere=store.getMeeting(row.code);
    if(liveHere&&String(liveHere.billingId)===String(row.id)){
      console.warn(`[meeting-end] media-sweep-skipped code=${row.code} billingId=${row.id} state=${row.state} endReason=${row.end_reason} why="room is still live in this process"`);
      continue;
    }
    const observed=rooms.map(room=>room.name).filter(name=>name===row.media_room||name.startsWith(row.media_room+'-bo-'));
    const recorded=typeof row.media_rooms==='string'?JSON.parse(row.media_rooms):row.media_rooms;
    try {await closeMedia({...row,media_issued:true,media_rooms:[...new Set([...recorded,...observed])]},now,client);}
    catch(e){console.warn('[billing] retired media cleanup',row.id,e.message);}
  }
}
async function recoverSession(row,now=Date.now()) {
  const mine=row.owner_id===ownerId;
  if(!mine){
    const worker=(await db.q('SELECT * FROM credit_billing_workers WHERE id=$1',[row.owner_id])).rows[0];
    if(worker&&!worker.stopped&&now-Number(worker.heartbeat_ms)<15000)return;
    // Wait the adopt grace after the previous worker went quiet so a rolling deploy
    // can snapshot / restore before we declare the session lost.
    const deadSince=Number(worker?.heartbeat_ms||0);
    if(now-deadSince<config.RESTART.adoptGraceMs)return;
  }
  const snapshot=(await db.q('SELECT created_at FROM meeting_snapshots WHERE history_id=$1',[row.history_id])).rows[0];
  if(snapshot) {
    const cutoff=new Date(snapshot.created_at).getTime()+config.RESTART.restoreMaxMs;
    if(now>=cutoff) {
      await data.skipDowntime(row.id,{now:cutoff});
      const latest=await data.get(row.id);
      await data.settle(row.id,{now:Number(latest?.accounted_ms||cutoff),endReason:'restart-expired'});
      return;
    }
  }
  const meeting=await require('../../rooms/snapshot').getOrRestoreMeeting(row.code);
  if(meeting&&String(meeting.billingId)===String(row.id)){
    // Bill the handover gap while people were seen (last_seen_ms), skip only true downtime.
    if(await data.claim(row.id,ownerId))await data.catchUp(row.id,{ownerId});
    return;
  }
  await data.closeLost(row.id,row.owner_id,now,{force:true});
}
async function tick(now=Date.now()) {
  if(busy||stopping)return;busy=true;
  try {
    await data.heartbeat(ownerId,false,now);
    await refreshPresence(now).catch(e=>console.warn('[billing] presence',e.message));
    const rows=(await db.q("SELECT s.*,w.balance_units,h.ended_at AS history_ended_at FROM credit_billing_sessions s LEFT JOIN credit_wallets w ON w.user_id=s.user_id LEFT JOIN meeting_history h ON h.id=s.history_id WHERE s.state='active'")).rows;
    for(let row of rows) {
      try {
        if(row.history_ended_at) {
          // Persisted end wins over any in-memory copy or owner: close billing at the end time.
          const closed=await data.closeEnded(row.id,{now});
          const local=store.getMeeting(row.code);
          if(local&&String(local.billingId)===String(row.id))await require('../../rooms/lifecycle').endMeeting(row.code,closed?.end_reason||'history-ended',{trigger:'billing-tick:history-ended'});
          continue;
        }
        if(Number(row.deferred||0))continue; // paid-entry usage meters bill this meeting instead
        if(row.owner_id!==ownerId) {await recoverSession(row,now);row=await data.get(row.id);if(!row||row.owner_id!==ownerId||row.state!=='active')continue;}
        const meeting=store.getMeeting(row.code);
        if(!meeting||String(meeting.billingId)!==String(row.id)) {
          await recoverSession(row,now);
          continue;
        }
        const balanceUnits=Number(row.balance_units??0);
        let counts=meeting._counts||{publishers:1,viewers:0};
        const due=row.user_id==null ? now>=Number(row.free_until_ms||row.started_ms) : now>=Number(row.free_until_ms||row.started_ms) && now-Number(row.accounted_ms)>=Math.min(5000,Number(row.balance_units??0));
        if(due){
          let fresh=meeting._counts&&now-(meeting._presenceAt||0)<config.RESTART.presenceWriteMs?meeting._counts:null;
          if(!fresh){ await observe(meeting,now); fresh=meeting._counts; }
          counts=fresh;
          if(meeting._present) await data.markPresent(row.id,now);
          row=await data.settle(row.id,{now,ownerId,force:true,publishers:counts.publishers,viewers:counts.viewers});
        }
        if(row.state!=='active')await require('../../rooms/lifecycle').endMeeting(row.code,row.end_reason,{trigger:'billing-tick',userId:row.user_id,chargedUnits:row.charged_units});
        else warnLowCredit(meeting,row,balanceUnits,counts,now);
      } catch(e) {console.warn('[billing] reconcile',row.id,e.message);}
    }
    await sweepEndedCopies(now).catch(e=>console.warn('[billing] ended copies',e.message));
    cleanupTick(now).catch(e=>console.warn('[billing] cleanup job',e.message));
  } finally {busy=false;}
}
const LOW_CREDIT_STEPS=[1,2,5]; // minutes left; each is announced once per room (again if credits are topped up and run down again)
/**
 * Tell everyone in the room, before the cut-off, that the host's credits (plus any free time left) are
 * about to run out. The meeting still ends at zero, but never without this warning first.
 */
function warnLowCredit(meeting,row,balanceUnits,counts,now=Date.now()) {
  try {
    const rates=require('./rates');
    const freeUntil=Number(row.free_until_ms||row.started_ms);
    const perMin=Math.max(1,rates.unitsForElapsed(60000,(counts||{}).publishers??1,(counts||{}).viewers??0));
    const left=Math.max(0,(freeUntil-now)/60000)+Math.max(0,balanceUnits)/perMin;
    const step=LOW_CREDIT_STEPS.find(m=>left<=m);
    if(step===undefined){ if(left>LOW_CREDIT_STEPS[LOW_CREDIT_STEPS.length-1]+1)delete meeting._lowCreditStep; return; }
    if(meeting._lowCreditStep!==undefined&&step>=meeting._lowCreditStep)return;
    meeting._lowCreditStep=step;
    const msg={type:'credits-low',minutesLeft:Math.round(left*10)/10,endsAtMs:Math.round(now+left*60000),balanceCredits:balanceUnits/require('./rules').UNITS_PER_CREDIT,inFreePeriod:now<freeUntil,hostSignedIn:row.user_id!=null};
    store.broadcast(meeting.code,msg);
    console.warn(`[meeting-end] warning code=${meeting.code} reason=credits-low minutesLeft=${msg.minutesLeft} balanceCredits=${msg.balanceCredits} billingId=${row.id} userId=${row.user_id}`);
  } catch(e){ console.warn('[billing] low-credit warning',e.message); }
}
async function cleanupTick(now=Date.now()) {
  if(mediaBusy||stopping)return;mediaBusy=true;
  try {
    for(const row of await data.pendingCleanup(now)) {
      try {
        const meeting=store.getMeeting(row.code);
        if(meeting&&String(meeting.billingId)===String(row.id)){
          if(data.RESTARTISH.has(row.end_reason)){
            // Leftover restart/manual-stop close while the room is still live here. If people are in it,
            // reopen billing (it used to stay closed and the room ran unbilled); an empty copy is left alone.
            if(meeting._present){
              const reopened=await data.ensureLive(meeting,{ownerId,now,force:true});
              if(reopened?.state==='active')console.log(`[billing] reopened ${row.code} (${row.end_reason}): people are still in the room`);
            }
            continue;
          }
          // A real end (host, admin, credits, inactivity, ...) is final: end the copy here too.
          await require('../../rooms/lifecycle').endMeeting(row.code,row.end_reason||'history-ended',{trigger:'billing-cleanup'});
          if(store.getMeeting(row.code))continue;
        }
        await closeMedia(row,now);
      } catch(e){console.warn('[billing] media cleanup',row.id,e.message);}
    }
    if(now-lastMediaSweep>=5000){
      lastMediaSweep=now;
      try{await sweepRetired(undefined,now);}catch(e){console.warn('[billing] media sweep',e.message);}
    }
  } finally {mediaBusy=false;}
}
async function recover(){await tick();}
/**
 * Graceful shutdown (SIGTERM): flush billing for rooms this process owns up to now, record presence,
 * then mark the worker stopped (heartbeat_ms = shutdown time). Meetings are NOT ended; the next
 * process adopts them and bills from here.
 */
async function flush(now=Date.now()) {
  let n=0;
  for(const [,meeting] of store.allMeetings()) {
    if(!meeting||!meeting.billingId)continue;
    try {
      const row=await data.get(meeting.billingId);
      if(!row||row.state!=='active'||String(row.owner_id)!==String(ownerId)||Number(row.deferred||0))continue;
      const fresh=meeting._presenceAt&&now-meeting._presenceAt<2*config.RESTART.presenceWriteMs;
      if(fresh?meeting._present:await observe(meeting,now)) await data.markPresent(row.id,now);
      const counts=meeting._counts||{};
      await data.settle(row.id,{now,ownerId,publishers:counts.publishers,viewers:counts.viewers,skipAutoTopup:true});
      n++;
    } catch(e){ console.warn('[billing] flush', meeting.code, e.message); }
  }
  return n;
}
async function stop(){
  stopping=true;for(let i=0;busy&&i<100;i++)await new Promise(r=>setTimeout(r,20));
  try { const n=await flush(); if(n)console.log(`[billing] flushed ${n} session(s) before shutdown`); }
  catch(e){ console.warn('[billing] flush', e.message); }
  await data.heartbeat(ownerId,true);
}
module.exports={warnLowCredit,cleanupTick,sweepRetired,start,check,end,tick,recover,stop,flush,observe,refreshPresence,sweepEndedCopies,closeMedia,recoverSession,ownerId};
