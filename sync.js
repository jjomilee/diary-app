'use strict';
/* 다이어리 — 기기 동기화 (선택 기능). 켜지 않으면 이 파일은 외부로 아무것도 보내지 않습니다.

   원칙
   1. 필기는 언제나 기기(IndexedDB)에 먼저 저장한다. 서버는 기기끼리 맞추는 데만 쓴다.
   2. 기기의 시계를 믿지 않는다. 페이지마다 마지막으로 맞춘 판(rev)과 그때의 획 지문(h)을 기억해 두고,
      두 기기에서 따로 고쳤으면 획 단위로 합친다. 한쪽 필기를 통째로 덮어쓰지 않는다.
   3. 페이지가 기기에 없다는 것만으로 서버에서 지우지 않는다. 사용자가 직접 지운 것(gone)만 지운다.

   서버 구조  users/{uid}/pages/{페이지 id} : m 페이지 정보(JSON), rev 판 번호, n 필기 조각 수, at 서버 시각, del 삭제됨
              users/{uid}/ink/{페이지 id}_{번호} : rev, s 필기 조각(JSON 문자열의 일부) */
const FIREBASE = {
  apiKey: 'AIzaSyCkg6BIlAuJYnlUSgHJBj0nYIkhw6DR5pM',
  authDomain: 'my-diary-f6375.firebaseapp.com',
  projectId: 'my-diary-f6375',
  storageBucket: 'my-diary-f6375.firebasestorage.app',
  messagingSenderId: '262938256763',
  appId: '1:262938256763:web:087301db12e615bd4249de'
};
const DiarySync = (() => {
  const CHUNK=900000, BIG=9000000, WAIT=3000, MAXWAIT=15000;
  let F=null, auth=null, fs=null, user=null, leader=false, unlisten=null, ready=false, sdb=null;
  let inbox=new Map(), maxAt=0, running=false, again=false, timer=0, firstPoke=0, fails=0, retryT=0, big=new Set(), gen=0;
  let state='off', okAt=0, errText='';

  /* ---------- 작은 도구 ---------- */
  const stable=o=>JSON.stringify(o,Object.keys(o).sort().concat('to','side','n'));
  const metaOf=p=>stable(p);
  const sansAt=m=>{ const o={...m}; delete o.at; delete o.updated; return stable(o); };
  function hash(s){ let a=0xdeadbeef,b=0x41c6ce57; for(let i=0;i<s.length;i++){ const c=s.charCodeAt(i); a=Math.imul(a^c,2654435761); b=Math.imul(b^c,1597334677); } a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909); b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909); return 4294967296*(2097151&b)+(a>>>0); }
  // 저장하거나 불러오는 사이 항목 순서가 달라져도 같은 획은 같은 지문이 되게 한다
  const deco=i=>['b','u','s','al','ff','bg','bw'].filter(k=>i[k]).map(k=>[k,i[k]]); // 글자 꾸밈. 꾸미지 않은 글자의 지문은 예전과 같다
  const fp=i=>hash(i.t==='text'?JSON.stringify(['text',i.c,i.w,i.x,i.y,i.m,i.text,...deco(i)]):JSON.stringify([i.t,i.c,i.w,i.p]));
  const limit=(p,ms)=>new Promise((ok,no)=>{ const t=setTimeout(()=>no(Object.assign(new Error('timeout'),{code:'unavailable'})),ms); p.then(v=>{ clearTimeout(t); ok(v); },e=>{ clearTimeout(t); no(e); }); });
  async function each(list,n,f){ let i=0, err=null; await Promise.all(Array.from({length:Math.min(n,list.length)},async()=>{ while(i<list.length&&!err){ const x=list[i++]; try{ await f(x); }catch(e){ err=err||e; } } })); if(err) throw err; }

  /* ---------- 맞춘 기록 (필기와 다른 DB를 써서 기존 저장소의 구조를 바꾸지 않는다) ---------- */
  const openS=()=>sdb?Promise.resolve(sdb):new Promise((ok,no)=>{ const r=indexedDB.open('my-paper-diary-sync',1); r.onupgradeneeded=()=>r.result.createObjectStore('state',{keyPath:'id'}); r.onsuccess=()=>{ sdb=r.result; ok(sdb); }; r.onerror=()=>no(r.error); });
  async function stx(mode,f){ await openS(); return new Promise((ok,no)=>{ const t=sdb.transaction('state',mode); let o; t.oncomplete=()=>ok(o&&'result' in o?o.result:undefined); t.onerror=t.onabort=()=>no(t.error); o=f(t.objectStore('state')); }); }
  const getS=id=>stx('readonly',s=>s.get(id));
  const putS=o=>stx('readwrite',s=>{ s.put(o); });
  // 서버와 주고받는 사이에 사용자가 지운 표시(gone)가 사라지지 않게 합쳐서 쓴다
  const mergeS=(id,o)=>stx('readwrite',s=>{ const r=s.get(id); r.onsuccess=()=>{ const n={id,...o}; if(r.result&&r.result.gone) n.gone=1; s.put(n); }; });
  const META='#sync';

  /* ---------- 두 기기에서 따로 고친 페이지 합치기 ---------- */
  function merge(lp,li,st,rp,ri){
    const rh=ri.map(fp), clean=st&&st.m&&metaOf(lp)===st.m;
    if(!lp||clean) return {p:rp,items:ri,rh};
    const lh=li.map(fp), L=new Set(lh), R=new Set(rh), B=new Set(st&&st.h||[]), b=st&&st.m?JSON.parse(st.m):null;
    const items=ri.filter((x,i)=>!(B.has(rh[i])&&!L.has(rh[i]))).concat(li.filter((x,i)=>!R.has(lh[i])&&!B.has(lh[i])));
    let p; if(b){ p={...rp}; for(const k of new Set([...Object.keys(lp),...Object.keys(b)])) if(JSON.stringify(lp[k])!==JSON.stringify(b[k])){ if(lp[k]===undefined) delete p[k]; else p[k]=lp[k]; } } else p={...(lp.updated>rp.updated?lp:rp)};
    p.updated=rp.updated; const same=metaOf(p)===metaOf(rp)&&items.length===ri.length&&items.every((x,i)=>x===ri[i]);
    if(!same) p.updated=Math.max(Date.now(),rp.updated+1);
    return {p,items,rh};
  }

  /* ---------- 받은 내용을 기기에 반영 ---------- */
  const setPage=(o,p)=>{ for(const k of Object.keys(o)) if(!(k in p)) delete o[k]; Object.assign(o,p); };
  const showing=id=>!!cur&&cur.id===id;
  const busy=()=>!!(act||typingAt||fl||dirty);
  function showCur(){ // 보던 자리와 확대는 그대로 두고 내용만 새로 그린다
    undoS=[]; redoS=[]; syncUndo(); $('#title').textContent=titleOf(cur); paint();
  }
  async function apply(id,d,ri){ // 'busy'면 잠시 뒤 다시 한다
    const st=await getS(id); if(st&&st.rev===d.rev) return 'same';
    if(d.del) return applyDel(id,d,st);
    let raw=null; try{ raw=JSON.parse(d.m); }catch{} const rp=cleanPage(raw);
    if(!rp||rp.id!==id||(raw.v||0)>LAYOUT) return 'newer';
    if(showing(id)){ if(busy()) return 'busy'; await saving; if(!showing(id)||busy()) return 'busy'; }
    const local=pages.find(p=>p.id===id);
    if(!local){
      if(st&&st.gone){ // 이 기기에서 지운 페이지. 그사이 다른 기기에서 고쳤다면 되살린다
        if(st.m&&sansAt(JSON.parse(st.m))===sansAt(rp)&&JSON.stringify(st.h||[])===JSON.stringify(ri.map(fp))){ await putS({id,rev:d.rev,m:st.m,h:st.h,gone:1}); return 'ok'; }
      } else if(!st&&!ri.length&&rp.type!=='note'){ // 양쪽에서 따로 만든 같은 날짜의 빈 페이지는 하나만 남긴다
        const q=await twin(rp); if(q&&q.ink){ await putS({id,rev:d.rev,gone:1}); return 'ok'; }
      }
      const q=!st&&await twin(rp); if(q&&!q.ink&&!q.synced){ if(showing(q.p.id)&&busy()) return 'busy'; await dropLocal(q.p.id,id); }
    }
    let m;
    if(showing(id)){ // 보고 있는 페이지: 화면의 필기와 바로 합친다. 이 줄부터 저장 요청까지 끊기지 않는다
      m=merge({...cur},items,st,rp,ri); setPage(cur,m.p); items=m.items; showCur();
      await tx('readwrite',(a,b)=>{ a.put(m.p); b.put({id,items:m.items}); });
    } else {
      let li=[];
      await new Promise((ok,no)=>{ const t=db.transaction(['pages','ink'],'readwrite'), a=t.objectStore('pages'), b=t.objectStore('ink'); t.oncomplete=ok; t.onerror=t.onabort=()=>no(t.error);
        const g=a.get(id), h=b.get(id); h.onsuccess=()=>{ li=h.result?h.result.items:[]; m=merge(g.result,li,st,rp,ri); a.put(m.p); b.put({id,items:m.items}); }; });
      const o=pages.find(p=>p.id===id); if(o) setPage(o,m.p); else pages.push(m.p);
      if(fl&&fl.p.id===id) fl.its=m.items;
      if(showing(id)){ // 반영하는 사이에 이 페이지를 열었다면 화면에도 달라진 획만 넣고 뺀다
        const L=new Set(li.map(fp)), M=new Set(m.items.map(fp)), I=new Set(items.map(fp));
        items=items.filter(x=>{ const k=fp(x); return M.has(k)||!L.has(k); }).concat(m.items.filter(x=>{ const k=fp(x); return !L.has(k)&&!I.has(k); })); showCur();
      }
    }
    await putS({id,rev:d.rev,m:metaOf(rp),h:m.rh}); near.clear(); return 'ok';
  }
  async function twin(rp){ // 아직 서버에 올린 적 없는 같은 종류, 같은 날짜의 페이지
    const l=pages.filter(q=>q.id!==rp.id&&q.type===rp.type&&(rp.type==='note'?q.paper===rp.paper&&!q.title&&!rp.title:q.date===rp.date&&(q.style||'')===(rp.style||'')));
    let inked=null; for(const p of l){ const n=showing(p.id)?items.length:(await getInk(p.id)).length, s=await getS(p.id), synced=!!(s&&s.rev); if(!n&&!synced) return {p,ink:0,synced}; if(n&&!synced) inked={p,ink:n,synced}; } return inked;
  }
  async function dropLocal(id,to){ // 빈 쌍둥이 페이지를 지우고, 거기 붙어 있던 페이지는 새 페이지에 붙인다
    const ch=pages.filter(p=>p.at&&p.at.to===id); ch.forEach(p=>p.at={...p.at,to}); const was=showing(id);
    await tx('readwrite',(a,b)=>{ a.delete(id); b.delete(id); ch.forEach(p=>a.put(p)); }); pages=pages.filter(p=>p.id!==id); if(was){ dirty=false; follow=to; }
  }
  let follow=null; // 지운 쌍둥이 페이지를 보고 있었다면 새로 받은 페이지를 연다
  async function applyDel(id,d,st){
    const lp=pages.find(p=>p.id===id), gone={id,rev:d.rev,del:1}; if(!lp){ await putS(gone); return 'ok'; }
    if(showing(id)){ if(busy()) return 'busy'; await saving; if(!showing(id)||busy()) return 'busy'; }
    const b=st&&st.m?JSON.parse(st.m):null; if(!b||b.updated!==lp.updated||sansAt(b)!==sansAt(lp)){ await putS(gone); return 'ok'; } // 이 기기에서 고친 페이지는 지우지 않고 다시 올린다
    const l=book(), i=l.indexOf(lp), next=l[i+1]||l[i-1], was=showing(id);
    await tx('readwrite',(a,c)=>{ a.delete(id); c.delete(id); }); pages=pages.filter(p=>p.id!==id); await putS(gone); near.clear();
    if(was){ dirty=false; await openPage(next&&next.id); } return 'ok';
  }

  /* ---------- 서버 읽고 쓰기 ---------- */
  const at=(c,id)=>F.doc(fs,'users',user.uid,c,id);
  async function fetchInk(id,d){ // 읽는 사이 다른 기기가 새로 올렸으면 null
    if(d.del||!d.n) return [];
    const s=await Promise.all(Array.from({length:d.n},(_,i)=>limit(F.getDoc(at('ink',id+'_'+i)),30000)));
    if(s.some(x=>!x.exists()||x.data().rev!==d.rev)) return null;
    return JSON.parse(s.map(x=>x.data().s).join('')).map(cleanItem).filter(Boolean);
  }
  async function pushPage(id){
    const st=await getS(id), snap=await new Promise((ok,no)=>{ const t=db.transaction(['pages','ink'],'readonly'), a=t.objectStore('pages').get(id), b=t.objectStore('ink').get(id); t.oncomplete=()=>ok([a.result,b.result?b.result.items:[]]); t.onerror=()=>no(t.error); });
    const [p,its]=snap; if(!p) return;
    const m=metaOf(p); if(st&&st.m===m) return;
    // 글자 수와 바이트 수가 같아지도록 한글은 \u 표기로 바꾼 뒤 나눈다
    const s=its.length?JSON.stringify(its).replace(/[\u0080-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')):'';
    if(s.length>BIG){ if(!big.has(id)){ big.add(id); toast(`'${titleOf(p)}' 페이지는 필기가 너무 많아 동기화하지 못했습니다. 이 기기에는 그대로 저장되어 있습니다.`,null,null,12000); } return; }
    const parts=[]; for(let i=0;i<s.length;i+=CHUNK) parts.push(s.slice(i,i+CHUNK));
    const rev=uid(), clash=await write(id,st&&st.rev,rev,m,parts,false); if(clash){ inbox.set(id,clash); again=true; return; }
    await stx('readwrite',x=>{ x.put({id,rev,m,h:its.map(fp)}); }); if(!pages.some(q=>q.id===id)) await removed([id]);
  }
  async function pushDel(id){
    const st=await getS(id); if(!st||!st.gone) return; const rev=uid(), clash=await write(id,st.rev,rev,st.m||'',[],true);
    if(clash){ inbox.set(id,clash); again=true; return; } await putS({id,rev,del:1});
  }
  // 마지막으로 맞춘 판이 서버에 그대로 있을 때만 쓴다. 다르면 서버 내용을 돌려준다
  const write=(id,base,rev,m,parts,del)=>limit(F.runTransaction(fs,async t=>{
    const r=at('pages',id), g=await t.get(r), old=g.exists()?g.data():null; if(old&&old.rev!==base) return old;
    t.set(r,{m,rev,n:parts.length,at:F.serverTimestamp(),...(del?{del:true}:{})}); parts.forEach((s,i)=>t.set(at('ink',id+'_'+i),{rev,s})); for(let i=parts.length;i<(old&&old.n||0);i++) t.delete(at('ink',id+'_'+i)); return null;
  }),60000);

  /* ---------- 한 바퀴: 받고, 올린다 ---------- */
  async function pull(){
    let n=0, wait=false, newer=false;
    while(inbox.size){
      const batch=[]; for(const e of inbox){ if(!e[1].skip) batch.push(e); if(batch.length===6) break; } if(!batch.length) break;
      const ink=new Map(); await each(batch,6,async([id,d])=>{ const st=await getS(id); ink.set(id,st&&st.rev===d.rev?[]:await fetchInk(id,d)); });
      for(const [id,d] of batch){
        let r='again'; const its=ink.get(id);
        if(its) r=await apply(id,d,its); else { const g=await limit(F.getDoc(at('pages',id)),30000); if(inbox.get(id)===d) g.exists()&&g.data().rev!==d.rev?inbox.set(id,g.data()):(()=>{ throw Object.assign(new Error('ink'),{code:'unavailable'}); })(); continue; }
        if(r==='ok') n++; if(r==='busy'){ d.skip=1; wait=true; } else if(r==='newer'){ d.skip=1; newer=true; } else if(inbox.get(id)===d) inbox.delete(id);
      }
    }
    for(const d of inbox.values()) delete d.skip;
    if(n){ nos=null; tell(); syncOrder(); drawTabs(); if(follow&&pages.some(p=>p.id===follow)) await openPage(follow); else if(!cur&&pages.length) await openPage((find('day',key(new Date()))||find('week',key(new Date()))||book()[0]).id); follow=null; if(!picking&&!placing&&!drag) refreshPanel(true); }
    if(!inbox.size&&maxAt) await stx('readwrite',s=>{ const g=s.get(META); g.onsuccess=()=>s.put({...g.result,id:META,cursor:maxAt}); });
    if(newer) errText='새 버전에서 만든 페이지가 있습니다. 메뉴에서 새 버전을 적용해 주세요.';
    return wait;
  }
  async function push(){
    const [ps,ss]=[await tx('readonly',a=>a.getAll()),await stx('readonly',s=>s.getAll())], S=new Map(ss.map(s=>[s.id,s])), have=new Set(ps.map(p=>p.id));
    await each(ps.filter(p=>!inbox.has(p.id)&&!big.has(p.id)&&(!S.get(p.id)||S.get(p.id).m!==metaOf(p))),5,p=>pushPage(p.id));
    await each(ss.filter(s=>s.gone&&!have.has(s.id)&&!inbox.has(s.id)),5,s=>s.rev?pushDel(s.id):stx('readwrite',x=>{ x.delete(s.id); }));
  }
  async function work(){
    clearTimeout(timer); timer=0; firstPoke=0; if(!user||!leader||!ready) return; if(running){ again=true; return; }
    if(!navigator.onLine){ setState('offline'); return; }
    running=true; clearTimeout(retryT); const g=gen; let wait=false; setState('busy'); errText='';
    try{ await flush(); do{ again=false; wait=await pull(); if(g!==gen) return; if(!(inbox.size&&firstTime)) await push(); }while(again&&g===gen); if(!inbox.size) firstTime=false; fails=0; okAt=Date.now(); setState(errText?'error':'ok'); if(wait) retryT=setTimeout(work,1200); }
    catch(e){ if(g===gen) failed(e); } finally{ running=false; if(again&&g===gen&&state!=='error'&&state!=='offline') setTimeout(work,0); }
  }
  let firstTime=true, warned='';
  function failed(e){
    console.warn('sync',e); fails++; const c=String(e&&e.code||'').replace(/^.*\//,'');
    errText=c==='permission-denied'?'서버가 접근을 거절했습니다. 보안 규칙에 적은 이메일과 로그인한 이메일이 같은지 확인해 주세요.':c==='resource-exhausted'?'오늘의 무료 사용량을 다 썼습니다. 내일 이어서 동기화합니다. 필기는 이 기기에 저장되어 있습니다.':'';
    if(c==='not-found') errText='서버에 데이터베이스가 없습니다. Firebase에서 Firestore를 만들었는지 확인해 주세요.';
    if(errText&&warned!==errText){ warned=errText; toast(errText,null,null,12000); }
    setState(errText?'error':'offline'); clearTimeout(retryT); retryT=setTimeout(()=>{ if(!unlisten) listen(); else work(); },Math.min(300000,5000*2**Math.min(6,fails-1)));
  }
  // 저장이 멈추고 3초 뒤, 계속 쓰는 중이면 15초마다 올린다
  function poke(){ if(!user||!leader) return; const n=Date.now(); firstPoke=firstPoke||n; clearTimeout(timer); timer=setTimeout(work,Math.max(0,Math.min(WAIT,firstPoke+MAXWAIT-n))); }

  /* ---------- 켜기, 로그인 ---------- */
  function load(){ return F?Promise.resolve():load.p=load.p||new Promise((ok,no)=>{ const s=document.createElement('script'); s.src='firebase-sdk.js'; s.onload=()=>{ F=window.FB; const a=F.initializeApp(FIREBASE); auth=F.getAuth(a); fs=F.initializeFirestore(a,{}); F.onAuthStateChanged(auth,u=>changed(u).catch(failed)); ok(); }; s.onerror=()=>{ load.p=null; s.remove(); no(new Error('sdk')); }; document.head.append(s); }); }
  async function changed(u){
    gen++; if(unlisten){ unlisten(); unlisten=null; } user=null; ready=false; inbox=new Map(); clearTimeout(timer); clearTimeout(retryT); if(!u){ setState(pref.get('sync',false)?'out':'off'); return; }
    const m=await getS(META);
    if(m&&m.uid&&m.uid!==u.uid){ // 다른 사람의 다이어리에 섞이지 않게 묻는다
      if($('#dsync').open) $('#dsync').close();
      if(pages.length&&!await ask('다른 계정으로 로그인했습니다',`이 기기의 다이어리 ${pages.length}장을 ${u.email} 계정의 다이어리와 합칠까요? 합치지 않으면 로그아웃합니다.`,'합치기')){ await F.signOut(auth); return; }
      await stx('readwrite',s=>{ s.clear(); });
    }
    if(!m||m.uid!==u.uid) await putS({id:META,uid:u.uid,cursor:0});
    pref.set('sync',true); user=u; setState('busy'); const g=gen;
    // 같은 브라우저에서 여러 창을 열면 한 창만 서버와 맞춘다
    if(leader||!navigator.locks) { leader=true; return listen(); }
    navigator.locks.request('my-paper-diary-sync',()=>{ leader=true; if(user) listen().catch(failed); return new Promise(()=>{}); }); setTimeout(()=>{ if(!leader&&g===gen) setState('other'); },1500);
  }
  async function listen(){
    if(!user||!leader||unlisten) return; const g=gen, all=await stx('readonly',s=>s.getAll()), m=all.find(s=>s.id===META)||{}, have=new Set(pages.map(p=>p.id));
    // 기기에서만 사라진 페이지가 있으면(사용자가 지운 것이 아님) 처음부터 다시 받는다
    const lost=all.filter(s=>s.id!==META&&s.rev&&!s.del&&!s.gone&&!have.has(s.id)); if(lost.length) await stx('readwrite',s=>{ lost.forEach(x=>s.delete(x.id)); });
    const cursor=lost.length?0:m.cursor||0; firstTime=!cursor; maxAt=cursor; if(g!==gen||unlisten) return;
    const col=F.collection(fs,'users',user.uid,'pages');
    unlisten=F.onSnapshot(F.query(col,F.where('at','>',F.Timestamp.fromMillis(Math.max(0,cursor-600000))),F.orderBy('at')),{includeMetadataChanges:true},q=>{
      if(g!==gen) return; q.docChanges().forEach(c=>{ if(c.type==='removed'||c.doc.metadata.hasPendingWrites) return; const d=c.doc.data(); if(typeof d.rev!=='string') return; inbox.set(c.doc.id,d); if(d.at) maxAt=Math.max(maxAt,d.at.toMillis()); });
      if(!q.metadata.fromCache){ const first=!ready; ready=true; if(first||inbox.size) work(); } else if(!ready) setState('offline');
    },e=>{ if(g!==gen) return; unlisten=null; ready=false; failed(e); });
  }
  async function signIn(){
    const b=$('#y-in'); b.disabled=true;
    try{ const p=new F.GoogleAuthProvider(); p.setCustomParameters({prompt:'select_account'}); await F.signInWithPopup(auth,p); }
    catch(e){ const c=e&&e.code||''; console.warn('login',e); if(!/cancelled-popup|popup-closed/.test(c)) $('#y-msg').textContent=c==='auth/unauthorized-domain'?`Firebase의 승인된 도메인에 ${location.hostname}이(가) 없습니다.`:c==='auth/popup-blocked'?'로그인 창이 막혔습니다. 브라우저 설정에서 팝업을 허용한 뒤 다시 눌러 주세요.':c==='auth/network-request-failed'?'인터넷 연결을 확인해 주세요.':`로그인하지 못했습니다. (${c||e})`; }
    b.disabled=false;
  }
  async function signOutNow(){
    if(state!=='ok') await Promise.race([work(),new Promise(r=>setTimeout(r,4000))]);
    pref.set('sync',false); await F.signOut(auth); toast('로그아웃했습니다. 이 기기의 필기는 그대로 남아 있습니다.');
  }

  /* ---------- 화면 ---------- */
  const TEXT={off:'꺼짐',out:'로그인이 필요합니다',busy:'동기화하는 중',ok:'켜짐',offline:'인터넷 연결을 기다리는 중',error:'문제가 있습니다',other:'다른 창에서 동기화하는 중'};
  function setState(s){ state=s; draw(); }
  function draw(){
    if(!$('#dsync').open) return; const on=!!user;
    $('#y-state').textContent=TEXT[state]; $('#y-who').textContent=on?user.email||'':'없음'; $('#y-when').textContent=okAt?new Date(okAt).toLocaleTimeString('ko-KR',{hour:'numeric',minute:'2-digit'}):'아직 없음';
    $('#y-msg').textContent=errText; $('#y-in').hidden=on; $('#y-out').hidden=$('#y-now').hidden=!on; $('#y-first').hidden=on;
  }
  async function open(){
    $('#dsync').showModal(); draw(); if(F) return; $('#y-in').disabled=true;
    try{ await load(); $('#y-in').disabled=false; }catch{ $('#y-msg').textContent='동기화 기능을 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 열어 주세요.'; }
  }
  async function removed(ids){ // 사용자가 직접 지운 페이지
    if(!pref.get('sync',false)&&!user&&!await getS(META)) return;
    await stx('readwrite',s=>{ ids.forEach(id=>{ const r=s.get(id); r.onsuccess=()=>s.put({...(r.result||{id}),gone:1}); }); }); poke();
  }
  const restored=ids=>stx('readwrite',s=>{ ids.forEach(id=>{ const r=s.get(id); r.onsuccess=()=>{ if(r.result){ delete r.result.gone; s.put(r.result); } }; }); }).then(poke);
  function start(){ if(pref.get('sync',false)) load().catch(()=>{ setState('offline'); }); }

  $('#y-in').onclick=signIn; $('#y-out').onclick=()=>safely(signOutNow); $('#y-now').onclick=()=>{ if(!unlisten) listen().catch(failed); else work(); };
  $('#y-backup').onclick=()=>{ $('#dsync').close(); safely(openStore); };
  if(chan) chan.addEventListener('message',poke);
  addEventListener('online',()=>{ fails=0; if(!F) start(); else if(!unlisten) listen().catch(failed); else work(); });
  document.addEventListener('visibilitychange',()=>{ if(!F||!user) return; if(document.hidden){ if(timer) work(); } else if(!unlisten) listen().catch(failed); else work(); });
  return {start,open,poke,removed,restored,label:()=>state==='off'?'기기 동기화':`기기 동기화 (${TEXT[state]})`};
})();
