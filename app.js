'use strict';
/* 다이어리 — 데이터는 이 기기의 IndexedDB에 저장됩니다. 기기 동기화를 켰을 때만 sync.js가 본인 Firebase로 주고받습니다.

   코드를 고칠 때 지킬 것 (저장된 필기를 지키기 위한 규칙)
   1. 고칠 때마다 VERSION을 올리고 CHANGES에 바뀐 점을 적는다. 그래야 사용자 화면에 새 버전 알림이 뜬다.
   2. DB 이름 'my-paper-diary', 저장 항목 pages·ink의 기존 필드 이름과 의미는 바꾸거나 지우지 않는다. 필드 추가는 괜찮다.
   3. 색, 글꼴, 선 모양처럼 자리가 그대로인 수정은 그리기 코드만 고치면 기존 페이지에도 바로 반영된다.
   4. 칸이나 줄의 자리가 바뀌는 수정은 기존 코드를 고치지 말고 LAYOUT을 올려 새 번호(p.v)로 따로 그린다.
      필기가 없는 페이지는 앱을 열 때 upgrade()가 새 속지로 바꾸고, 필기가 있는 페이지는 쓰던 속지 그대로 둔다.
   5. 새 노트 속지는 PAPERS에 한 항목만 추가하면 '페이지 추가'에 자동으로 나온다. 기존 이름표(line, grid …)는 지우지 않는다.
   6. 페이지를 지우는 코드를 새로 만들면 syncer().removed(ids)를 불러야 다른 기기에서도 지워진다. 페이지나 필기를 바꾼 뒤에는 tell()을 부른다.
   7. 페이지에 새 필드를 추가하면 cleanPage에도, 획에 추가하면 cleanItem과 sync.js의 fp에도 넣어야 다른 기기로 전해진다. */
const VERSION = '15';
const CHANGES = '글자를 쓰는 중에도 종이를 끌어 화면을 옮기고 두 손가락으로 확대할 수 있습니다.';
const LAYOUT = 3; // 1: 첫 버전, 2: 종이 다이어리 형식, 3: 노트와 일간도 두 쪽 펼침
const $ = s => document.querySelector(s);
let W = 1000; const H = 1414; // W는 펼침면(연간, 월간, 주간)에서 2000
const FONT = '-apple-system,"Apple SD Gothic Neo","Pretendard","Noto Sans KR","Noto Sans CJK KR","Malgun Gothic",sans-serif';
const WD = ['일','월','화','수','목','금','토'];
const GROUPS = [['year','연간','#34548a'],['month','월간','#23786a'],['week','주간','#9a6a10'],['day','일간','#b04a3c'],['note','노트','#6a5796']];
// 노트 속지 목록. draw에 넘어오는 값: line(x1,y1,x2,y2,굵기,색), text(글,x,y,크기,색,굵기), dots(x0,y0,x1,y1,간격), check(x,y,크기), t=제목, side=0 왼쪽 쪽·1 오른쪽 쪽, M·R=왼쪽·오른쪽 끝, B=아래 끝
const PAPERS = {
  line:{name:'줄노트',draw({line,M,R,B}){ line(M,104,R,104,2,'#9db3c0'); for(let y=148;y<=B;y+=42) line(M,y,R,y); }}, // 첫 버전 모양. 지금 줄노트는 drawBook에서 그린다
  grid:{name:'모눈노트',draw({line,t,M,R,B}){ const g=28, x1=M+Math.floor((R-M)/g)*g, y0=t?112:M, y1=y0+Math.floor((B-y0)/g)*g; for(let x=M;x<=x1;x+=g) line(x,y0,x,y1,.8); for(let y=y0;y<=y1;y+=g) line(M,y,x1,y,.8); }},
  dot:{name:'점노트',draw({dots,t,M,R,B}){ dots(M,t?120:M,R,B,28); }},
  blank:{name:'빈 노트',draw(){}},
  cornell:{name:'코넬노트',draw({line,text,M,R,B}){ line(M,104,R,104,2,'#9db3c0'); line(290,104,290,1130,2,'#d98f86'); line(M,1130,R,1130,2,'#9db3c0'); for(let y=146;y<1125;y+=42) line(306,y,R,y); text('핵심',M,136,18,SOFT,600); text('요약',M,1162,18,SOFT,600); for(let y=1212;y<=B;y+=42) line(M,y,R,y); }},
  todo:{name:'할 일',draw({line,check,M,R,B}){ line(M,104,R,104,2,'#9db3c0'); for(let y=104;y+48<=B;y+=48){ check(M+4,y+14,20); line(M+42,y+48,R,y+48); } }},
  todomemo:{name:'할 일과 메모',draw({line,text,dots,check,side,M,R,B}){ // 왼쪽 할 일, 오른쪽 메모
    line(M,104,R,104,2,'#9db3c0'); text(side?'메모':'할 일',M,142,22,INK,700);
    if(side) dots(M,176,R,B,28); else for(let y=156;y+48<=B;y+=48){ check(M+4,y+14,20); line(M+42,y+48,R,y+48); } }}
};
const paperName = k => PAPERS[k]?PAPERS[k].name:'노트';
const EN = ['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
const EW = ['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'];
const KINDS = [['year','연간'],['month','월간'],['week','주간'],['day','일간'],['dayplan','시간표'],...Object.keys(PAPERS).map(k=>[k,PAPERS[k].name])];
const spread = p => p.v>=3 || p.v>=2 && (p.type==='year'||p.type==='month'||p.type==='week'); // v가 없는 페이지는 첫 버전 속지
const widthOf = p => spread(p)?2000:1000;
const colorOf = t => GROUPS.find(g => g[0] === t)[2];

/* ---------- 날짜 ---------- */
const pad = n => String(n).padStart(2,'0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parse = k => { const [y,m,d] = k.split('-').map(Number); return new Date(y,m-1,d); };
const shift = (d,n) => new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
const weekStart = (d,ws) => shift(d,-((d.getDay()-ws+7)%7));
function normDate(type,d,ws){
  if(type==='month'||type==='year') return `${d.getFullYear()}-${pad(d.getMonth()+1)}-01`;
  if(type==='week') return key(weekStart(d,ws));
  return key(d);
}
function step(type,d,n){
  if(type==='year') return new Date(d.getFullYear(),d.getMonth()+n*6,1);
  if(type==='month') return new Date(d.getFullYear(),d.getMonth()+n,1);
  return shift(d,type==='week'?7*n:n);
}
// 연간은 6개월 펼침. 기본은 학기 기준(3~8월, 9~2월)
function term0(d){ const y=d.getFullYear(), m=d.getMonth(); return m<2?new Date(y-1,8,1):new Date(y,m<8?2:8,1); }
function titleOf(p,short){
  if(p.type==='note') return p.title || paperName(p.paper);
  const d = parse(p.date), y = d.getFullYear(), m = d.getMonth()+1;
  if(p.type==='year'){ if(!(p.v>=2)) return `${y}년`; const e=new Date(y,m+4,1), z=e.getFullYear(); return `${y}년 ${m}월~${z===y?'':z+'년 '}${e.getMonth()+1}월`; }
  if(p.type==='month') return short ? `${m}월` : `${y}년 ${m}월`;
  if(p.type==='week'){ const e = shift(d,6); return `${m}월 ${d.getDate()}일 ~ ${e.getMonth()+1}월 ${e.getDate()}일`; }
  return `${m}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
}

/* 음력, 24절기, 공휴일 — 인터넷 없이 기기에서 계산합니다. 임시공휴일과 선거일은 들어 있지 않습니다. */
const Cal = (() => {
  const TERMS=['춘분','청명','곡우','입하','소만','망종','하지','소서','대서','입추','처서','백로','추분','한로','상강','입동','소설','대설','동지','소한','대한','입춘','우수','경칩'];
  let fmt=null; try{ const f=new Intl.DateTimeFormat('en-u-ca-dangi',{month:'numeric',day:'numeric',timeZone:'UTC'}); if(f.resolvedOptions().calendar==='dangi') fmt=f; }catch{}
  const K=(y,m,d)=>{ const t=new Date(Date.UTC(y,m-1,d)); return t.toISOString().slice(0,10); };
  const lunarCache=new Map();
  function lunar(k){ // {m,d,leap}
    if(!fmt) return null; if(lunarCache.has(k)) return lunarCache.get(k);
    const [y,m,d]=k.split('-').map(Number), p=fmt.formatToParts(new Date(Date.UTC(y,m-1,d,3))), g=t=>(p.find(x=>x.type===t)||{}).value||'';
    const r={m:parseInt(g('month')),d:parseInt(g('day')),leap:/bis/.test(g('month'))}, out=r.m&&r.d?r:null; lunarCache.set(k,out); return out;
  }
  function sunLon(ms){ // 태양 겉보기 황경(도)
    const T=((ms+70000)/86400000+2440587.5-2451545)/36525, r=Math.PI/180;
    const L=280.46646+36000.76983*T+.0003032*T*T, M=(357.52911+35999.05029*T-.0001537*T*T)*r, O=(125.04-1934.136*T)*r;
    const C=(1.914602-.004817*T-.000014*T*T)*Math.sin(M)+(.019993-.000101*T)*Math.sin(2*M)+.000289*Math.sin(3*M);
    return (((L+C-.00569-.00478*Math.sin(O))%360)+360)%360;
  }
  function term(k){ const a=Date.parse(k+'T00:00:00+09:00'), x=Math.floor(sunLon(a)/15), y=Math.floor(sunLon(a+864e5)/15); return x===y?'':TERMS[y]; }
  const years=new Map();
  function holidays(y){
    if(years.has(y)) return years.get(y);
    const base=new Map(), put=(k,n,t)=>{ if(!base.has(k)) base.set(k,[]); base.get(k).push({n,t}); }; // t: a=토·일 대체, s=일요일만 대체, x=대체 없음
    put(K(y,1,1),'신정','x'); put(K(y,3,1),'삼일절','a'); put(K(y,5,5),'어린이날','a'); put(K(y,6,6),'현충일','x'); put(K(y,8,15),'광복절','a'); put(K(y,10,3),'개천절','a'); put(K(y,10,9),'한글날','a'); put(K(y,12,25),'성탄절','a');
    if(y>=2026){ put(K(y,5,1),'노동절','a'); put(K(y,7,17),'제헌절','a'); }
    if(fmt) for(let i=0;i<366;i++){
      const k=K(y,1,1+i); if(+k.slice(0,4)!==y) break; const l=lunar(k); if(!l||l.leap) continue;
      const near=n=>K(y,1,1+i+n);
      if(l.m===1&&l.d===1){ put(near(-1),'설 연휴','s'); put(k,'설날','s'); put(near(1),'설 연휴','s'); }
      if(l.m===4&&l.d===8) put(k,'부처님오신날','a');
      if(l.m===8&&l.d===15){ put(near(-1),'추석 연휴','s'); put(k,'추석','s'); put(near(1),'추석 연휴','s'); }
    }
    const out=new Map([...base].map(([k,v])=>[k,v.map(h=>h.n).join(' ')]));
    if(y>=2023) for(const k of [...base.keys()].sort()){
      const h=base.get(k), w=new Date(k+'T00:00:00Z').getUTCDay(), can=h.some(x=>x.t!=='x');
      if(!((h.some(x=>x.t==='a')&&(w===0||w===6))||(h.some(x=>x.t==='s')&&w===0)||(can&&h.length>1))) continue;
      let n=k; do{ n=K(+n.slice(0,4),+n.slice(5,7),+n.slice(8)+1); w2=new Date(n+'T00:00:00Z').getUTCDay(); }while(w2===0||w2===6||out.has(n)); out.set(n,'대체공휴일');
    }
    years.set(y,out); return out;
  }
  let w2=0;
  const DAYS={'04-05':'식목일','05-08':'어버이날','05-15':'스승의날','06-25':'6.25전쟁일'};
  function info(k){ // {off, name, lunar}
    const h=holidays(+k.slice(0,4)).get(k), l=lunar(k), t=term(k);
    return {off:!!h,name:h||[DAYS[k.slice(5)],t].filter(Boolean).join(' '),lunar:l?`${l.m}.${l.d}`:''};
  }
  return {info,holidays,lunar,term};
})();

/* ---------- 저장소 ---------- */
let db;
const openDB = () => new Promise((ok,no) => {
  const r = indexedDB.open('my-paper-diary',1);
  r.onupgradeneeded = () => { r.result.createObjectStore('pages',{keyPath:'id'}); r.result.createObjectStore('ink',{keyPath:'id'}); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
function tx(mode,fn){
  return new Promise((ok,no) => {
    const t = db.transaction(['pages','ink'],mode); let out;
    t.oncomplete = () => ok(out && 'result' in out ? out.result : undefined);
    t.onerror = t.onabort = () => no(t.error);
    out = fn(t.objectStore('pages'),t.objectStore('ink'));
  });
}
const getInk = async id => (await tx('readonly',(p,i)=>i.get(id)))?.items || [];
const chan = 'BroadcastChannel' in window ? new BroadcastChannel('my-paper-diary') : null;
// sync.js가 없거나 불러오지 못해도 필기와 저장은 그대로 되게 한다
const NOSYNC = {start(){},poke(){},open(){ toast('동기화 파일(sync.js)을 불러오지 못했습니다. 저장소에 파일이 모두 올라갔는지 확인해 주세요.'); },removed:async()=>{},restored:async()=>{},label:()=>'기기 동기화'};
const syncer = () => typeof DiarySync==='undefined'?NOSYNC:DiarySync;
const tell = () => { nos=null; if(chan) chan.postMessage(1); syncer().poke(); };
const pref = {
  get(k,d){ try{ const v = localStorage.getItem('mpd.'+k); return v===null?d:JSON.parse(v); }catch{ return d; } },
  set(k,v){ try{ localStorage.setItem('mpd.'+k,JSON.stringify(v)); }catch{} }
};
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)+Math.random().toString(36).slice(2);

/* ---------- 상태 ---------- */
let pages = [], cur = null, items = [], undoS = [], redoS = [], dirty = false, timer = 0, saving = Promise.resolve();
let view = {s:1,x:0,y:0}, hits = [], fitModes = pref.get('fits',{});
const tabList = () => [['all','전체','#3d5366'],...GROUPS]; // GROUPS의 순서가 곧 책에서 종류가 놓이는 순서
function sortGroups(o){ if(Array.isArray(o)) GROUPS.sort((a,b)=>(o.indexOf(a[0])+1||99)-(o.indexOf(b[0])+1||99)); }
sortGroups(pref.get('groups',null));
const natural = t => pages.filter(p => p.type===t).sort((a,b) => t==='note' ? a.order-b.order : a.date<b.date?-1:a.date>b.date?1:a.created-b.created);
/* 책 순서. 보통은 종류 순서와 날짜 순서대로 놓이고, 사이에 끼워 넣은 페이지는 p.at={to:이웃 페이지 id, side:'a' 뒤 | 'b' 앞, n:나중에 넣을수록 큰 수}로
   이웃에 붙어 다닌다. 그래서 새 주간을 추가하거나 종류 순서를 바꿔도 끼워 넣은 자리가 유지된다. */
function sections(){
  const ids=new Map(pages.map(p=>[p.id,p])), kids=new Map(), seen=new Set(), held=p=>p.at&&p.at.to!==p.id&&ids.has(p.at.to);
  for(const p of pages) if(held(p)){ if(!kids.has(p.at.to)) kids.set(p.at.to,[]); kids.get(p.at.to).push(p); }
  const walk=(p,out)=>{ if(seen.has(p)) return; seen.add(p); const k=(kids.get(p.id)||[]).sort((a,b)=>a.at.n-b.at.n); k.filter(q=>q.at.side==='b').forEach(q=>walk(q,out)); out.push(p); k.filter(q=>q.at.side!=='b').reverse().forEach(q=>walk(q,out)); };
  const res=GROUPS.map(([t])=>{ const out=[]; natural(t).filter(p=>!held(p)).forEach(p=>walk(p,out)); return [t,out]; });
  if(seen.size<pages.length) for(const [t,out] of res) natural(t).forEach(p=>walk(p,out)); // 서로 물린 페이지가 있어도 빠뜨리지 않는다
  return res;
}
const book = () => sections().flatMap(s=>s[1]);
const inGroup = t => t==='all' ? book() : t==='note' ? book().filter(p=>p.type==='note') : natural(t);

const T = Object.assign({tool:'pen',finger:false,
  pen:{c:'#1c2733',w:3},mark:{c:'#ffe066',w:22},erase:{mode:'part',w:14},text:{c:'#1c2733',w:24}},pref.get('tools',{}));
const saveT = () => pref.set('tools',T);
const OPT = {
  pen:{c:['#1c2733','#2457a6','#c23b2e','#2c7a4b','#7a4a9e'],w:[1.8,3,5.5]},
  mark:{c:['#ffe066','#a8e6a1','#ffb3c7','#a9dcf5'],w:[14,22,34]},
  text:{c:['#1c2733','#2457a6','#c23b2e','#2c7a4b'],w:[18,24,36]},
  erase:{w:[7,14,30]}
};

/* ---------- 속지 그리기 ---------- */
const LATIN='"Avenir Next",Avenir,"Segoe UI",'+FONT;
let RULE='#c3d2db'; const INK='#26353f', SOFT='#71828d', SUN='#c0392b', SAT='#2b62ad';
const dayColor = d => d===0?SUN:d===6?SAT:INK;
let bold=1; // 작은 미리보기에서는 속지 선을 굵게 그린다
function drawTemplate(c,p,out){
  if(p.v>=2 && p.style!=='plan' && (p.type!=='note'||p.paper==='line')) return drawBook(c,p,out);
  const W=1000; RULE=p.v>=2?'#b6bec3':'#c3d2db';
  const col = p.v>=2?'#2c3338':colorOf(p.type);
  const line = (x1,y1,x2,y2,w=1,s=RULE) => { c.strokeStyle=bold>1&&s===RULE?'#9fb4c1':s; c.lineWidth=w*bold; c.beginPath(); c.moveTo(x1,y1); c.lineTo(x2,y2); c.stroke(); };
  const text = (s,x,y,size,color=INK,wt=400,al='left') => { c.font=`${wt} ${size}px ${FONT}`; c.fillStyle=color; c.textAlign=al; c.textBaseline='alphabetic'; c.fillText(s,x,y); };
  const hit = (x,y,w,h,type,date) => out && out.push({x,y,w,h,type,date});
  const dots = (x0,y0,x1,y1,g) => { c.fillStyle='#a9bac5'; for(let y=y0;y<=y1;y+=g) for(let x=x0;x<=x1;x+=g) c.fillRect(x-1.1*bold,y-1.1*bold,2.2*bold,2.2*bold); };
  c.fillStyle='#fff'; c.fillRect(0,0,widthOf(p),H); if(spread(p)){ c.fillStyle='#e3e8ea'; c.fillRect(999.25,0,1.5,H); }
  const M=44, R=W-M, B=H-44;
  const head = (s,sub) => { text(s,M,92,46,col,800); if(sub) text(sub,R,92,22,SOFT,500,'right'); line(M,114,R,114,3,col); };

  if(p.type==='year'){
    const y = parse(p.date).getFullYear(); head(`${y}년`);
    const gw=(R-M-40)/3, gh=(B-130)/4;
    for(let m=0;m<12;m++){
      const x=M+(m%3)*(gw+20), yy=134+Math.floor(m/3)*gh, cw=gw/7;
      const mk=`${y}-${pad(m+1)}-01`;
      text(`${m+1}월`,x+4,yy+26,22,col,700); hit(x,yy,gw,34,'month',mk);
      for(let i=0;i<7;i++){ const w=(i+p.ws)%7; text(WD[w],x+cw*(i+.5),yy+52,13,w===0?SUN:w===6?SAT:SOFT,500,'center'); }
      const f=(new Date(y,m,1).getDay()-p.ws+7)%7, n=new Date(y,m+1,0).getDate();
      for(let d=1;d<=n;d++){
        const i=f+d-1, cx=x+cw*(i%7), cy=yy+58+Math.floor(i/7)*25;
        text(d,cx+cw/2,cy+19,16,dayColor((i+p.ws)%7),400,'center'); hit(cx,cy,cw,25,'day',`${y}-${pad(m+1)}-${pad(d)}`);
      }
      for(let k=0;k<3;k++) line(x,yy+238+k*32,x+gw,yy+238+k*32);
    }
  } else if(p.type==='month'){
    const d0=parse(p.date), y=d0.getFullYear(), m=d0.getMonth(); head(`${m+1}월`,`${y}년`); hit(R-120,60,120,50,'year',`${y}-01-01`);
    const cw=(R-M)/7, f=(d0.getDay()-p.ws+7)%7, n=new Date(y,m+1,0).getDate(), rows=Math.ceil((f+n)/7), rh=174;
    for(let i=0;i<7;i++){ const w=(i+p.ws)%7; text(WD[w],M+cw*(i+.5),146,19,w===0?SUN:w===6?SAT:SOFT,600,'center'); }
    for(let r=0;r<=rows;r++) line(M,160+r*rh,R,160+r*rh,1.2);
    for(let i=0;i<=7;i++) line(M+cw*i,160,M+cw*i,160+rows*rh);
    for(let d=1;d<=n;d++){ const i=f+d-1, x=M+cw*(i%7), yy=160+Math.floor(i/7)*rh; text(d,x+9,yy+28,22,dayColor((i+p.ws)%7),600); hit(x,yy,48,40,'day',`${y}-${pad(m+1)}-${pad(d)}`); }
    const my=160+rows*rh;
    if(B-my>60){ text('메모',M,my+36,19,SOFT,600); for(let yy=my+78;yy<=B;yy+=38) line(M,yy,R,yy); }
  } else if(p.type==='week'){
    const d0=parse(p.date), e=shift(d0,6); head(`${d0.getMonth()+1}월 ${d0.getDate()}일 ~ ${e.getMonth()+1}월 ${e.getDate()}일`,`${d0.getFullYear()}년`);
    const bw=(R-M-20)/2, bh=(B-134-48)/4;
    for(let i=0;i<8;i++){
      const x=M+(i%2)*(bw+20), yy=134+Math.floor(i/2)*(bh+16);
      if(i<7){ const d=shift(d0,i), w=d.getDay(); text(d.getDate(),x+2,yy+32,30,dayColor(w),700); text(`${WD[w]}요일`,x+48,yy+31,18,w===0?SUN:w===6?SAT:SOFT,500); hit(x,yy,160,44,'day',key(d)); }
      else text('메모',x+2,yy+31,20,SOFT,600);
      line(x,yy+44,x+bw,yy+44,2,i<7?col:RULE);
      for(let l=yy+82;l<yy+bh;l+=36) line(x,l,x+bw,l);
    }
  } else if(p.type==='day'&&spread(p)){ // 시간표: 왼쪽은 시간, 오른쪽은 할 일과 메모
    const d=parse(p.date), w=d.getDay(), h=Cal.info(p.date), X=1000+M, X2=1000+R, dc=h.off?SUN:w===0?SUN:w===6?SAT:SOFT, s=`${d.getMonth()+1}월 ${d.getDate()}일`;
    text(s,M,92,46,col,800); const tw=c.measureText(s).width; text(`${WD[w]}요일${h.name?'  '+h.name:''}`,M+tw+18,91,22,dc,600); text(`${d.getFullYear()}년`,X2,92,26,col,700,'right'); line(M,114,R,114,3,col); line(X,114,X2,114,3,col);
    hit(M,50,tw,60,'month',`${d.getFullYear()}-${pad(d.getMonth()+1)}-01`);
    const hh=(B-126)/18; for(let i=0;i<18;i++){ const y=126+i*hh; text(i+6,M+34,y+30,21,SOFT,500,'right'); line(M,y+hh,R,y+hh); c.setLineDash([2,5]); line(M+54,y+hh/2,R,y+hh/2); c.setLineDash([]); } line(M+50,126,M+50,B);
    text('할 일',X,158,22,col,700); for(let i=0;i<12;i++){ const y=168+i*48; c.strokeStyle='#8fa3b0'; c.lineWidth=1.5; c.strokeRect(X+4,y+14,20,20); line(X+42,y+48,X2,y+48); }
    text('메모',X,792,22,col,700); line(X,806,X2,806,1.6,col); dots(X,834,X2,B,28);
  } else if(p.type==='day'){
    const d=parse(p.date), w=d.getDay(); head(`${d.getMonth()+1}월 ${d.getDate()}일`,`${d.getFullYear()}년`);
    c.font=`800 46px ${FONT}`; const tw=c.measureText(`${d.getMonth()+1}월 ${d.getDate()}일`).width;
    text(`${WD[w]}요일`,M+tw+18,91,24,w===0?SUN:w===6?SAT:SOFT,600);
    hit(M,50,tw,60,'month',`${d.getFullYear()}-${pad(d.getMonth()+1)}-01`);
    text('시간',M,152,20,col,700); line(M,164,450,164,1.6,col);
    const hh=(B-164)/18;
    for(let i=0;i<18;i++){ const yy=164+i*hh; text(i+6,M+28,yy+27,18,SOFT,500,'right'); line(M,yy+hh,450,yy+hh); c.setLineDash([2,5]); line(M+44,yy+hh/2,450,yy+hh/2); c.setLineDash([]); }
    line(M+42,164,M+42,B);
    text('할 일',480,152,20,col,700); line(480,164,R,164,1.6,col);
    for(let i=0;i<10;i++){ const yy=164+i*44; c.strokeStyle='#8fa3b0'; c.lineWidth=1.5; c.strokeRect(484,yy+13,18,18); line(516,yy+44,R,yy+44); }
    text('메모',480,646,20,col,700); line(480,658,R,658,1.6,col); dots(484,686,R,B,28);
  } else {
    const check=(x,y,z)=>{ c.strokeStyle='#8fa3b0'; c.lineWidth=1.5; c.strokeRect(x,y,z,z); };
    for(const side of spread(p)?[0,1]:[0]){ // 두 쪽에 같은 속지를 그리고 제목은 왼쪽에만 쓴다
      const t=p.title||''; c.save(); c.translate(side*1000,0); if(t&&!side) text(t,M,84,30,INK,700);
      if(PAPERS[p.paper]) PAPERS[p.paper].draw({line,text,dots,check,t,side,M,R,B}); // 모르는 속지면 빈 종이로 보여 필기는 지킨다
      c.restore();
    }
  }
}


/* 종이 다이어리 형식의 속지: 연간·월간·주간은 두 쪽 펼침 */
function drawBook(c,p,out){
  const PW=widthOf(p), K='#2a2f33', G='#5b6368', RED='#c23b34', BLUE='#2a78bd', L=60, R=PW-60, B=1364, C1=960, C2=1040;
  const text=(s,x,y,size,color=K,wt=400,al='left',fam=LATIN)=>{ c.font=`${wt} ${size}px ${fam}`; c.fillStyle=color; c.textAlign=al; c.textBaseline='alphabetic'; c.fillText(s,x,y); return c.measureText(s).width; };
  const rule=(x1,y,x2,w=1.5)=>{ c.strokeStyle='#4d565b'; c.lineWidth=w*(bold>1?1.6:1); c.beginPath(); c.moveTo(x1,y); c.lineTo(x2,y); c.stroke(); };
  const vert=(x,y1,y2)=>{ c.strokeStyle='#4d565b'; c.lineWidth=1.2*(bold>1?1.6:1); c.beginPath(); c.moveTo(x,y1); c.lineTo(x,y2); c.stroke(); };
  const dot=(x1,y,x2)=>{ c.strokeStyle=bold>1?'#a9b1b5':'#7f888d'; c.lineWidth=bold>1?2:1.3; if(bold===1) c.setLineDash([1.5,3.5]); c.beginPath(); c.moveTo(x1,y); c.lineTo(x2,y); c.stroke(); c.setLineDash([]); };
  const hit=(x,y,w,h,type,date)=>out&&out.push({x,y,w,h,type,date});
  const tone=(w,off)=>off||w===0?RED:w===6?BLUE:K;
  const ym=(y,m)=>`${y}-${pad(m+1)}-01`;
  c.fillStyle='#fff'; c.fillRect(0,0,PW,H);
  if(PW===2000){ c.fillStyle='#e3e8ea'; c.fillRect(999.25,0,1.5,H); }

  if(p.type==='year'){
    const d0=parse(p.date), y0=d0.getFullYear(), rh=37.5, top=182;
    text('YEARLY PLANNER',L,92,36,K,400); text(y0,R,92,44,K,700,'right');
    for(let i=0;i<6;i++){
      const f=new Date(y0,d0.getMonth()+i,1), y=f.getFullYear(), m=f.getMonth(), n=new Date(y,m+1,0).getDate(), x=(i<3?L:C2)+(i%3)*310, x2=x+280;
      const nw=(c.font=`700 34px ${LATIN}`,c.measureText(m+1).width), ew=(c.font=`400 21px ${LATIN}`,c.measureText(EN[m]).width), sx=x+(280-nw-10-ew)/2;
      if(y!==y0) text(y,x,168,18,G,600); text(m+1,sx,168,34,K,700); text(EN[m],sx+nw+10,168,21); hit(x,130,280,52,'month',ym(y,m));
      rule(x,top,x2);
      for(let d=1;d<=31;d++){
        const yy=top+(d-1)*rh;
        if(d<=n){ const k=`${y}-${pad(m+1)}-${pad(d)}`, w=new Date(y,m,d).getDay(), h=Cal.info(k), col=tone(w,h.off), nm=/\D/.test(h.name)&&!Cal.term(k)||h.off?h.name:'';
          c.strokeStyle=col; c.lineWidth=1.1; c.strokeRect(x+3,yy+5,29,27.5); text(d,x+17.5,yy+26,20,col,400,'center'); text(WD[w],x+41,yy+26,19,col,400,'left',FONT); if(nm) text(nm,x+70,yy+25,14.5,h.off?RED:K,400,'left',FONT);
          hit(x,yy,64,rh,'day',k); }
        if(d<=n||d===31) rule(x,yy+rh,x2,1.1);
      }
    }
  } else if(p.type==='month'){
    const d0=parse(p.date), y=d0.getFullYear(), m=d0.getMonth(), ML=L, MR=262, GL=290, cw=(C1-GL)/3, cr=(R-C2)/4, top=254;
    text(m+1,(ML+MR)/2,182,136,K,400,'center'); text(EN[m],(ML+MR)/2,228,28,K,500,'center'); hit(ML,60,202,175,'year',p.date);
    const mw=text('Monthly Plan',GL+10,92,27); dot(GL+24+mw,92,C1); dot(GL,136,C1); dot(GL,180,C1); dot(C2,92,R-130); dot(C2,136,R); dot(C2,180,R); text(y,R,96,44,K,700,'right');
    const cx=i=>i<3?GL+i*cw:C2+(i-3)*cr, wd=i=>i<3?cw:cr, f=(d0.getDay()-p.ws+7)%7, n=new Date(y,m+1,0).getDate(), rows=Math.ceil((f+n)/7), rh=(B-top)/rows;
    for(let i=0;i<7;i++){ const w=(i+p.ws)%7; text(EW[w],cx(i)+wd(i)/2,232,20,tone(w),400,'center'); }
    for(let r=0;r<=rows;r++){ rule(GL,top+r*rh,C1); rule(C2,top+r*rh,R); }
    for(let i=0;i<=3;i++) if(i<3) vert(cx(i),top,B);
    for(let i=4;i<7;i++) vert(cx(i),top,B);
    for(let d=1;d<=n;d++){
      const i=f+d-1, q=i%7, x=cx(q)+(q===3?2:10), yy=top+Math.floor(i/7)*rh, w=(q+p.ws)%7, k=`${y}-${pad(m+1)}-${pad(d)}`, h=Cal.info(k), col=tone(w,h.off);
      const tw=text(d,x,yy+37,33,col); if(h.name) text(h.name,x+tw+12,yy+28,16.5,h.off?RED:K,400,'left',FONT);
      if(w===0&&h.lunar) text(h.lunar,cx(q)+wd(q)-10,yy+28,16,G,400,'right'); hit(cx(q),yy,Math.max(56,tw+20),50,'day',k);
    }
    rule(ML,top,MR); text('MEMO',ML+2,top+26,17); for(let yy=top+36;yy<850;yy+=37) dot(ML,yy,MR);
    const mini=(a,yy)=>{ const y1=a.getFullYear(), m1=a.getMonth(), g=(MR-ML)/7, s=a.getDay(), e=new Date(y1,m1+1,0).getDate(); rule(ML,yy,MR);
      const nw=(c.font=`700 21px ${LATIN}`,c.measureText(m1+1).width), nm=EN[m1][0]+EN[m1].slice(1).toLowerCase(), ew=(c.font=`400 20px ${LATIN}`,c.measureText(nm).width), sx=(ML+MR-nw-8-ew)/2; text(m1+1,sx,yy+34,21,K,700); text(nm,sx+nw+8,yy+34,20); hit(ML,yy,202,46,'month',ym(y1,m1));
      for(let i=0;i<7;i++) text('SMTWTFS'[i],ML+g*(i+.5),yy+66,15.5,tone(i),400,'center');
      for(let d=1;d<=e;d++){ const i=s+d-1; text(d,ML+g*(i%7+.5),yy+93+Math.floor(i/7)*26.5,17,tone(i%7,Cal.info(`${y1}-${pad(m1+1)}-${pad(d)}`).off),400,'center'); } };
    mini(new Date(y,m-1,1),866); mini(new Date(y,m+1,1),1115); rule(ML,B,MR);
  } else if(p.type==='week'){
    const d0=parse(p.date), e=shift(d0,6), top=118, bh=(B-top)/3, g=bh/8;
    const mh=(d,x)=>{ const w=text(d.getMonth()+1,x,94,48,K,700); const w2=text(EN[d.getMonth()],x+w+10,94,27); hit(x,40,w+w2+20,70,'month',ym(d.getFullYear(),d.getMonth())); if(d.getFullYear()!==e.getFullYear()) text(d.getFullYear(),x+w+w2+26,94,27,G,600); };
    mh(d0,L); if(e.getMonth()!==d0.getMonth()) mh(e,C2); text(e.getFullYear(),R,94,44,K,700,'right');
    for(let i=0;i<7;i++){
      const d=shift(d0,i), k=key(d), w=d.getDay(), h=Cal.info(k), left=i<3, half=i>4, y0=left?top+i*bh:i<5?top+(i-3)*bh:top+2*bh+(i-5)*bh/2, hh=half?bh/2:bh, x1=left?150:C2, x2=left?C1:R-88, cx=left?L+38:R-38;
      if(half){ c.fillStyle=i===5?'#d6e4f1':'#f5d5cb'; c.fillRect(R-78,y0,78,hh); }
      rule(left?L:C2,y0,left?C1:R); for(let q=1;q<(half?4:8);q++) dot(x1,y0+q*g,x2);
      const col=tone(w,h.off); text(d.getDate(),cx,y0+65,43,col,400,'center'); text(EW[w].slice(0,3),cx,y0+94,19,col,400,'center'); hit(cx-42,y0+8,84,96,'day',k);
      if(h.name) { const fw=(c.font=`400 14.5px ${FONT}`,c.measureText(h.name).width), mid=fw<=80; text(h.name,mid?cx:cx+(left?-38:38),y0+(half?122:124),14.5,h.off?RED:G,400,mid?'center':left?'left':'right',FONT); }
      if(i===0&&h.lunar) text(h.lunar,x1+4,y0+23,17,G);
    }
    rule(L,B,C1); rule(C2,B,R);
  } else {
    const top=118, n=26, g=(B-top)/n;
    if(p.type==='day'){
      const d=parse(p.date), h=Cal.info(p.date), w=d.getDay(); const a=text('date.',L,100,24), b=text(`${d.getFullYear()}. ${d.getMonth()+1}. ${d.getDate()}.`,L+a+14,100,34,K,500); const e=text(WD[w],L+a+b+28,99,25,tone(w,h.off),500,'left',FONT);
      if(h.name) text(h.name,L+a+b+e+44,98,19,h.off?RED:G,400,'left',FONT); if(h.lunar) text(`음 ${h.lunar}`,R,98,19,G,400,'right',FONT); hit(L,50,a+b+30,66,'month',ym(d.getFullYear(),d.getMonth()));
    } else {
      for(const x of PW===2000?[L,C2]:[L]){ const a=text('date.',x,100,24); text('.',x+a+66,100,24); text('.',x+a+126,100,24); }
      if(p.title) text(p.title,PW===2000?C1:R,96,30,K,600,'right',FONT);
    }
    for(const [a,b] of PW===2000?[[L,C1],[C2,R]]:[[L,R]]){ rule(a,top,b); for(let i=1;i<n;i++) dot(a,top+i*g,b); rule(a,B,b); }
  }
}

/* ---------- 필기 그리기 ---------- */
const memo = new WeakMap();
function penPath(pts,w){
  // 점마다 원, 점 사이마다 사다리꼴을 이어 필압에 따라 굵기가 변하는 선을 만든다.
  const P = new Path2D(), q=[], n=pts.length/3;
  const at = i => { i=Math.max(0,Math.min(n-1,i)); return [pts[i*3],pts[i*3+1],pts[i*3+2]]; };
  for(let i=0;i<n;i++){
    const b=at(i); q.push(b); if(i===n-1) break;
    const c=at(i+1), L=Math.hypot(c[0]-b[0],c[1]-b[1]);
    if(L>7){ const a=at(i-1), d=at(i+2), k=Math.min(8,Math.ceil(L/4));
      for(let j=1;j<k;j++){ const t=j/k,t2=t*t,t3=t2*t, f=z=>.5*(2*b[z]+(c[z]-a[z])*t+(2*a[z]-5*b[z]+4*c[z]-d[z])*t2+(3*b[z]-a[z]-3*c[z]+d[z])*t3); q.push([f(0),f(1),b[2]+(c[2]-b[2])*t]); } }
  }
  const r = p => Math.max(.4, w*(.35+1.3*p)/2);
  q.forEach((a,i) => {
    const ra=r(a[2]); P.moveTo(a[0]+ra,a[1]); P.arc(a[0],a[1],ra,0,Math.PI*2);
    const b=q[i+1]; if(!b) return;
    const dx=b[0]-a[0], dy=b[1]-a[1], L=Math.hypot(dx,dy); if(L<.05) return;
    const nx=-dy/L, ny=dx/L, rb=r(b[2]);
    P.moveTo(a[0]-nx*ra,a[1]-ny*ra); P.lineTo(b[0]-nx*rb,b[1]-ny*rb); P.lineTo(b[0]+nx*rb,b[1]+ny*rb); P.lineTo(a[0]+nx*ra,a[1]+ny*ra); P.closePath();
  });
  return P;
}
function markPath(pts){
  const P=new Path2D(); P.moveTo(pts[0],pts[1]);
  if(pts.length<=3) P.lineTo(pts[0]+.1,pts[1]);
  for(let i=3;i<pts.length;i+=3){ const x=pts[i],y=pts[i+1]; if(i+3<pts.length) P.quadraticCurveTo(x,y,(x+pts[i+3])/2,(y+pts[i+4])/2); else P.lineTo(x,y); }
  return P;
}
const mctx = document.createElement('canvas').getContext('2d');
const SERIF='AppleMyungjo,"Nanum Myeongjo","Noto Serif KR","Noto Serif CJK KR",Batang,serif';
/* 글자 항목의 선택 필드: b 굵게, u 밑줄, s 취소선, al 정렬(c 가운데, r 오른쪽), ff 글꼴(s 명조), bg 배경색, bw 상자 너비 */
const famOf=it=>it.ff==='s'?SERIF:FONT, fontOf=it=>`${it.b?700:400} ${it.w}px ${famOf(it)}`, boxW=it=>it.bw||Math.max(60,(it.m||970)-it.x), LH=1.35;
function wrap(it){ // 줄마다 l 글, at 원래 글에서의 시작 위치, first 문단의 첫 줄인지, ck 체크 상자로 시작하는지, done 완료한 항목인지
  mctx.font=fontOf(it); const max=boxW(it), out=[]; let at=0;
  for(const raw of it.text.split('\n')){ let l='', st=at, first=true, p=at; for(const ch of raw){ if(l && mctx.measureText(l+ch).width>max){ out.push({l,at:st,first}); l=''; st=p; first=false; } l+=ch; p+=ch.length; } out.push({l,at:st,first}); at+=raw.length+1; }
  let done=false; for(const o of out){ if(o.first){ o.ck=/^[☐☑]/.test(o.l); done=o.ck&&o.l[0]==='☑'; } o.done=done; } return out;
}
function info(it){
  let m=memo.get(it); if(m) return m;
  if(it.t==='text'){ const L=wrap(it), n=Math.max(20,...L.map(l=>mctx.measureText(l.l).width)), full=it.bw||it.bg||it.al; m={lines:L,b:[it.x,it.y,it.x+(full?boxW(it):n),it.y+L.length*it.w*LH]}; }
  else { let a=1e9,b=1e9,c=-1e9,d=-1e9; const p=it.p; for(let i=0;i<p.length;i+=3){ a=Math.min(a,p[i]);c=Math.max(c,p[i]);b=Math.min(b,p[i+1]);d=Math.max(d,p[i+1]); }
    m={path:it.t==='pen'?penPath(p,it.w):markPath(p),b:[a-it.w,b-it.w,c+it.w,d+it.w]}; }
  memo.set(it,m); return m;
}
function drawItem(c,it){
  const m=info(it);
  if(it.t==='pen'){ c.fillStyle=it.c; c.fill(m.path); }
  else if(it.t==='mark'){ c.save(); c.globalCompositeOperation='multiply'; c.strokeStyle=it.c; c.lineWidth=it.w; c.lineCap='round'; c.lineJoin='round'; c.stroke(m.path); c.restore(); }
  else drawText(c,it,m);
}
function drawText(c,it,m){
  const bw=boxW(it), h=it.w*LH; if(it.bg){ c.fillStyle=it.bg; const r=Math.min(10,it.w*.4), x=it.x-8, y=it.y-5, w=bw+16, H1=m.lines.length*h+10; c.beginPath(); if(c.roundRect) c.roundRect(x,y,w,H1,r); else c.rect(x,y,w,H1); c.fill(); }
  c.font=fontOf(it); c.fillStyle=c.strokeStyle=it.c; c.textAlign='left'; c.textBaseline='middle'; c.lineCap='round'; c.lineJoin='round';
  m.lines.forEach((o,i)=>{
    const n=c.measureText(o.l).width, x=it.x+(it.al==='c'?(bw-n)/2:it.al==='r'?bw-n:0), y=it.y+(i+.5)*h; let tx=x, t=o.l; c.save();
    if(o.done) c.globalAlpha=.5;
    if(o.ck){ // 체크 상자는 기기마다 그림 문자로 바뀌지 않게 직접 그린다
      const z=it.w*.72, q=y-z/2; c.lineWidth=Math.max(1.2,it.w*.07); c.strokeRect(x+it.w*.06,q,z,z); if(o.done){ c.beginPath(); c.moveTo(x+it.w*.06+z*.2,q+z*.52); c.lineTo(x+it.w*.06+z*.43,q+z*.76); c.lineTo(x+it.w*.06+z*.84,q+z*.24); c.stroke(); }
      tx=x+c.measureText(o.l[0]).width; t=o.l.slice(1);
    }
    c.fillText(t,tx,y); const x2=x+n, lw=Math.max(1,it.w*.06);
    if(x2>tx&&(it.u||it.s||o.done)){ const t0=tx+(t.length-t.trimStart().length?c.measureText(' ').width:0); c.lineWidth=lw; c.lineCap='butt'; for(const [on,dy] of [[it.u,.44],[it.s||o.done,.03]]) if(on){ c.beginPath(); c.moveTo(it.u&&dy>.4?tx:t0,y+it.w*dy); c.lineTo(x2,y+it.w*dy); c.stroke(); } }
    c.restore();
  });
}
// 쪽 번호: 연간, 월간, 주간, 일간, 노트 순서로 책 전체를 이어서 센다. 페이지를 추가하거나 지우면 다시 매긴다
let nos=null, nosN=-1;
function pageNo(p){
  if(!nos||nosN!==pages.length){ nos=new Map(); nosN=pages.length; let n=1; for(const q of inGroup('all')){ nos.set(q.id,n); n+=spread(q)?2:1; } }
  return nos.get(p.id);
}
function drawNo(c,p){
  const n=pageNo(p); if(!n) return; c.font=`500 18px ${LATIN}`; c.fillStyle='#6b757b'; c.textBaseline='alphabetic';
  if(spread(p)){ c.textAlign='left'; c.fillText(n,60,1398); c.textAlign='right'; c.fillText(n+1,1940,1398); }
  else { c.textAlign=n%2?'left':'right'; c.fillText(n,n%2?44:956,1400); }
}
function drawPage(c,p,its,s,ox=0){ c.setTransform(s,0,0,s,-ox*s,0); bold=s<.35?2.6:1; drawTemplate(c,p); drawNo(c,p); bold=1; its.forEach(i=>drawItem(c,i)); }

/* ---------- 화면 ---------- */
const stage=$('#stage'), base=$('#base'), live=$('#live'), bc=base.getContext('2d'), lc=live.getContext('2d');
let SW=0, SH=0, DPR=1, raf=0, editing=null;
const xf = c => c.setTransform(DPR*view.s,0,0,DPR*view.s,DPR*view.x,DPR*view.y);
// 세로 화면처럼 펼침면을 한 쪽씩 보는 중인지
const oneSide = () => !!cur&&W>1000&&view.s>=halfFit()*.97&&view.s<=halfFit()*1.03;
const rightX = () => SW-W*view.s-12;
const sideOf = () => W>1000&&view.x<(12+rightX())/2?1:0; // 0 왼쪽 쪽, 1 오른쪽 쪽
let lastSide=0; // 마지막으로 보거나 쓴 쪽. 가로에서 세로로 돌리면 이 쪽을 연다
let hasP=false, hasN=false;
function syncNav(){ const o=oneSide(); $('#prev').disabled=!hasP&&!(o&&view.x<0); $('#next').disabled=!hasN&&!(o&&view.x>rightX()+12); }
function render(){
  raf=0; syncNav(); bc.setTransform(1,0,0,1,0,0); bc.clearRect(0,0,base.width,base.height);
  if(!cur) return;
  xf(bc); bc.save();
  // 한 쪽씩 볼 때는 옆쪽이 화면 가장자리로 비치지 않게 그 쪽만 그린다
  const half=oneSide()&&(Math.abs(view.x-12)<1||Math.abs(view.x-rightX())<1), hx=half?sideOf()*1000:0, hw=half?1000:W;
  bc.fillStyle='#aebbc2'; bc.fillRect(hx-1/view.s,-1/view.s,hw+2/view.s,H+2/view.s);
  bc.beginPath(); bc.rect(hx,0,hw,H); bc.clip();
  hits=[]; drawTemplate(bc,cur,hits); drawNo(bc,cur);
  const x0=-view.x/view.s,y0=-view.y/view.s,x1=x0+SW/view.s,y1=y0+SH/view.s;
  for(const it of items){ if(it===editing) continue; const b=info(it).b; if(b[2]<x0||b[0]>x1||b[3]<y0||b[1]>y1) continue; drawItem(bc,it); }
  bc.restore();
}
const paint = () => { if(!raf) raf=requestAnimationFrame(render); };
function clearLive(){ lc.setTransform(1,0,0,1,0,0); lc.clearRect(0,0,live.width,live.height); }
function clamp(){
  const f=(v,size,vp)=> size<=vp ? (vp-size)/2 : Math.min(12,Math.max(vp-size-12,v));
  view.x=f(view.x,W*view.s,SW); view.y=f(view.y,H*view.s,SH);
}
// 크게 보기는 한 쪽(1000)을 화면 폭에 맞춘다. 펼침면은 세로 화면에서 기본으로 한 쪽씩 본다.
const halfFit = () => Math.min((SW-24)/1000,1.6);
const fitKey = () => (W>1000?'s':'p')+(SH>SW?'t':'l');
const fitNow = () => fitModes[fitKey()]||(fitKey()==='st'?'width':'page');
function fit(){ fitView(lastSide===1); paint(); }
function fitView(end){ // end: 크게 보기에서 오른쪽 쪽부터 보여 준다
  const page=fitNow()==='page', s1=halfFit(); view.s=page?(SW>SH&&SH<520?(SW-24)/W:Math.min((SW-24)/W,(SH-20)/H)):s1; // 휴대폰 가로 화면은 높이가 낮아 폭에 맞추고 위아래로 민다
  view.y=8; view.x=12;
  // 이번 주를 반쪽으로 크게 볼 때는 오늘이 있는 쪽을 연다
  if(end===undefined&&!page&&cur&&spread(cur)&&cur.type==='week'){ const n=Math.round((parse(key(new Date()))-parse(cur.date))/864e5); if(n>=3&&n<7) view.x=-1e5; }
  if(end) view.x=-1e5;
  clamp();
}
new ResizeObserver(() => {
  const w=stage.clientWidth,h=stage.clientHeight; if(!w||!h) return;
  if(!$('#typing').hidden){ return; } // 화면 키보드가 올라올 때 필기 위치가 튀지 않게
  resize(w,h);
}).observe(stage);
function resize(w,h){
  if(fl) endFlip();
  cancelAnimationFrame(glideR); fingers.clear(); if(act&&act.kind==='pan') act=null; // 돌리는 동안 닿아 있던 손가락 기록이 남지 않게
  SW=w; SH=h; DPR=Math.min(3,window.devicePixelRatio||1);
  for(const c of [base,live,flipC]){ if(c!==flipC){ c.width=Math.round(w*DPR); c.height=Math.round(h*DPR); } c.style.width=w+'px'; c.style.height=h+'px'; } // 화면 키보드로 영역이 줄어도 그림이 찌그러지지 않게 크기를 고정한다
  fit(); render(); layoutPanel();
}
function zoomAt(cx,cy,k){ const s=Math.max(.2,Math.min(6,view.s*k)); k=s/view.s; view.x=cx-(cx-view.x)*k; view.y=cy-(cy-view.y)*k; view.s=s; }

/* ---------- 편집 기록과 저장 ---------- */
function commit(next){ undoS.push(items); if(undoS.length>100) undoS.shift(); redoS=[]; items=next; touch(); }
function touch(){ dirty=true; clearTimeout(timer); timer=setTimeout(flush,350); syncUndo(); }
function syncUndo(){ $('#undo').disabled=!undoS.length; $('#redo').disabled=!redoS.length; }
function flush(){
  clearTimeout(timer); if(!dirty||!cur) return saving;
  dirty=false; const p=cur, its=items; p.updated=Date.now();
  saving = tx('readwrite',(a,b)=>{ a.put(p); b.put({id:p.id,items:its}); }).then(tell).catch(e=>{ if(cur===p) dirty=true; toast(e&&e.name==='QuotaExceededError'?'기기 저장 공간이 부족해 저장하지 못했습니다. 백업 파일을 만든 뒤 필요 없는 페이지를 지워 주세요.':'저장하지 못했습니다. 메뉴의 백업과 기기 옮기기에서 백업 파일을 만들어 두세요.',null,null,15000); });
  return saving;
}
document.addEventListener('visibilitychange',()=>{ if(document.hidden){ endTyping(); flush(); } });
addEventListener('pagehide',()=>{ endTyping(); flush(); });
function undo(){ endTyping(); if(!undoS.length) return; redoS.push(items); items=undoS.pop(); touch(); paint(); }
function redo(){ endTyping(); if(!redoS.length) return; undoS.push(items); items=redoS.pop(); touch(); paint(); }

/* ---------- 페이지 ---------- */
let openTok=0;
async function openPage(id,end){
  dropFlip(); endTyping(); cancelGesture(); await flush();
  const tok=++openTok, p=pages.find(x=>x.id===id)||null, its=p?await getInk(id):[];
  if(tok===openTok) showPage(p,its,end);
}
function showPage(p,its,end){
  cancelGesture(); cur=p; W=p?widthOf(p):1000; items=its; undoS=[]; redoS=[]; pref.set('last',p&&p.id);
  const list=p?inGroup('all'):[], i=list.indexOf(p); // 종류가 달라도 한 권처럼 이어서 넘긴다
  $('#title').textContent=p?titleOf(p):'다이어리'; hasP=i>0; hasN=i>=0&&i<list.length-1;
  $('#empty').hidden=!!p; stage.dataset.tool=T.tool;
  syncUndo(); drawTabs(); fitView(end); lastSide=oneSide()?sideOf():0; paint(); clearLive();
  near.clear(); const tok=openTok; for(const q of [list[i-1],list[i+1]]) if(q&&i>=0) getInk(q.id).then(x=>{ if(tok===openTok&&cur===p) near.set(q.id,x); }).catch(()=>{});
}

/* ---------- 책장 넘기는 소리 ---------- */
// 녹음 파일 없이 기기에서 만든다. 종이가 쓸리는 소리에 끝에서 살짝 내려앉는 소리를 더한다
let ac=null, papers=[];
const soundOn=()=>pref.get('sound',true);
function wakeSound(){
  if(!soundOn()) return; const A=window.AudioContext||window.webkitAudioContext; if(!A) return;
  try{ if(!ac){ if(navigator.audioSession) navigator.audioSession.type='ambient'; ac=new A(); } if(ac.state!=='running') ac.resume().catch(()=>{}); }catch{}
}
for(const n of ['pointerup','keydown']) addEventListener(n,wakeSound,true); // 브라우저는 손이 닿은 뒤에만 소리를 허용한다
function makePaper(rate){
  const len=Math.floor(rate*.62), buf=ac.createBuffer(1,len,rate), d=buf.getChannelData(0), peak=.1+Math.random()*.06, land=.44+Math.random()*.05; let lo=0, lo2=0, hp=0, soft=0, crk=.5, aim=.5, top=0;
  for(let i=0;i<len;i++){
    const t=i/rate, w=Math.random()*2-1, sweep=1300+2600*Math.exp(-(((t-.2)/.16)**2)), k=1-Math.exp(-2*Math.PI*sweep/rate);
    lo+=(w-lo)*k; lo2+=(lo-lo2)*k; hp+=(lo2-hp)*(1-Math.exp(-2*Math.PI*450/rate)); soft+=(w-soft)*(1-Math.exp(-2*Math.PI*900/rate));
    if(i%Math.floor(rate/110)===0) aim=.25+Math.random()*.75; crk+=(aim-crk)*.012;
    const env=Math.min(1,t/.03)*(.35+.65*Math.exp(-(((t-peak-.08)/.13)**2)))*Math.max(0,1-(t/.56))**.8, tap=Math.exp(-(((t-land)/.022)**2));
    d[i]=(lo2-hp)*env*crk+soft*tap*.3; top=Math.max(top,Math.abs(d[i]));
  }
  const fade=Math.floor(rate*.03); for(let i=0;i<len;i++) d[i]*=.8/top*Math.min(1,(len-1-i)/fade); return buf;
}
function paperSound(){
  if(!soundOn()) return; wakeSound(); if(!ac) return;
  try{ if(!papers.length) papers=[0,1,2].map(()=>makePaper(ac.sampleRate)); const s=ac.createBufferSource(), v=ac.createGain(); s.buffer=papers[Math.floor(Math.random()*papers.length)]; s.playbackRate.value=.92+Math.random()*.18; v.gain.value=.3; s.connect(v).connect(ac.destination); s.start(); }catch{}
}

/* ---------- 책장 넘기기 ---------- */
// A=앞 페이지, B=뒤 페이지. 종이 한 장을 세로 띠로 잘라 휘어진 곡면 위에 놓고 원근을 준다.
const near=new Map(), flipC=$('#flip'), fc=flipC.getContext('2d');
let fl=null, glideR=0;
const flipOn=()=>pref.get('flip',true)&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
function neighbor(n){ const l=inGroup('all'); return l[l.indexOf(cur)+n]; }
// 한 쪽씩 볼 때는 펼침면 안에서도 왼쪽 쪽 → 오른쪽 쪽으로 한 장씩 넘긴다
const inside2=n=>oneSide()&&sideOf()===(n>0?0:1);
const canTurn=n=>inside2(n)||!!neighbor(n);
function beginFlip(n,v0){
  if(!flipOn()) return false;
  const one=oneSide(), solo=one||W===1000, same=inside2(n), h0=one?sideOf():0, p=same?cur:neighbor(n), its=same?items:p&&near.get(p.id); if(!its) return false;
  const h1=!solo?0:same?1-h0:n<0&&widthOf(p)>1000?1:0, c0=cur, W0=W, keep=view; cur=p; W=widthOf(p); view={s:1,x:0,y:0}; fitView(h1===1); const v1=view, one1=oneSide(), W1=W; cur=c0; W=W0; view=keep;
  if(solo?!(one1||W1===1000):one1||W1!==W) return false; // 보는 방식이 서로 다르면 효과 없이 연다
  endTyping(); flush(); cancelAnimationFrame(glideR);
  const w=solo?1000:W, q=Math.min(Math.max(v0.s,v1.s)*DPR,solo?2:2400/W), img=(pg,it,h)=>{ const c=document.createElement('canvas'); c.width=Math.round(w*q); c.height=Math.round(H*q); drawPage(c.getContext('2d'),pg,it,q,h*1000); return c; };
  const a=img(cur,items,h0), b=img(p,its,h1), cam=(v,h)=>({s:v.s,x:v.x+h*1000*v.s,y:v.y}); // h0, h1은 한 쪽씩 볼 때만 쓰고, 두 쪽을 함께 볼 때는 늘 0이다
  fl={n,p,its,same,h1,view1:v1,v0:cam(v0,h0),v1:cam(v1,h1),w,q,A:n>0?a:b,B:n>0?b:a,book:!solo,t:0,raf:0};
  if(flipC.width!==base.width||flipC.height!==base.height){ flipC.width=base.width; flipC.height=base.height; }
  drawFlip(0); flipC.hidden=false; base.style.visibility=live.style.visibility='hidden'; return true;
}
function drawFlip(t){
  fl.t=t; const {A,B,q,book,v0,v1}=fl, u=fl.n>0?t:1-t, e=t*t*(3-2*t), s=v0.s+(v1.s-v0.s)*e, vx=v0.x+(v1.x-v0.x)*e, vy=v0.y+(v1.y-v0.y)*e;
  const c=fc, hx=vx+(book?1000:0)*s, L=1000*s, HH=H*s, cy=SH/2, cx=SW/2, D=Math.max(SW,SH)*1.9;
  c.setTransform(DPR,0,0,DPR,0,0); c.clearRect(0,0,SW,SH); c.fillStyle='#aebbc2'; c.fillRect(vx-1,vy-1,fl.w*s+2,HH+2);
  const flat=(im,x0,w)=>c.drawImage(im,x0*q,0,w*q,H*q,vx+x0*s,vy,w*s,HH);
  if(book){ flat(A,0,1000); flat(B,1000,1000); } else flat(B,0,1000);
  // 떠 있는 종이가 아래 면에 드리우는 옅은 그늘
  const lift=Math.sin(Math.PI*u); if(lift>.01){
    const shade=(x0,x1,k)=>{ const g=c.createLinearGradient(x0,0,x1,0); g.addColorStop(0,`rgba(30,45,55,${k})`); g.addColorStop(1,'rgba(30,45,55,0)'); c.fillStyle=g; c.fillRect(Math.min(x0,x1),vy,Math.abs(x1-x0),HH); };
    shade(hx,hx+L*(.25+.75*(1-u)),.24*lift); if(book) shade(hx,hx-L*(.2+.8*u),.2*lift*u);
  }
  const N=56, ds=L/N; let X=0, Z=0; c.save(); if(!book&&u>.6) c.globalAlpha=Math.max(0,1-(u-.6)/.4);
  const px=(x,z)=>cx+(hx+x-cx)*D/(D-z);
  for(let k=0;k<N;k++){
    const f=Math.PI*u+1.15*lift*((k+.5)/N-.5), X2=X+Math.cos(f)*ds, Z2=Z+Math.sin(f)*ds, a=px(X,Z), b=px(X2,Z2), m=D/(D-(Z+Z2)/2), y=cy+(vy-cy)*m, h=HH*m, front=b>=a, x=Math.floor(Math.min(a,b)*DPR)/DPR, w=Math.max(1/DPR,Math.floor(Math.max(a,b)*DPR)/DPR-x), d=k*1000/N, dw=1000/N;
    if(front) c.drawImage(A,((book?1000:0)+d)*q,0,dw*q,H*q,x,y,w,h);
    else if(book) c.drawImage(B,(1000-d-dw)*q,0,dw*q,H*q,x,y,w,h);
    else { c.fillStyle='#fbfcfc'; c.fillRect(x,y,w,h); }
    const dark=(front?.2:.13)*(1-Math.abs(Math.cos(f)))+(front?0:.03*lift); if(dark>.004){ c.fillStyle=`rgba(35,50,60,${dark})`; c.fillRect(x,y,w,h); }
    X=X2; Z=Z2;
  }
  c.restore();
}
function runFlip(to,soft){ // to: 1이면 넘기고 0이면 제자리
  const f=fl, from=f.t, t0=performance.now(), ms=Math.max(180,(soft?520:720)*Math.abs(to-from)); f.to=to; f.drag=false; if(to===1) paperSound();
  const go=now=>{ if(fl!==f) return; const k=Math.min(1,Math.max(0,(now-t0)/ms)), e=soft?1-(1-k)**2.4:k<.5?2*k*k:1-(2-2*k)**2/2; if(k<1){ drawFlip(from+(to-from)*e); f.raf=requestAnimationFrame(go); } else endFlip(); };
  f.raf=requestAnimationFrame(go);
}
function hideFlip(){ cancelAnimationFrame(fl.raf); fl=null; render(); flipC.hidden=true; base.style.visibility=live.style.visibility=''; }
function endFlip(){ const f=fl; if(!f) return; if(f.to===1){ if(f.same){ view={...f.view1}; lastSide=f.h1; } else { openTok++; showPage(f.p,f.its,f.h1===1); } } hideFlip(); }
function dropFlip(){ if(fl) hideFlip(); }
function glide(x){ const a=view.x, t0=performance.now(), go=n=>{ const k=Math.min(1,Math.max(0,(n-t0)/260)); view.x=a+(x-a)*(1-(1-k)**3); clamp(); render(); if(k<1) glideR=requestAnimationFrame(go); }; cancelAnimationFrame(glideR); glideR=requestAnimationFrame(go); }
async function turn(n){
  if(!cur) return; if(fl) endFlip();
  if(inside2(n)){ if(beginFlip(n,view)) runFlip(1); else { paperSound(); lastSide=n>0?1:0; glide(n>0?rightX():12); } return; }
  const p=neighbor(n), c0=cur; if(!p) return;
  if(!near.has(p.id)&&flipOn()){ const x=await getInk(p.id); if(cur!==c0||fl) return; near.set(p.id,x); }
  if(beginFlip(n,view)) runFlip(1); else { paperSound(); openPage(p.id,n<0); }
}
async function addPages(list){
  await tx('readwrite',(a)=>{ list.forEach(p=>a.put(p)); }); pages.push(...list); tell();
  if(navigator.storage?.persist) navigator.storage.persist().catch(()=>{});
}
const make = (type,date,x={}) => ({id:uid(),type,date,v:LAYOUT,ws:type==='week'?1:type==='month'?pref.get('ws.month',0):0,created:Date.now()+(make.n=(make.n||0)+1)/1000,updated:Date.now(),order:0,...x});
const find = (type,date) => type==='year' ? pages.find(p=>p.type==='year'&&(p.v>=2?p.date<=date&&normDate('month',step('year',parse(p.date),1))>date:p.date.slice(0,4)===date.slice(0,4))) : type==='week' ? pages.find(p=>p.type==='week'&&p.date<=date&&key(shift(parse(p.date),6))>=date) : inGroup(type).find(p=>p.date===date);
async function goDate(type,date){
  const p=find(type,date); if(p) return openPage(p.id);
  if(type==='year') date=key(term0(parse(date)));
  const n=make(type,date), g=GROUPS.find(x=>x[0]===type)[1];
  toast(`${titleOf(n)} ${g} 페이지가 없습니다.`,'만들기',async()=>{ await safely(async()=>{ await addPages([n]); await openPage(n.id); }); });
}
// 달력의 날짜나 '오늘'을 누르면 일간, 없으면 그 주의 주간 페이지를 연다
function goDay(date){ const p=find('day',date)||find('week',date); return p?openPage(p.id):goDate('day',date); }
async function safely(f){ try{ await f(); }catch(e){ console.error(e); toast('작업을 마치지 못했습니다. 저장 공간을 확인한 뒤 다시 시도해 주세요.'); } }
/* ---------- 페이지 순서 ---------- */
const atMap=()=>new Map(pages.map(p=>[p.id,p.at?{...p.at}:null]));
const setAt=(p,at)=>{ if(at) p.at=at; else delete p.at; };
let atN=0; const stamp=()=>atN=Math.max(Date.now(),atN+1);
// 옮기거나 지울 페이지에 붙어 있던 페이지들을 제자리에 남도록 옆 페이지에 다시 붙인다
function detach(set){
  const l=book(), ch=[], by=new Map(pages.map(p=>[p.id,p]));
  const under=(q,c)=>{ for(let k=0,x=q;x&&x.at&&k<pages.length;k++){ if(x.at.to===c.id) return true; x=by.get(x.at.to); } return false; }; // c에 딸린 페이지에 c를 다시 붙이면 서로 물리므로 피한다
  l.forEach((c,i)=>{ if(set.has(c.id)||!c.at||!set.has(c.at.to)) return; const ok=q=>!set.has(q.id)&&!under(q,c), prev=l.slice(0,i).reverse().find(ok), next=l.slice(i+1).find(ok); setAt(c,prev?{to:prev.id,side:'a',n:stamp()}:next?{to:next.id,side:'b',n:stamp()}:null); ch.push(c); });
  return ch;
}
function arrange(ids,to,side){ // 메모리에서만 순서를 바꾼다
  const l=book(), set=new Set(ids), mv=l.filter(p=>set.has(p.id)); if(!mv.length||set.has(to)) return false;
  detach(set); let prev=to, sd=side; for(const p of mv){ setAt(p,{to:prev,side:sd,n:stamp()}); prev=p.id; sd='a'; }
  const want=book().map(p=>p.id).join(); // 원래 자리로 돌아온 페이지는 다시 자동 정렬에 맡긴다
  for(const p of mv){ const at=p.at; setAt(p,null); if(book().map(q=>q.id).join()!==want) setAt(p,at); }
  return true;
}
async function saveAt(before){ const ch=pages.filter(p=>JSON.stringify(p.at||null)!==JSON.stringify(before.get(p.id)||null)); if(ch.length) await tx('readwrite',a=>{ ch.forEach(p=>a.put(p)); }); tell(); syncOrder(); }
async function restoreAt(m){ const now=atMap(); pages.forEach(p=>{ if(m.has(p.id)) setAt(p,m.get(p.id)); }); await saveAt(now); }
function syncOrder(){ nos=null; near.clear(); const w=book(), k=w.indexOf(cur); hasP=k>0; hasN=k>=0&&k<w.length-1; for(const q of [w[k-1],w[k+1]]) if(q&&k>=0){ const c=cur; getInk(q.id).then(x=>{ if(cur===c) near.set(q.id,x); }).catch(()=>{}); } paint(); }
async function placePages(ids,to,side){
  await flush(); const old=atMap(); if(!arrange(ids,to,side)) return; await saveAt(old); refreshPanel(true);
  const t=pages.find(p=>p.id===to); toast(`${ids.length>1?ids.length+'장을':`'${titleOf(pages.find(p=>p.id===ids[0]))}'을(를)`} '${titleOf(t)}' ${side==='a'?'뒤로':'앞으로'} 옮겼습니다.`,'되돌리기',()=>safely(async()=>{ await restoreAt(old); refreshPanel(true); }));
}
function setGroups(o){ sortGroups(o); pref.set('groups',GROUPS.map(g=>g[0])); tell(); drawTabs(); syncOrder(); refreshPanel(true); }
function moveGroup(t,n){ const o=GROUPS.map(g=>g[0]), i=o.indexOf(t), j=i+n; if(j<0||j>=o.length) return; [o[i],o[j]]=[o[j],o[i]]; setGroups(o); }
async function removePages(ids){
  await flush(); const gone=[], set=new Set(ids), was=cur;
  for(const p of pages) if(set.has(p.id)) gone.push([p,await getInk(p.id)]);
  const ats=atMap(), ch=detach(set);
  let next=cur; if(cur&&set.has(cur.id)){ const l=inGroup('all'), i=l.indexOf(cur); next=l.slice(i+1).find(p=>!set.has(p.id))||l.slice(0,i).reverse().find(p=>!set.has(p.id))||pages.find(p=>!set.has(p.id))||null; }
  await tx('readwrite',(a,b)=>{ ids.forEach(i=>{ a.delete(i); b.delete(i); }); ch.forEach(p=>a.put(p)); });
  pages=pages.filter(p=>!set.has(p.id)); await syncer().removed(ids).catch(()=>{}); tell();
  if(next!==was){ dirty=false; } await openPage(next&&next.id); refreshPanel();
  toast(`${gone.length}장을 삭제했습니다.`,'되돌리기',()=>safely(async()=>{
    await tx('readwrite',(a,b)=>gone.forEach(([p,i])=>{ a.put(p); b.put({id:p.id,items:i}); })); await syncer().restored(ids).catch(()=>{});
    pages.push(...gone.map(g=>g[0])); await restoreAt(ats); await openPage(was&&set.has(was.id)?was.id:cur?cur.id:gone[0][0].id); refreshPanel();
  }),10000);
}
async function askRemove(ids){
  const one=ids.length===1&&pages.find(p=>p.id===ids[0]);
  await flush(); let wrote=0; if(!one) for(const id of ids) if((await getInk(id)).length) wrote++;
  if(await ask(one?`'${titleOf(one)}' 페이지를 삭제할까요?`:`${ids.length}장을 삭제할까요?`,one?'페이지와 그 위의 필기가 함께 지워집니다.':wrote?`이 중 ${wrote}장에는 필기가 있습니다. 필기도 함께 지워집니다.`:'모두 필기가 없는 페이지입니다.','삭제')) await safely(()=>removePages(ids));
}

/* ---------- 펜과 손가락 입력 ---------- */
let act=null, lastPen=0; const fingers=new Map();
const rect=()=>stage.getBoundingClientRect();
const toPage=(e,r)=>[(e.clientX-r.left-view.x)/view.s,(e.clientY-r.top-view.y)/view.s];
const rd=v=>Math.round(v*10)/10;
function cancelGesture(){ stopHold(); ring.hidden=true; if(act&&act.kind==='erase'&&act.changed){ items=act.before; paint(); } act=null; fingers.clear(); clearLive(); }

function startPan(){ const f=[...fingers.values()], r=rect(); act={kind:'pan',v:{...view},f0:f.map(a=>({x:a.x-r.left,y:a.y-r.top})),n:f.length,max:Math.max(f.length,act&&act.max||0),t:act&&act.t||Date.now(),moved:act&&act.moved||0,one:oneSide(),edge:W*view.s<=SW+2||oneSide()?3:0}; }

/* 글자를 쓰는 동안의 화면 이동. 한 손가락(펜, 마우스)으로 끌면 옮기고, 두 손가락으로 확대한다. 짧게 누르면 입력을 마친다 */
let tp=null, roam=false; // roam: 사용자가 화면을 옮겨 둔 상태. 다시 쓰기 시작할 때까지 쓰는 줄을 따라가지 않는다
function tpBase(){ const r=rect(); tp.v={...view}; tp.f0=[...tp.f.values()].map(a=>({x:a.x-r.left,y:a.y-r.top})); }
function roamed(zoom){ roam=true; typingAt.roam=true; if(zoom) typingAt.zoom=true; const w=W*view.s, h=H*view.s, k=120; view.x=Math.max(k-w,Math.min(SW-k,view.x)); view.y=Math.max(k-h,Math.min(seenBottom()-k,view.y)); paint(); placeTyping(); }
stage.addEventListener('pointerdown',e=>{
  if(!typingAt||e.target.closest('#tframe')) return; const onText=e.target.id==='typing', t=e.pointerType==='touch'; if(onText&&!t||e.button>0) return;
  if(e.pointerType==='pen') lastPen=Date.now(); else if(t&&Date.now()-lastPen<500) return; if(tp&&!t) return;
  if(!onText){ e.preventDefault(); keepAt=Date.now(); } hideMenu();
  if(!tp) tp={f:new Map(),t:Date.now(),moved:0,max:0,onText}; tp.f.set(e.pointerId,{x:e.clientX,y:e.clientY}); tp.max=Math.max(tp.max,tp.f.size); tpBase(); if(!onText) capture(e);
});
stage.addEventListener('pointermove',e=>{
  const f=tp&&tp.f.get(e.pointerId); if(!f) return; if(!typingAt){ tp=null; return; } f.x=e.clientX; f.y=e.clientY; const r=rect(), now=[...tp.f.values()].map(a=>({x:a.x-r.left,y:a.y-r.top})), o=tp.f0, two=now.length>1;
  if(!tp.on){ tp.moved=Math.max(tp.moved,Math.hypot(now[0].x-o[0].x,now[0].y-o[0].y)); if(!two&&tp.moved<9) return; if(tp.onText&&!two&&Date.now()-tp.t>350){ tp=null; return; } tp.on=true; capture(e); } // 글자 위에서 길게 누르면 평소처럼 글자를 고른다
  keepAt=Date.now(); view={...tp.v};
  if(two){ const d=a=>Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y)||1, mx=a=>(a[0].x+a[1].x)/2, my=a=>(a[0].y+a[1].y)/2; zoomAt(mx(o),my(o),d(now)/d(o)); view.x+=mx(now)-mx(o); view.y+=my(now)-my(o); }
  else { view.x+=now[0].x-o[0].x; view.y+=now[0].y-o[0].y; }
  roamed(two);
});
for(const n of ['pointerup','pointercancel']) stage.addEventListener(n,e=>{
  const a=tp; if(!a||!a.f.delete(e.pointerId)) return; if(e.pointerType==='pen') lastPen=Date.now(); if(a.f.size){ a.on=true; tpBase(); return; } tp=null; if(!typingAt) return;
  if(n==='pointerup'&&!a.on&&a.max===1&&!a.onText) endTyping(); else if(!a.onText||a.on){ keepAt=Date.now(); if(document.activeElement!==ta) ta.focus({preventScroll:true}); }
});

stage.addEventListener('pointerdown',e=>{
  if(!cur||typingAt||e.target.closest('#empty,#tframe')||e.target.id==='typing') return;
  cancelAnimationFrame(glideR); stopHold(); if(!ring.hidden&&!(act&&act.kind==='ring')){ ring.hidden=true; if(e.pointerType!=='touch'){ e.preventDefault(); return; } }
  if(e.pointerType==='mouse'&&e.button===2){ e.preventDefault(); openRing(e.clientX,e.clientY); return; }
  if(fl){ if(fl.drag){ if(e.pointerType==='touch'&&Date.now()-lastPen<500) return; dropFlip(); if(act) act.flip=false; } else endFlip(); }
  if(!$('#panel').hidden) closePanel(); hideMenu();
  if(e.button>0&&!(e.buttons&32)&&e.pointerType!=='pen') return;
  e.preventDefault();
  const touchP=e.pointerType==='touch', pen=e.pointerType==='pen';
  if(pen) lastPen=Date.now();
  if(touchP){
    if(Date.now()-lastPen<500||(act&&act.pen)) return;            // 펜을 쓰는 동안 닿은 손바닥은 무시
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(fingers.size>1||T.tool==='hand'||!T.finger&&!(T.tool==='text'&&textAt(e))){
      if(act&&act.kind!=='pan'){ const a=act; if(a.kind==='erase'&&a.changed) items=a.before; act=null; clearLive(); paint(); }
      startPan(); capture(e); return;
    }
  } else if(act&&act.kind==='pan'){ view={...act.v}; fingers.clear(); act=null; paint(); }
  else if(act) return;
  capture(e);
  const r=rect(), [x,y]=toPage(e,r); if(W>1000) lastSide=x>1000?1:0; const tool=(e.buttons&32)?'erase':T.tool; if(tool!=='hand'&&(pen||touchP&&T.finger)) armHold(e);
  if(tool==='hand'){ fingers.set(e.pointerId,{x:e.clientX,y:e.clientY}); act=null; startPan(); act.id=e.pointerId; return; }
  if(tool==='text'){ act={kind:'text',id:e.pointerId,pen,x,y,it:hitText(x,y),dx:0,dy:0}; return; }
  if(tool==='erase'){ act={kind:'erase',id:e.pointerId,pen,before:items,x,y,changed:false}; eraseTo(x,y); return; }
  const o=T[tool], pr=pen?(e.pressure||.3):.5;
  act={kind:'draw',id:e.pointerId,pen,r,lx:x,ly:y,lp:pr,rx:x,ry:y,it:{t:tool,c:o.c,w:o.w,p:[rd(x),rd(y),Math.round(pr*100)/100]}};
  drawLive();
});
function capture(e){ try{ stage.setPointerCapture(e.pointerId); }catch{} }
const hitText=(x,y)=>items.slice().reverse().find(i=>i.t==='text'&&inside(i,x,y));
const textAt=e=>hitText(...toPage(e,rect()));
const inside=(i,x,y)=>{ const b=info(i).b; return x>=b[0]-8&&x<=b[2]+8&&y>=b[1]-6&&y<=b[3]+6; };

stage.addEventListener('pointermove',e=>{
  if(e.pointerType==='pen') lastPen=Date.now();
  if(!act) return; moveHold(e);
  if(act.kind==='ring'){ if(e.pointerId===act.id){ const b=ringAt(e); ring.querySelectorAll('button').forEach(q=>q.classList.toggle('on',q===b)); } return; }
  if(act.kind==='pan'){
    const f=fingers.get(e.pointerId); if(!f) return; f.x=e.clientX; f.y=e.clientY;
    const r=rect(), now=[...fingers.values()].map(a=>({x:a.x-r.left,y:a.y-r.top})), o=act.f0; view={...act.v};
    if(now.length>1){ const d=(a)=>Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y)||1, m0={x:(o[0].x+o[1].x)/2,y:(o[0].y+o[1].y)/2}, m1={x:(now[0].x+now[1].x)/2,y:(now[0].y+now[1].y)/2}; zoomAt(m0.x,m0.y,d(now)/d(o)); view.x+=m1.x-m0.x; view.y+=m1.y-m0.y; act.moved=99; }
    else { const dx=now[0].x-o[0].x, dy=now[0].y-o[0].y; act.dx=dx; act.dy=dy; act.moved=Math.max(act.moved,Math.hypot(dx,dy));
      if(!act.flip&&act.max===1&&Math.abs(dx)>16&&Math.abs(dx)>1.6*Math.abs(dy)&&act.edge&(dx<0?2:1)&&canTurn(dx<0?1:-1)&&beginFlip(dx<0?1:-1,act.v)){ act.flip=true; fl.drag=true; }
      if(act.flip&&fl){ const d=Math.max(0,-dx*fl.n-16), w=Math.min(SW*.75,(fl.book?1.7:1.1)*1000*act.v.s); act.vel=(act.vel||0)*.6+(d-(act.d||0))/Math.max(1,e.timeStamp-(act.ts||e.timeStamp-16))*.4; act.d=d; act.ts=e.timeStamp; view={...act.v}; const t=Math.min(.97,d/w); cancelAnimationFrame(fl.raf); fl.raf=requestAnimationFrame(()=>{ if(fl&&fl.drag) drawFlip(t); }); return; }
      if(!act.one) view.x+=dx; view.y+=dy; }
    clamp(); paint(); return;
  }
  if(e.pointerId!==act.id) return;
  if(act.kind==='text'){ const [x,y]=toPage(e,rect()); if(act.it&&(act.drag||Math.hypot(x-act.x,y-act.y)>6)){ act.drag=true; act.dx=x-act.x; act.dy=y-act.y; editing=act.it; paint(); clearLive(); xf(lc); drawItem(lc,{...act.it,x:act.it.x+act.dx,y:act.it.y+act.dy}); } return; }
  let evs=e.getCoalescedEvents?e.getCoalescedEvents():[]; if(!evs.length) evs=[e];
  if(act.kind==='erase'){ const r=rect(); for(const v of evs){ const [x,y]=toPage(v,r); eraseTo(x,y); } return; }
  for(const v of evs){
    const [x,y]=toPage(v,act.r); act.rx=x; act.ry=y;
    act.lx+=(x-act.lx)*.62; act.ly+=(y-act.ly)*.62; act.lp+=((act.pen?v.pressure:.5)-act.lp)*.4; addPoint(act.lx,act.ly,act.lp,1.2);
  }
  drawLive();
});
function addPoint(x,y,p,min){ const a=act.it.p, n=a.length; if(Math.hypot(x-a[n-3],y-a[n-2])<min/Math.max(1,view.s)) return; a.push(rd(x),rd(y),Math.round(p*100)/100); }
let lraf=0;
function drawLive(){ if(lraf) return; lraf=requestAnimationFrame(()=>{ lraf=0; if(!act||act.kind!=='draw') return; clearLive(); live.style.mixBlendMode=act.it.t==='mark'?'multiply':'normal'; xf(lc); lc.beginPath(); lc.save(); lc.rect(0,0,W,H); lc.clip(); memo.delete(act.it); drawItem(lc,act.it); lc.restore(); }); }

function up(e){
  if(e.pointerType==='pen') lastPen=Date.now();
  const a=act; stopHold();
  if(a&&a.kind==='ring'){ if(e.pointerId===a.id){ act=null; const b=e.type==='pointerup'&&ringAt(e); if(b) pickRing(b.dataset.k); } return; } // 댄 채로 끌어가 떼면 바로 고르고, 그냥 떼면 펼쳐 둔다
  if(a&&a.kind==='pan'){
    if(!fingers.delete(e.pointerId)) return;
    if(a.flip&&fl&&fl.drag){ act=null; fingers.clear(); cancelAnimationFrame(fl.raf); runFlip(e.type!=='pointercancel'&&(fl.t>.28||a.vel>.45)&&a.vel>-.3?1:0,true); return; }
    if(fingers.size){ startPan(); return; }
    act=null; clamp(); paint();
    if(e.type==='pointercancel') return;
    if(a.max===1&&a.moved<9&&Date.now()-a.t<450){ const [x,y]=toPage(e,rect()); if(tapCheck(x,y)) return; if(T.tool==='text'){ if(x>0&&x<W&&y>0&&y<H) type(null,x,y); } else tap(e); return; }
    if(a.max===1&&Math.abs(a.dx||0)>90&&Math.abs(a.dx)>2*Math.abs(a.dy||0)&&a.edge&(a.dx<0?2:1)) turn(a.dx<0?1:-1);
    else if(oneSide()){ lastSide=sideOf(); const x=lastSide?rightX():12; if(Math.abs(view.x-x)>1) glide(x); } // 두 손가락으로 움직인 뒤에도 한 쪽에 맞춘다
    return;
  }
  fingers.delete(e.pointerId);
  if(!a||e.pointerId!==a.id) return;
  if(e.type==='pointercancel'&&a.kind!=='erase'&&a.kind!=='draw'){ act=null; editing=null; clearLive(); paint(); return; }
  if(a.kind==='draw'){
    if(a.it.p.length>3||e.type!=='pointercancel'){
      if(a.it.p.length>3) addPoint(a.rx,a.ry,a.lp,.6); memo.delete(a.it); act=null;
      const b=info(a.it).b; if(b[2]>0&&b[0]<W&&b[3]>0&&b[1]<H){ commit(items.concat(a.it)); if(raf) render(); else { xf(bc); bc.save(); bc.beginPath(); bc.rect(0,0,W,H); bc.clip(); drawItem(bc,a.it); bc.restore(); } }
    }
    act=null; clearLive();
  } else if(a.kind==='erase'){ act=null; clearLive(); if(a.changed){ const n=items; items=a.before; commit(n); } }
  else { act=null; editing=null; clearLive();
    if(a.drag){ commit(items.map(i=>i===a.it?{...i,m:W>1000&&i.x+a.dx<1000?970:W-30,x:rd(Math.max(0,Math.min(W-40,i.x+a.dx))),y:rd(Math.max(0,Math.min(H-30,i.y+a.dy)))}:i)); paint(); }
    else if(!tapCheck(a.x,a.y)) type(a.it,a.x,a.y); }
}
stage.addEventListener('pointerup',up); stage.addEventListener('pointercancel',up);
// iPad 사파리가 펜 입력을 스크롤이나 확대로 가로채지 않게 한다.
for(const n of ['touchstart','touchmove']) stage.addEventListener(n,e=>{ if(e.target===base) e.preventDefault(); },{passive:false});
for(const n of ['gesturestart','contextmenu','dblclick']) document.addEventListener(n,e=>{ if(!e.target.closest('input,textarea')) e.preventDefault(); });
stage.addEventListener('wheel',e=>{ if(!cur) return; e.preventDefault(); const r=rect(), z=e.ctrlKey||e.metaKey; if(z) zoomAt(e.clientX-r.left,e.clientY-r.top,Math.exp(-e.deltaY*.006)); else { view.x-=e.deltaX; view.y-=e.deltaY; } if(typingAt) return roamed(z); clamp(); paint(); },{passive:false});
function tap(e){ const [x,y]=toPage(e,rect()); const h=hits.find(h=>x>=h.x&&x<=h.x+h.w&&y>=h.y&&y<=h.y+h.h); if(h) h.type==='day'&&cur.type!=='week'?goDay(h.date):goDate(h.type,h.date); }

/* 펜촉 둘레 도구: 펜을 한곳에 잠깐 대고 있으면 펼쳐진다 (웹에서는 애플펜슬의 쥐기·두 번 탭 신호를 받을 수 없다) */
const ring=$('#ring'), RING=[['pen','펜'],['mark','형광펜'],['erase','지우개'],['text','글자'],['redo','다시 하기'],['undo','되돌리기']];
let holdT=0, holdAt=null;
function armHold(e){ clearTimeout(holdT); holdAt={x:e.clientX,y:e.clientY}; holdT=setTimeout(()=>{ const a=act; if(!a||(a.kind!=='draw'&&a.kind!=='erase'&&a.kind!=='text')) return; if(a.kind==='erase'&&a.changed) items=a.before; editing=null; clearLive(); paint(); act={kind:'ring',id:a.id,pen:a.pen,moved:false}; openRing(holdAt.x,holdAt.y); },520); }
function moveHold(e){ if(holdT&&holdAt&&Math.hypot(e.clientX-holdAt.x,e.clientY-holdAt.y)>5) stopHold(); }
function stopHold(){ clearTimeout(holdT); holdT=0; }
function openRing(cx,cy){
  const r=app.getBoundingClientRect(), m=94, x=Math.max(m,Math.min(r.width-m,cx-r.left)), y=Math.max(m,Math.min(r.height-m,cy-r.top));
  ring.style.left=x+'px'; ring.style.top=y+'px'; ring.hidden=false;
  ring.replaceChildren(...RING.map(([k,n],i)=>{ const b=el('button','ib'), t=-Math.PI/2+i*Math.PI/3; b.dataset.k=k; b.setAttribute('aria-label',n); b.style.left=Math.cos(t)*62+'px'; b.style.top=Math.sin(t)*62+'px'; b.innerHTML=`<svg><use href="#i-${k}"/></svg>`; b.setAttribute('aria-pressed',k===T.tool); if(k==='undo') b.disabled=!undoS.length; if(k==='redo') b.disabled=!redoS.length; b.onclick=()=>pickRing(k); return b; }));
}
function pickRing(k){ ring.hidden=true; if(k==='undo') undo(); else if(k==='redo') redo(); else { T.tool=k; saveT(); drawTools(); } }
const ringAt=e=>{ const b=document.elementFromPoint(e.clientX,e.clientY)?.closest('#ring button'); return b&&!b.disabled?b:null; };

/* 지우개 */
function eraseTo(x,y){
  const r=T.erase.w/Math.min(1.5,Math.max(.6,view.s)), n=Math.max(1,Math.ceil(Math.hypot(x-act.x,y-act.y)/(r*.7))), x0=act.x,y0=act.y; let ch=false;
  for(let i=1;i<=n;i++) if(eraseAt(x0+(x-x0)*i/n,y0+(y-y0)*i/n,r)) ch=true;
  act.x=x; act.y=y; if(ch){ act.changed=true; paint(); }
  clearLive(); xf(lc); live.style.mixBlendMode='normal'; lc.strokeStyle='#566773'; lc.lineWidth=1.2/view.s; lc.beginPath(); lc.arc(x,y,r,0,7); lc.stroke();
}
function segDist(px,py,ax,ay,bx,by){ const dx=bx-ax,dy=by-ay,L=dx*dx+dy*dy,t=L?Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/L)):0; return Math.hypot(px-ax-t*dx,py-ay-t*dy); }
function eraseAt(x,y,r){
  let ch=false; const out=[];
  for(const it of items){
    const b=info(it).b;
    if(x<b[0]-r||x>b[2]+r||y<b[1]-r||y>b[3]+r){ out.push(it); continue; }
    if(it.t==='text'){ ch=true; continue; }
    const p=it.p, R=r+(it.t==='mark'?it.w/2:it.w/3); let near=p.length===3&&Math.hypot(p[0]-x,p[1]-y)<R;
    for(let i=3;i<p.length&&!near;i+=3) near=segDist(x,y,p[i-3],p[i-2],p[i],p[i+1])<R;
    if(!near){ out.push(it); continue; }
    ch=true; if(T.erase.mode==='whole') continue;
    let run=[]; const push=()=>{ if(run.length>=6) out.push({...it,p:run}); run=[]; };
    const put=(a,c,d)=>{ if(Math.hypot(a-x,c-y)<R) push(); else run.push(rd(a),rd(c),d); };
    put(p[0],p[1],p[2]);
    for(let i=3;i<p.length;i+=3){ const a=p[i-3],c=p[i-2],dx=p[i]-a,dy=p[i+1]-c,k=segDist(x,y,a,c,p[i],p[i+1])<R?Math.max(1,Math.ceil(Math.hypot(dx,dy)/2)):1; for(let j=1;j<=k;j++) put(a+dx*j/k,c+dy*j/k,p[i+2]); }
    push();
  }
  if(ch) items=out; return ch;
}

/* 글자 입력 */
const ta=$('#typing'), tbar=$('#tbar'), tframe=$('#tframe'); let typingAt=null, keepAt=0, viewWas=null, tpos=pref.get('tbar',null), tgrip=null, tgAt=0, tgDone=0; // tpos: 옮겨 둔 글자 메뉴 자리(화면에 대한 비율), 없으면 자동
const TSIZE=[12,14,16,18,21,24,28,32,36,42,50,60,72,90,110], TBG=['','#fff3b0','#d9f0d3','#d8eaf7','#fbdde3','#e7eaec'], VV=window.visualViewport;
// 체크 상자를 누르면 완료 표시가 바뀐다. 어느 도구를 쓰고 있든 손가락으로 누를 수 있다
function tapCheck(x,y){
  const it=hitText(x,y); if(!it) return false; const m=info(it), i=Math.floor((y-it.y)/(it.w*LH)), o=m.lines[i]; if(!o||!o.ck) return false;
  mctx.font=fontOf(it); const n=mctx.measureText(o.l).width, bw=boxW(it), x0=it.x+(it.al==='c'?(bw-n)/2:it.al==='r'?bw-n:0); if(x<x0-14||x>x0+Math.max(it.w*1.25,30)) return false;
  commit(items.map(q=>q===it?{...it,text:it.text.slice(0,o.at)+(o.done?'☐':'☑')+it.text.slice(o.at+1)}:q)); paint(); return true;
}
function type(it,x,y){
  const S=T.text, o=it?{...it}:{t:'text',c:S.c,w:S.w,x:rd(Math.max(20,Math.min(W-90,x))),y:rd(Math.max(0,y-S.w*.7)),m:W>1000&&x<1000?970:W-30,text:''}; if(!it) for(const k of ['b','ff']) if(S[k]) o[k]=S[k];
  typingAt={it,o}; editing=it||null; viewWas={...view}; roam=false;
  if(o.w*view.s<15){ // 휴대폰처럼 글자가 아주 작게 보이면 쓰는 동안만 크게 본다
    const s=Math.min(6,16/o.w); view={s,x:Math.max(Math.min(16,SW-60-W*s),Math.min(16,16-(o.x-30)*s)),y:SH*.3-o.y*s};
  }
  ta.value=o.text; ta.hidden=false; drawTbar(); tbar.hidden=tframe.hidden=false; ta.focus({preventScroll:true}); if(!it) ta.setSelectionRange(0,0); placeTyping(); paint();
}
// 화면 키보드에 가려지지 않은 아래쪽 끝(종이 영역 기준)
function seenBottom(){ const r=rect(); return VV?Math.min(r.height,VV.offsetTop+VV.height-r.top):r.height; }
function placeTyping(){
  if(!typingAt) return; const o=typingAt.o, s=view.s, ar=app.getBoundingClientRect(), sr=rect(), ox=sr.left-ar.left, oy=sr.top-ar.top;
  Object.assign(ta.style,{width:boxW(o)*s+'px',fontSize:o.w*s+'px',color:o.c,fontFamily:famOf(o),fontWeight:o.b?700:400,textAlign:o.al==='c'?'center':o.al==='r'?'right':'left',textDecoration:[o.u&&'underline',o.s&&'line-through'].filter(Boolean).join(' ')||'none',background:o.bg||'none',height:'0'});
  const h=Math.max(ta.scrollHeight,o.w*LH*s), vb=seenBottom(), small=ar.width<620, kb=vb<sr.height-60||small;
  tbar.classList.toggle('dock',kb); tbar.classList.toggle('small',small); tbar.style.left='0px'; tbar.style.width=small?ar.width+'px':Math.min(ar.width-16,660)+'px';
  // 쓰는 줄이 키보드나 도구 줄에 가려지면 종이를 위로 올린다
  const lh=o.w*LH*s, end=view.y+o.y*s+wrap({...o,text:ta.value.slice(0,ta.selectionEnd)}).length*lh, bh=tbar.offsetHeight, bw=tbar.offsetWidth; let bx=0, by=0, d=0;
  if(tpos){ // 사용자가 옮긴 자리. 쓰는 줄이 메뉴에 가리면 종이를 움직인다
    bx=small?0:Math.max(8,Math.min(ar.width-bw-8,tpos.x*ar.width)); by=Math.max(oy+4,Math.min(oy+vb-bh-4,tpos.y*ar.height)); const t=by-oy, L=ox+view.x+o.x*s;
    if(end>vb-12) d=vb-12-end; if(L<bx+bw&&L+boxW(o)*s>bx&&end+d>t-14&&end+d-lh<t+bh+30) d=(t>2*lh+24?t-14:t+bh+30+lh)-end;
  } else if(end>vb-(kb?bh+14:12)) d=vb-(kb?bh+14:12)-end;
  if(end+d<lh+8&&!(tpos&&d>0)) d=lh+8-end; if(d&&!tgrip&&!roam){ view.y+=d; paint(); } stage.scrollTop=stage.scrollLeft=0;
  if(!tgrip&&!roam){ // 옆으로도 쓰는 글자가 보이게 한다
    const row=wrap({...o,text:ta.value.slice(0,ta.selectionEnd)}).at(-1).l; mctx.font=fontOf(o); const n=mctx.measureText(row).width, cx=view.x+(o.x+(o.al==='c'?(boxW(o)+n)/2:o.al==='r'?boxW(o):n))*s, m=Math.min(60,sr.width*.12);
    const e=cx>sr.width-m?sr.width-m-cx:cx<m/2?Math.min(m*2,16+n*s)-cx:0; if(e){ view.x+=e; paint(); }
  }
  const L=view.x+o.x*s, Y=view.y+o.y*s, w=boxW(o)*s; Object.assign(ta.style,{left:L+'px',top:Y+'px',height:h+'px'});
  Object.assign(tframe.style,{left:L-8+'px',top:Y-6+'px',width:w+16+'px',height:h+12+'px'});
  tframe.firstElementChild.style.left=(Math.max(L-8,0)+Math.min(L+w+8,sr.width-46))/2-L+8-20+'px'; // 옮기기 점: 화면에 보이는 글상자의 가운데 위
  if(tpos){ tbar.style.left=bx+'px'; tbar.style.top=by+'px'; }
  else if(kb){ tbar.style.left=(ar.width-tbar.offsetWidth)/2+'px'; tbar.style.top=oy+vb-tbar.offsetHeight+'px'; }
  else { const up=Math.min(oy+Y-bh-34,oy+vb-bh-8); tbar.style.left=Math.max(8,Math.min(ox+sr.width-tbar.offsetWidth-8,ox+L-8))+'px'; tbar.style.top=(up>oy+4?up:Math.max(oy+4,Math.min(oy+vb-bh-8,oy+Y+h+14)))+'px'; }
}
function setText(k,v){ const o=typingAt&&typingAt.o; if(!o) return; if(v) o[k]=v; else delete o[k]; if(['b','ff','c','w'].includes(k)){ if(v) T.text[k]=v; else delete T.text[k]; saveT(); } if((k==='al'&&v||k==='bg'&&v)&&!o.bw&&!ta.value) o.bw=Math.min(boxW(o),420); drawTbar(); placeTyping(); if(k==='c'||k==='w') drawTools(); }
function drawTbar(){
  const o=typingAt.o; let grp; const gap=()=>tbar.append(grp=el('div')); tbar.replaceChildren(); gap(); // 묶음(div)마다 통째로 줄이 바뀐다
  const b=(txt,label,fn,on,cls)=>{ const e=el('button',cls||'',txt); e.type='button'; e.setAttribute('aria-label',label); e.title=label; if(on!==undefined) e.setAttribute('aria-pressed',!!on); e.onclick=()=>{ keepAt=Date.now(); fn(); if(typingAt) ta.focus({preventScroll:true}); }; grp.append(e); return e; };
  const step=n=>{ const i=n>0?TSIZE.findIndex(z=>z>o.w):TSIZE.length-1-[...TSIZE].reverse().findIndex(z=>z<o.w); if(TSIZE[i]&&(n>0?TSIZE[i]>o.w:TSIZE[i]<o.w)) setText('w',TSIZE[i]); };
  b('','메뉴 옮기기. 두 번 누르면 자동 위치',()=>{},undefined,'tg').innerHTML='<svg><use href="#i-grip"/></svg>'; b('완료','글자 입력 마치기',endTyping,undefined,'ok'); gap();
  b('−','글자 작게',()=>step(-1)); grp.append(el('span','',String(Math.round(o.w)))); b('+','글자 크게',()=>step(1)); gap();
  b('가','굵게',()=>setText('b',o.b?0:1),o.b,'fb'); b('가','밑줄',()=>setText('u',o.u?0:1),o.u,'fu'); b('가','취소선',()=>setText('s',o.s?0:1),o.s,'fs'); b(o.ff==='s'?'명조':'고딕','글꼴 바꾸기',()=>setText('ff',o.ff==='s'?'':'s')); gap();
  b('복제','같은 글상자 하나 더',()=>{ const v={...o,text:ta.value}; endTyping(); if(!v.text.trim()) return; const n={...v,x:rd(Math.min(W-90,v.x+24)),y:rd(Math.min(H-40,v.y+wrap(v).length*v.w*LH+16))}; if(n.bw===undefined) n.m=W>1000&&n.x<1000?970:W-30; commit(items.concat(n)); type(n); });
  b('삭제','이 글상자 지우기',()=>{ ta.value=''; endTyping(); },undefined,'bad'); gap();
  OPT.text.c.concat('#7a4a9e').forEach((c,i)=>{ const e=b('',['검정','파랑','빨강','초록','보라'][i],()=>setText('c',c),o.c===c,'dot'); e.style.setProperty('--c',c); }); gap();
  TBG.forEach((c,i)=>{ const e=b('',['배경 없음','노랑 배경','연두 배경','하늘 배경','분홍 배경','회색 배경'][i],()=>setText('bg',c),(o.bg||'')===c,'sq'+(c?'':' none')); e.style.setProperty('--c',c||'#fff'); }); gap();
  b('☐','체크 목록',()=>listLines('☐ ')).append(el('em','','할 일')); b('•','글머리표',()=>listLines('• ')).append(el('em','','목록')); b('1.','번호 목록',()=>listLines('1. ')).append(el('em','','번호')); gap();
  for(const [k,ic,n] of [['','i-al','왼쪽 정렬'],['c','i-ac','가운데 정렬'],['r','i-ar','오른쪽 정렬']]){ const e=b('',n,()=>setText('al',k),(o.al||'')===k); e.innerHTML=`<svg><use href="#${ic}"/></svg>`; } gap();
  b('날짜','오늘 날짜 넣기',()=>{ const d=new Date(); putText(`${d.getFullYear()}. ${d.getMonth()+1}. ${d.getDate()}. (${WD[d.getDay()]})`); }); b('시각','지금 시각 넣기',()=>{ const d=new Date(); putText(`${pad(d.getHours())}:${pad(d.getMinutes())}`); });
}
function putText(t){ roam=false; ta.setRangeText(t,ta.selectionStart,ta.selectionEnd,'end'); placeTyping(); }
const MARK=/^(☐ ?|☑ ?|• ?|\d+\. )/;
function listLines(m){ // 고른 줄의 머리표를 넣거나, 이미 같은 머리표면 뺀다
  const v=ta.value, a=v.lastIndexOf('\n',ta.selectionStart-1)+1; let z=v.indexOf('\n',ta.selectionEnd); if(z<0) z=v.length;
  const L=v.slice(a,z).split('\n'), kind=l=>/^[☐☑]/.test(l)?'☐ ':/^•/.test(l)?'• ':/^\d+\. /.test(l)?'1. ':'', all=L.every(l=>kind(l)===m), out=L.map((l,i)=>(all?'':m==='1. '?`${i+1}. `:m)+l.replace(MARK,'')).join('\n');
  ta.setRangeText(out,a,z,'end'); placeTyping();
}
// 목록에서 줄을 바꾸면 머리표를 이어 주고, 빈 항목에서 줄을 바꾸면 목록을 끝낸다
ta.addEventListener('beforeinput',e=>{
  if(e.isComposing||!(e.inputType==='insertLineBreak'||e.inputType==='insertParagraph'||e.data==='\n')) return; const v=ta.value, s=ta.selectionStart, a=v.lastIndexOf('\n',s-1)+1, l=v.slice(a,s), m=l.match(MARK); if(!m||s!==ta.selectionEnd) return;
  e.preventDefault(); if(l===m[0]&&(v[s]===undefined||v[s]==='\n')) ta.setRangeText('',a,s,'end'); else putText('\n'+(/^\d/.test(m[0])?`${parseInt(m[0])+1}. `:m[0].replace('☑','☐'))); placeTyping();
});
ta.addEventListener('input',()=>{ roam=false; placeTyping(); }); document.addEventListener('selectionchange',()=>{ if(typingAt&&document.activeElement===ta) placeTyping(); });
if(VV) for(const n of ['resize','scroll']) VV.addEventListener(n,()=>requestAnimationFrame(placeTyping));
new ResizeObserver(()=>requestAnimationFrame(placeTyping)).observe(stage);
// 도구 줄을 누르는 동안에는 입력을 끝내지 않는다
for(const n of ['pointerdown','mousedown']) for(const q of [tbar,$('#opts')]) q.addEventListener(n,e=>{ if(typingAt&&!e.target.closest('input')){ keepAt=Date.now(); if(n==='mousedown') e.preventDefault(); } });
ta.addEventListener('blur',()=>setTimeout(()=>{ if(!typingAt||document.activeElement===ta) return; if(Date.now()-keepAt<700&&!document.hidden) ta.focus({preventScroll:true}); else endTyping(); },0));
stage.addEventListener('touchend',()=>{ if(typingAt&&document.activeElement!==ta) ta.focus({preventScroll:true}); }); // 사파리는 손을 뗄 때만 키보드를 띄워 준다
ta.addEventListener('keydown',e=>{ if(!/^(Control|Meta|Shift|Alt)$/.test(e.key)) roam=false; if(e.key==='Escape'&&!e.isComposing) endTyping(); const k=e.key.toLowerCase(); if((e.ctrlKey||e.metaKey)&&(k==='b'||k==='u')){ e.preventDefault(); const f=k; setText(f,typingAt.o[f]?0:1); } e.stopPropagation(); });
// 글자 메뉴 옮기기. 어디를 잡고 끌어도 움직이고, 손잡이를 두 번 누르면 자동 위치로 돌아간다
tbar.addEventListener('pointerdown',e=>{ tgDone=0; if(!typingAt||e.button>0) return; const q=tbar.getBoundingClientRect(); tgrip={id:e.pointerId,x:e.clientX,y:e.clientY,dx:e.clientX-q.left,dy:e.clientY-q.top,on:false,knob:!!e.target.closest('.tg')}; });
tbar.addEventListener('click',e=>{ if(Date.now()-tgDone<350){ e.stopPropagation(); e.preventDefault(); if(typingAt) ta.focus({preventScroll:true}); } },true); // 끌고 난 뒤에는 단추가 눌리지 않게
addEventListener('pointermove',e=>{ const g=tgrip; if(!g||e.pointerId!==g.id||!typingAt) return; keepAt=Date.now(); if(!g.on&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<(g.knob?6:12)) return; g.on=true; const a=app.getBoundingClientRect(); tpos={x:(e.clientX-g.dx-a.left)/a.width,y:(e.clientY-g.dy-a.top)/a.height}; placeTyping(); });
function dropTbar(e){ const g=tgrip; if(!g||e.pointerId!==g.id) return; tgrip=null; keepAt=Date.now(); const a=app.getBoundingClientRect();
  if(g.on){ tgAt=0; tgDone=Date.now(); tpos={x:tbar.offsetLeft/a.width,y:tbar.offsetTop/a.height}; pref.set('tbar',tpos); } else if(!g.knob) tgAt=0; else if(Date.now()-tgAt<400){ tgAt=0; tpos=null; pref.set('tbar',null); } else tgAt=Date.now();
  if(typingAt){ placeTyping(); ta.focus({preventScroll:true}); } }
addEventListener('pointerup',dropTbar); addEventListener('pointercancel',dropTbar);
// 틀의 손잡이: 가운데 위는 옮기기, 오른쪽은 너비
tframe.addEventListener('pointerdown',e=>{
  const h=e.target.closest('b'); if(!h||!typingAt) return; e.preventDefault(); e.stopPropagation(); keepAt=Date.now(); const o=typingAt.o, x0=e.clientX, y0=e.clientY, ox=o.x, oy=o.y, w0=boxW(o), size=h.dataset.h==='w', id=e.pointerId; try{ h.setPointerCapture(id); }catch{}
  const mv=v=>{ if(v.pointerId!==id||!typingAt) return; keepAt=Date.now(); const dx=(v.clientX-x0)/view.s, dy=(v.clientY-y0)/view.s; if(size) o.bw=rd(Math.max(60,Math.min(W-o.x-10,w0+dx))); else { o.x=rd(Math.max(8,Math.min(W-60,ox+dx))); o.y=rd(Math.max(0,Math.min(H-30,oy+dy))); if(!o.bw) o.m=W>1000&&o.x<1000?970:W-30; } placeTyping(); };
  const end=v=>{ if(v.pointerId!==id) return; h.removeEventListener('pointermove',mv); h.removeEventListener('pointerup',end); h.removeEventListener('pointercancel',end); if(typingAt) ta.focus({preventScroll:true}); };
  h.addEventListener('pointermove',mv); h.addEventListener('pointerup',end); h.addEventListener('pointercancel',end);
});
function endTyping(){
  if(!typingAt) return; const {it,o,roam:went,zoom}=typingAt, v=ta.value.replace(/\s+$/,''); typingAt=null; editing=null; ta.hidden=tbar.hidden=tframe.hidden=true; if(document.activeElement===ta) ta.blur();
  tp=null; if(viewWas){ // 쓰면서 화면을 옮겼으면 그 자리에 두고, 아니면 쓰기 전 화면으로 돌아간다
    if(!(went&&(zoom||view.s===viewWas.s))) view=viewWas; else { clamp(); if(oneSide()){ lastSide=sideOf(); view.x=lastSide?rightX():12; } } viewWas=null; }
  const n={...o,text:v}; if(it){ if(!v) commit(items.filter(i=>i!==it)); else if(JSON.stringify(n)!==JSON.stringify(it)) commit(items.map(i=>i===it?n:i)); } else if(v) commit(items.concat(n));
  flush();
  if(stage.clientWidth!==SW||stage.clientHeight!==SH) requestAnimationFrame(()=>resize(stage.clientWidth,stage.clientHeight)); paint();
}

/* ---------- 도구 막대 ---------- */
function el(tag,cls,txt){ const e=document.createElement(tag); if(cls) e.className=cls; if(txt!=null) e.textContent=txt; return e; }
function drawTools(){
  document.querySelectorAll('[data-tool].ib').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tool===T.tool));
  $('#finger').setAttribute('aria-pressed',T.finger); stage.dataset.tool=T.tool;
  queueMicrotask(placeTools); // 도구에 따라 막대 길이가 달라지므로 화면 안에 다시 맞춘다
  const box=$('#opts'), o=OPT[T.tool], v=T[T.tool]; box.replaceChildren(); if(!o) return;
  const btn=(cls,label,on,fn,style,val)=>{ const b=el('button',cls); b.setAttribute('aria-label',label); b.setAttribute('aria-pressed',on); const i=el('i'); i.style.setProperty(style,val); b.append(i); b.onclick=()=>{ if(typingAt&&T.tool==='text'){ const z={...T.text}; fn(); for(const k of ['c','w']) if(z[k]!==T.text[k]) setText(k,T.text[k]); saveT(); ta.focus({preventScroll:true}); return; } endTyping(); fn(); saveT(); drawTools(); }; box.append(b); return b; };
  if(T.tool==='erase') for(const [k,n] of [['part','닿은 부분만'],['whole','획 전체']]){ const b=el('button','seg',n); b.setAttribute('aria-pressed',v.mode===k); b.onclick=()=>{ v.mode=k; saveT(); drawTools(); }; box.append(b); }
  if(o.c){ const names=T.tool==='mark'?['노랑','연두','분홍','하늘']:['검정','파랑','빨강','초록','보라'];
    o.c.forEach((c,i)=>btn('sw',names[i],v.c===c,()=>v.c=c,'--c',c));
    const l=el('label','sw any'), i=el('i'), inp=el('input'); inp.type='color'; inp.value=v.c; inp.setAttribute('aria-label','다른 색 고르기'); if(!o.c.includes(v.c)){ i.style.background=v.c; l.setAttribute('aria-pressed',true); }
    inp.oninput=()=>{ v.c=inp.value; saveT(); i.style.background=v.c; }; inp.onchange=drawTools; l.append(i,inp); box.append(l); }
  box.append(el('span','gap'));
  o.w.forEach((w,i)=>btn('sw wd',['가늘게','보통','굵게'][i],v.w===w,()=>v.w=w,'--d',[6,11,18][i]+'px'));
}
$('#toolset').onclick=e=>{ const b=e.target.closest('[data-tool]'); if(!b) return; endTyping(); T.tool=b.dataset.tool; saveT(); drawTools(); if(T.tool==='text'&&!pref.get('hintT',0)){ pref.set('hintT',1); toast('글자를 넣을 자리를 손가락이나 펜으로 누르세요. 쓴 글자를 누르면 고치고, 끌면 옮깁니다.',null,null,8000); } };
$('#finger').onclick=()=>{ T.finger=!T.finger; saveT(); drawTools(); toast(T.finger?'손가락으로도 씁니다. 두 손가락으로 이동하고 확대합니다.':'펜으로만 씁니다. 손가락은 이동, 확대, 날짜 열기에 씁니다.'); };
$('#undo').onclick=undo; $('#redo').onclick=redo;
$('#fit').onclick=()=>{ endTyping(); fitModes[fitKey()]=fitNow()==='page'?'width':'page'; pref.set('fits',fitModes); fit(); };
$('#prev').onclick=()=>turn(-1); $('#next').onclick=()=>turn(1);
$('#today').onclick=()=>goDay(key(new Date()));
addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]')||e.target.matches('input,textarea,select')) return;
  const m=e.ctrlKey||e.metaKey, k=e.key.toLowerCase();
  if(m&&k==='z'){ e.preventDefault(); e.shiftKey?redo():undo(); } else if(m&&k==='y'){ e.preventDefault(); redo(); }
  else if(!m&&k==='arrowleft') turn(-1); else if(!m&&k==='arrowright') turn(1); else if(k==='escape'){ hideMenu(); closePanel(); }
});

/* ---------- 도구 막대 옮기기, 화면 넓게 쓰기 ---------- */
// bar.float가 없으면 위쪽에 고정. x, y는 화면 크기에 대한 비율이라 화면을 돌려도 비슷한 자리에 남는다
const app=$('#app'), tools=$('#tools');
let bar=pref.get('bar',{}), gripping=null;
function placeTools(){
  const f=!!bar.float; if(f&&tools.parentNode!==app) app.append(tools); if(!f&&tools.parentNode===app) $('#bar').append(tools);
  tools.classList.toggle('float',f); tools.classList.toggle('v',f&&!!bar.v); tools.classList.toggle('folded',f&&!!bar.folded); $('#bar').classList.toggle('notools',f);
  if(f){ // 위쪽 메뉴와 색인 탭을 가리지 않게 종이 영역 안에만 둔다
    const X=stage.offsetLeft, Y=stage.offsetTop; tools.style.maxWidth=stage.clientWidth-16+'px'; tools.style.maxHeight=stage.clientHeight-16+'px';
    tools.style.left=Math.max(X+8,Math.min(X+stage.clientWidth-tools.offsetWidth-8,bar.x*app.clientWidth))+'px'; tools.style.top=Math.max(Y+8,Math.min(Y+stage.clientHeight-tools.offsetHeight-8,bar.y*app.clientHeight))+'px';
  } else tools.removeAttribute('style');
  const b=$('#fold'); b.setAttribute('aria-label',bar.folded?'도구 막대 펼치기':'도구 막대 접기'); b.querySelector('use').setAttribute('href',bar.folded?'#i-'+T.tool:'#i-fold');
}
function dockTools(){ bar={}; pref.set('bar',bar); placeTools(); }
$('#grip').addEventListener('pointerdown',e=>{ e.preventDefault(); endTyping(); hideMenu(); const r=tools.getBoundingClientRect(); gripping={id:e.pointerId,x:e.clientX,y:e.clientY,dx:e.clientX-r.left,dy:e.clientY-r.top,on:false}; try{ $('#grip').setPointerCapture(e.pointerId); }catch{} });
// 막대가 화면 안의 다른 자리로 옮겨 붙는 동안에도 끊기지 않게 창 전체에서 움직임을 받는다
addEventListener('pointermove',e=>{
  const g=gripping; if(!g||e.pointerId!==g.id) return; if(!g.on&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<8) return;
  if(!g.on){ g.on=true; if(!bar.float) bar={float:true,x:0,y:0}; }
  const r=app.getBoundingClientRect(), x=e.clientX-r.left, y=e.clientY-r.top, k=Math.min(64,r.width*.1), z=bar.v?k*2:k, v=x<stage.offsetLeft+z||x>stage.offsetLeft+stage.clientWidth-z; // 양옆 가장자리로 가져가면 세로로 선다
  if(v!==!!bar.v){ bar.v=v; g.dx=g.dy=v?22:15; }
  bar.x=(x-g.dx)/r.width; bar.y=(y-g.dy)/r.height; placeTools();
});
function dropTools(e){ const g=gripping; if(!g||e.pointerId!==g.id) return; gripping=null; if(!g.on) return;
  const b=$('#bar').getBoundingClientRect(); if(!app.classList.contains('wide')&&e.clientY<b.bottom) return dockTools(); // 위쪽 막대에 놓으면 다시 고정
  bar.x=tools.offsetLeft/app.clientWidth; bar.y=tools.offsetTop/app.clientHeight; pref.set('bar',bar); placeTools(); }
addEventListener('pointerup',dropTools); addEventListener('pointercancel',dropTools);
$('#fold').onclick=()=>{ endTyping(); bar.folded=!bar.folded; pref.set('bar',bar); placeTools(); };
function setWide(on){ endTyping(); hideMenu(); closePanel(); app.classList.toggle('wide',on); $('#show').hidden=!on; pref.set('wide',on); placeTools(); }
$('#wide').onclick=()=>setWide(true); $('#show').onclick=()=>setWide(false);
new ResizeObserver(()=>{ if(bar.float&&!gripping) placeTools(); }).observe(stage);

/* ---------- 색인 탭과 페이지 목록 ---------- */
let ptype='day', picking=null, placing=false, io=null;
/* 색인 탭 묶음의 자리: {} 오른쪽, {side:'l'} 왼쪽, {x,y,h} 종이 위에 띄움(h는 가로로 눕힘) */
let tabAt=pref.get('tabs',{}), tabGrip=null; const tabsEl=$('#tabs'), tabList2=()=>[...tabsEl.querySelectorAll('[data-t]')];
function placeTabs(){
  const f=tabAt.x!==undefined; app.classList.toggle('tabs-l',tabAt.side==='l'); app.classList.toggle('tabs-f',f); app.classList.toggle('tabs-h',f&&!!tabAt.h);
  if(!f){ tabsEl.style.left=tabsEl.style.top=''; return; } const X=stage.offsetLeft, Y=stage.offsetTop;
  tabsEl.style.left=Math.max(X+6,Math.min(X+stage.clientWidth-tabsEl.offsetWidth-6,tabAt.x*app.clientWidth))+'px'; tabsEl.style.top=Math.max(Y+6,Math.min(Y+stage.clientHeight-tabsEl.offsetHeight-6,tabAt.y*app.clientHeight))+'px';
}
function setTabAt(v){ tabAt=v; pref.set('tabs',v); placeTabs(); }
tabsEl.addEventListener('pointerdown',e=>{ if(!e.target.closest('.tg')||e.button>0) return; e.preventDefault(); endTyping(); hideMenu(); tabGrip={id:e.pointerId,x:e.clientX,y:e.clientY,on:false}; });
addEventListener('pointermove',e=>{ const g=tabGrip; if(!g||e.pointerId!==g.id) return; if(!g.on){ if(Math.hypot(e.clientX-g.x,e.clientY-g.y)<8) return; g.on=true; closePanel(); }
  const a=app.getBoundingClientRect(), x=e.clientX-a.left, y=e.clientY-a.top, z=tabAt.h?120:64, h=y>a.height-z||y<stage.offsetTop+z/2; // 위나 아래 가장자리로 가져가면 가로로 눕는다
  tabAt={x:(x-(h?14:22))/a.width,y:(y-(h?22:14))/a.height,h}; g.side=x>a.width-34?'r':x<34?'l':''; app.dataset.drop=g.side; placeTabs(); });
function dropTabs(e){ const g=tabGrip; if(!g||e.pointerId!==g.id) return; tabGrip=null; delete app.dataset.drop; if(!g.on) return; setTabAt(g.side==='r'?{}:g.side==='l'?{side:'l'}:{x:tabsEl.offsetLeft/app.clientWidth,y:tabsEl.offsetTop/app.clientHeight,h:tabAt.h}); drawTabs(); }
addEventListener('pointerup',dropTabs); addEventListener('pointercancel',dropTabs);
new ResizeObserver(()=>{ if(!tabGrip) placeTabs(); }).observe(stage); placeTabs();
/* 색인 탭을 끌어 종류 순서를 바꾼다 */
let tabDrag=null, tabMoved=false;
$('#tabs').addEventListener('pointerdown',e=>{ const b=e.target.closest('button'); tabMoved=false; if(!b||!b.dataset.t||b.dataset.t==='all'||e.button>0) return; tabDrag=null; const lie=app.classList.contains('tabs-h'), at=v=>lie?v.clientX:v.clientY, y0=at(e), id=e.pointerId;
  const mv=v=>{ if(v.pointerId!==id) return; if(!tabDrag){ if(Math.abs(at(v)-y0)<10) return; tabDrag=b; b.classList.add('drag'); }
    const others=tabList2().filter(x=>x!==b&&x.dataset.t!=='all'), next=others.find(x=>{ const r=x.getBoundingClientRect(); return at(v)<(lie?r.left+r.width/2:r.top+r.height/2); }); if(b.nextElementSibling!==(next||null)) $('#tabs').insertBefore(b,next||null); };
  const up=v=>{ if(v.pointerId!==id) return; removeEventListener('pointermove',mv); removeEventListener('pointerup',up); removeEventListener('pointercancel',up); if(!tabDrag) return; tabDrag=null; tabMoved=true; setTimeout(()=>tabMoved=false,80);
    const o=tabList2().map(x=>x.dataset.t).filter(t=>t!=='all'); setGroups(v.type==='pointercancel'?GROUPS.map(g=>g[0]):o); if(v.type!=='pointercancel') toast(`순서를 바꿨습니다: ${GROUPS.map(g=>g[1]).join(', ')}`); };
  addEventListener('pointermove',mv); addEventListener('pointerup',up); addEventListener('pointercancel',up); });
/* 전체 탭에서 페이지를 길게 눌러 끌면 그 자리로 옮긴다. 짧게 밀면 평소처럼 목록이 움직인다 */
let drag=null, dragDone=false;
$('#plist').addEventListener('pointerdown',e=>{ const b=e.target.closest('.th'); dragDone=false; if(!b||ptype!=='all'||picking||e.button>0) return; const d={b,id:e.pointerId,x:e.clientX,y:e.clientY,on:false}; drag=d;
  d.t=setTimeout(()=>{ if(drag!==d) return; d.on=true; b.classList.add('lift'); const g=el('div','ghost'), c=el('canvas'), s=b.querySelector('canvas'); c.width=s.width; c.height=s.height; if(s.width) c.getContext('2d').drawImage(s,0,0); c.style.width=s.clientWidth+'px'; g.append(c); document.body.append(g); d.g=g; dragTo(d.x,d.y); d.r=setInterval(()=>{ const q=$('#plist').getBoundingClientRect(), k=d.y<q.top+60?-14:d.y>q.bottom-60?14:0; if(k){ $('#plist').scrollTop+=k; dragTo(d.x,d.y); } },16); },e.pointerType==='mouse'?160:330); });
function dragTo(x,y){ const d=drag; d.x=x; d.y=y; d.g.style.transform=`translate(${x+10}px,${y-40}px)`; const t=document.elementFromPoint(x,y)?.closest('#plist .th'); if(!t) return; document.querySelectorAll('.dropa,.dropb').forEach(q=>q.classList.remove('dropa','dropb')); d.to=null; if(t===d.b) return; const r=t.getBoundingClientRect(); d.side=x>r.left+r.width/2?'a':'b'; d.to=t._id; t.classList.add('drop'+d.side); }
function endDrag(ok){ const d=drag; if(!d) return; drag=null; clearTimeout(d.t); clearInterval(d.r); if(!d.on) return; d.g.remove(); d.b.classList.remove('lift'); document.querySelectorAll('.dropa,.dropb').forEach(q=>q.classList.remove('dropa','dropb')); dragDone=true; setTimeout(()=>dragDone=false,80); if(ok&&d.to) safely(()=>placePages([d.b._id],d.to,d.side)); }
addEventListener('pointermove',e=>{ const d=drag; if(!d||e.pointerId!==d.id) return; if(d.on) dragTo(e.clientX,e.clientY); else if(Math.hypot(e.clientX-d.x,e.clientY-d.y)>8) endDrag(false); });
addEventListener('pointerup',e=>{ if(drag&&e.pointerId===drag.id) endDrag(true); }); addEventListener('pointercancel',e=>{ if(drag&&e.pointerId===drag.id) endDrag(false); });
$('#plist').addEventListener('touchmove',e=>{ if(drag&&drag.on&&e.cancelable) e.preventDefault(); },{passive:false});
function drawTabs(){
  if(tabDrag||tabGrip) return; const tg=el('button','tg'); tg.type='button'; tg.title='끌어서 탭 옮기기'; tg.setAttribute('aria-label','탭 옮기기'); tg.innerHTML='<svg><use href="#i-grip"/></svg>';
  $('#tabs').replaceChildren(tg,...tabList().map(([t,n,c])=>{ const b=el('button','',n); b.dataset.t=t; b.style.setProperty('--c',c); b.setAttribute('aria-current',$('#panel').hidden?!!cur&&cur.type===t:ptype===t); b.onclick=()=>{ if(tabMoved){ tabMoved=false; return; } endTyping(); if(!$('#panel').hidden&&ptype===t) closePanel(); else openPanel(t); }; return b; }));
}
function layoutPanel(){ $('#panel').style.top=$('#stage').offsetTop+'px'; }
async function openPanel(t){ hideMenu(); endDrag(false); ptype=t; picking=null; placing=false; $('#panel').hidden=false; layoutPanel(); drawTabs(); await flush(); drawPanel(); }
function closePanel(){ if($('#panel').hidden) return; endDrag(false); $('#panel').hidden=true; picking=null; placing=false; io&&io.disconnect(); drawTabs(); }
function refreshPanel(keep){ if(!$('#panel').hidden){ const y=$('#plist').scrollTop; picking=null; placing=false; drawPanel(); if(keep) $('#plist').scrollTop=y; } }
function drawPanel(){
  const g=tabList().find(x=>x[0]===ptype), all=ptype==='all', l=inGroup(ptype), box=$('#plist'); $('#panel').classList.toggle('all',all); $('#panel').style.setProperty('--c',g[2]);
  $('#ptitle').textContent=`${g[1]} ${l.length}장`; $('#padd').textContent=all?'페이지 추가':`${g[1]} 페이지 추가`; $('#psel').hidden=!l.length; $('#psel').textContent=placing?'옮기기 취소':picking?'선택 취소':'선택'; if(placing) $('#ptitle').textContent='어느 페이지 뒤에 넣을까요?'; $('#phint').hidden=!all||!!picking||l.length<2;
  box.classList.toggle('sel',!!picking&&!placing); box.classList.toggle('placing',placing); box.replaceChildren(); io&&io.disconnect();
  io=new IntersectionObserver(es=>es.forEach(async e=>{ if(!e.isIntersecting) return; io.unobserve(e.target); const c=e.target,p=c._p; try{ const its=await getInk(p.id); const q=spread(p)?.17:.24; c.width=widthOf(p)*q; c.height=H*q; drawPage(c.getContext('2d'),p,its,q); }catch{} }),{root:box,rootMargin:'200px'});
  if(!l.length) box.append(el('p','','아직 페이지가 없습니다. 아래 버튼으로 추가하세요.'));
  let mark=null;
  const sec=new Map(all?sections():[]);
  for(const [t,name,color] of all?GROUPS:[g]){
    const part=all?sec.get(t):l, own=natural(t); if(!part.length) continue;
    if(all){ const h=el('h3','sec',`${name} ${own.length}장`); h.style.setProperty('--c',color); box.append(h); if(!picking){ const s=el('span','ord'), gi=GROUPS.findIndex(x=>x[0]===t); for(const [n,x,lb] of [[-1,'▲','앞으로'],[1,'▼','뒤로']]){ const k=el('button','',x); k.setAttribute('aria-label',`${name}을 ${lb} 옮기기`); k.title=`${name} 전체를 ${lb}`; k.disabled=gi+n<0||gi+n>=GROUPS.length; k.onclick=()=>moveGroup(t,n); s.append(k); } h.append(s); } if(picking&&!placing){ const k=el('button','pickall'); k._ids=own.map(p=>p.id); k.setAttribute('data-name',name); k.onclick=()=>pickMany(k._ids); h.append(k); } }
    let head='', grid=null;
    for(const p of part){
      const guest=p.type!==t, h=grid&&(guest||p.at)?head:t==='year'||t==='note'||guest?'':t==='day'?p.date.slice(0,4)+'년 '+(+p.date.slice(5,7))+'월':p.date.slice(0,4)+'년';
      if(!grid||h!==head){ head=h; if(h) box.append(el('h4','',h)); grid=el('div','grid'+(part.some(spread)?' wide':'')); box.append(grid); }
      const b=el('button','th'), c=el('canvas'); c._p=p; c.style.aspectRatio=widthOf(p)+'/'+H; b.append(c,titleOf(p,!guest)); b.style.setProperty('--c',colorOf(p.type)); if(guest) b.classList.add('guest'); b.setAttribute('aria-current',p===cur); if(p===cur) mark=b;
      b._id=p.id; if(picking) b.setAttribute('aria-pressed',picking.has(p.id));
      b.onclick=()=>{ if(dragDone){ dragDone=false; return; } if(placing){ if(!picking.has(p.id)) safely(()=>placePages([...picking],p.id,'a')); return; } if(picking){ picking.has(p.id)?picking.delete(p.id):picking.add(p.id); b.setAttribute('aria-pressed',picking.has(p.id)); footer(); } else { closePanel(); openPage(p.id); } };
      grid.append(b); io.observe(c);
    }
  }
  footer(); if(mark&&!picking&&!all) mark.scrollIntoView({block:'center'});
}
// 모두 골라져 있으면 해제하고, 아니면 모두 고른다
function pickMany(ids){ const on=ids.every(i=>picking.has(i)); ids.forEach(i=>on?picking.delete(i):picking.add(i)); document.querySelectorAll('#plist .th').forEach(b=>b.setAttribute('aria-pressed',picking.has(b._id))); footer(); }
function footer(){
  $('.pfoot').hidden=placing; $('#pmove').hidden=!picking||!picking.size||pages.length<2;
  $('#padd').hidden=!!picking; $('#pdel').hidden=!picking; $('#pall').hidden=!picking||placing; $('#pclose').hidden=!!picking; $('#pgo').hidden=!picking||picking.size!==1; $('#pprint').hidden=$('#psend').hidden=!picking||!picking.size; if(!picking) return;
  const l=inGroup(ptype), full=ids=>ids.every(i=>picking.has(i));
  $('#pdel').textContent=picking.size?`${picking.size}장 삭제`:'삭제할 페이지를 고르세요'; $('#pdel').disabled=!picking.size; $('#pall').textContent=full(l.map(p=>p.id))?'전체 해제':'전체 선택';
  document.querySelectorAll('.pickall').forEach(b=>{ b.textContent=`${b.dataset.name} ${full(b._ids)?'모두 해제':'모두 선택'}`; });
}
$('#pprint').onclick=()=>safely(()=>printPages([...picking])); $('#psend').onclick=()=>safely(()=>sendPages([...picking]));
$('#pgo').onclick=()=>{ const id=[...picking][0]; closePanel(); openPage(id); };
/* 바로 이동 */
$('#title').onclick=()=>{
  endTyping(); hideMenu(); closePanel(); if(!pages.length) return openAdd('day');
  const now=new Date(), d=cur&&cur.type!=='note'&&!(find('week',key(now))===cur)?parse(cur.date):now, notes=inGroup('note'), sel=$('#go-note');
  $('#go-date').value=key(d); $('#go-notes').hidden=!notes.length;
  sel.replaceChildren(...notes.map((p,i)=>{ const o=el('option','',`${i+1}. ${titleOf(p)}`); o.value=p.id; o.selected=p===cur; return o; }));
  goState(); $('#go-find').value=''; $('#go-hits').replaceChildren(); $('#dgo').showModal(); $('#go-find').blur();
};
/* 글자 찾기: 자판으로 쓴 글자와 노트 제목에서 찾는다. 펜 글씨는 찾을 수 없다 */
let findT=0;
$('#go-find').oninput=()=>{ clearTimeout(findT); findT=setTimeout(async()=>{
  const q=$('#go-find').value.trim().toLowerCase(), box=$('#go-hits'); if(!q){ box.replaceChildren(); return; }
  await flush(); const ink=new Map((await tx('readonly',(a,b)=>b.getAll())).map(i=>[i.id,i.items])); if($('#go-find').value.trim().toLowerCase()!==q) return; const out=[];
  for(const p of book()){ const t=(ink.get(p.id)||[]).filter(i=>i.t==='text').map(i=>i.text.replace(/\n/g,' ')), h=t.find(x=>x.toLowerCase().includes(q)); if(h===undefined&&!(p.title||'').toLowerCase().includes(q)) continue; const at=h===undefined?0:h.toLowerCase().indexOf(q), b=el('button','',titleOf(p)); b.type='button'; if(h!==undefined) b.append(el('small','',(at>12?'…':'')+h.slice(Math.max(0,at-12),at+40))); b.onclick=()=>{ $('#dgo').close(); openPage(p.id); }; out.push(b); if(out.length===40) break; }
  box.replaceChildren(...(out.length?out:[el('p','','찾는 글자가 없습니다. 펜으로 쓴 글씨는 찾을 수 없습니다.')]));
},250); };
function goState(){ const v=$('#go-date').value; document.querySelectorAll('[data-go]').forEach(b=>{ const t=b.dataset.go, k=v&&normDate(t,parse(v),1), p=k&&find(t,k); b.disabled=!v; b.classList.toggle('solid',!!p); b.querySelector('small').textContent=!k?'':p?titleOf(p):'페이지 없음'; }); }
$('#go-date').oninput=goState;
document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{ const v=$('#go-date').value; if(!v) return; $('#dgo').close(); goDate(b.dataset.go,normDate(b.dataset.go,parse(v),1)); });
$('#go-open').onclick=()=>{ $('#dgo').close(); openPage($('#go-note').value); };
$('#pall').onclick=()=>pickMany(inGroup(ptype).map(p=>p.id));
$('#pmove').onclick=()=>{ placing=true; ptype='all'; drawTabs(); drawPanel(); const m=document.querySelector('#plist .th[aria-pressed=true]'); if(m) m.scrollIntoView({block:'center'}); };
$('#psel').onclick=()=>{ const y=$('#plist').scrollTop; picking=picking?null:new Set(); placing=false; drawPanel(); $('#plist').scrollTop=y; };
$('#pclose').onclick=closePanel; $('#pdel').onclick=()=>askRemove([...picking]);
$('#padd').onclick=()=>openAdd(ptype==='note'?'line':ptype==='all'?'day':ptype);

/* ---------- 페이지 추가 ---------- */
let kind='day';
for(let m=1;m<=12;m++){ const o=el('option','',m+'월'); o.value=m; $('#in-mm').append(o); }
function openAdd(k){
  endTyping(); hideMenu(); const now=new Date(); const base=k==='dayplan'?'day':k; let d=cur&&cur.type!=='note'?parse(cur.date):now; if(cur&&cur.type===base) d=step(base,d,1); else if(base==='day') d=now; else if(k==='year') d=term0(d);
  $('#in-date').value=key(d); $('#in-my').value=d.getFullYear(); $('#in-mm').value=d.getMonth()+1; $('#in-title').value=''; $('#in-count').value=1;
  if(!$('#kinds').children.length) for(const [t,n] of KINDS){ const b=el('button'), c=el('canvas'); b.type='button'; const y=t==='dayplan'?'day':t, pg=t in PAPERS?make('note','',{paper:t}):make(y,y==='year'?key(term0(now)):normDate(y,now,1),t==='dayplan'?{style:'plan'}:{}); c.width=widthOf(pg)*.2; c.height=283; c.style.aspectRatio=widthOf(pg)+'/'+H; if(spread(pg)) b.className='wide'; drawPage(c.getContext('2d'),pg,[],.2); b.append(c,n); b.dataset.k=t; b.setAttribute('role','radio'); b.onclick=()=>setKind(t); $('#kinds').append(b); }
  $('#f-place').hidden=!cur; if(cur) $('#in-place').options[1].textContent=`지금 페이지(${titleOf(cur)}) 바로 뒤`;
  setKind(k); $('#dadd').showModal();
}
function setKind(k){
  kind=k; document.querySelectorAll('#kinds button').forEach(b=>b.setAttribute('aria-checked',b.dataset.k===k));
const note=k in PAPERS, day=k==='day'||k==='dayplan'; $('#f-date').hidden=!day&&k!=='week'; $('#f-month').hidden=k!=='month'&&k!=='year'; $('#f-month>span').textContent=k==='year'?'시작하는 달':'달'; $('#f-title').hidden=!note; $('#f-ws').hidden=k!=='month';
  $('#in-ws').value=pref.get('ws.month',0); $('#in-place').value=cur?pref.get('place.'+(note?'note':'date'),'auto'):'auto'; addNote();
}
function plan(){
  const n=Math.max(1,Math.min(366,Math.floor(+$('#in-count').value)||1));
  if(kind in PAPERS){ const t=$('#in-title').value.trim(); let o=Math.max(0,...natural('note').map(p=>p.order)); return {list:Array.from({length:n},(_,i)=>make('note','',{paper:kind,title:t&&n>1?`${t} ${i+1}`:t,order:++o})),skip:0}; }
  const ws=+$('#in-ws').value, plain=kind==='dayplan', t=plain?'day':kind; let d;
  if(t==='year'||t==='month') d=new Date(+$('#in-my').value,$('#in-mm').value-1,1); else d=$('#in-date').value?parse($('#in-date').value):null;
  if(!d||isNaN(d)||d.getFullYear()<1900||d.getFullYear()>2200) return null;
  if(t==='week') d=weekStart(d,1);
  const have=new Set(inGroup(t).map(p=>p.date)), all=Array.from({length:n},(_,i)=>normDate(t,step(t,d,i),1)), use=n>1?all.filter(x=>!have.has(x)):all;
  return {list:use.map(x=>make(t,x,t==='month'?{ws}:plain?{style:'plan'}:{})),skip:n-use.length,dup:n===1&&have.has(all[0])};
}
function addNote(){
  const r=plan(), t=$('#add-note'); $('#do-add').disabled=!r||!r.list.length;
  if(!r){ t.textContent='1900년부터 2200년 사이의 날짜를 입력하세요.'; return; }
  if(!r.list.length) t.textContent='이 기간의 페이지는 모두 있습니다.';
  else if(r.dup) t.textContent=`${titleOf(r.list[0])} 페이지가 이미 있습니다. 한 장을 더 추가합니다.`;
  else if(kind in PAPERS) t.textContent=`${PAPERS[kind].name} ${r.list.length}장을 추가합니다. 한 장은 펼친 두 쪽입니다.`;
  else t.textContent=(r.list.length>1?`'${titleOf(r.list[0])}'부터 '${titleOf(r.list.at(-1))}'까지 ${r.list.length}장을 추가합니다.`:`${titleOf(r.list[0])} 페이지를 추가합니다.`)+(r.skip?` 이미 있는 ${r.skip}장은 건너뜁니다.`:'');
}
$('.fields').addEventListener('input',addNote);
$('#dadd form').addEventListener('submit',e=>{ e.preventDefault(); $('#do-add').click(); });
$('#do-add').onclick=()=>safely(async()=>{ const r=plan(); if(!r||!r.list.length) return; if(kind==='month') pref.set('ws.month',+$('#in-ws').value); const here=cur&&$('#in-place').value==='here'; if(cur) pref.set('place.'+(kind in PAPERS?'note':'date'),here?'here':'auto'); $('#dadd').close(); if(here) r.list.forEach((p,i)=>p.at={to:i?r.list[i-1].id:cur.id,side:'a',n:stamp()}); await addPages(r.list); closePanel(); await openPage(r.list[0].id); });
$('#add').onclick=()=>openAdd(cur?(cur.type==='note'?cur.paper:cur.style==='plan'?'dayplan':cur.type):'day'); $('#empty-add').onclick=()=>openAdd('day');
const SY=new Date().getMonth()===11?new Date().getFullYear()+1:new Date().getFullYear();
$('#starter').textContent=`${SY}년 다이어리로 시작하기`;
$('#starter').onclick=()=>safely(async()=>{
  // 종이 다이어리처럼 다음 해 2월까지 한 권으로 만든다
  const now=new Date(), end=new Date(SY+1,1,28), l=[make('year',`${SY}-03-01`),make('year',`${SY}-09-01`)]; for(let m=0;m<14;m++) l.push(make('month',normDate('month',new Date(SY,m,1))));
  const jan=weekStart(new Date(SY,0,1),1), cw=weekStart(now,1); for(let d=cw<jan?cw:jan;d<=end;d=shift(d,7)) l.push(make('week',key(d)));
  for(let i=1;i<=4;i++) l.push(make('note','',{paper:'line',order:i}));
  await addPages(l); await openPage(l[0].id); toast(`연간, 월간, 주간을 ${SY+1}년 2월까지 만들고 줄노트 4묶음을 넣었습니다. 색인 탭에서 여세요.`,null,null,8000);
});

/* ---------- 메뉴와 대화 상자 ---------- */
function hideMenu(){ $('#menu').hidden=true; }
$('#more').onclick=e=>{
  e.stopPropagation(); if(!$('#menu').hidden) return hideMenu(); endTyping(); closePanel(); const m=$('#menu'); m.replaceChildren();
  const it=(n,f,c)=>{ const b=el('button',c,n); b.setAttribute('role','menuitem'); b.onclick=()=>{ hideMenu(); safely(f); }; m.append(b); };
  if(cur){
    if(cur.type==='note') it('제목 바꾸기',rename); it('한 장 앞으로 옮기기',()=>move(-1)); it('한 장 뒤로 옮기기',()=>move(1));
    it('인쇄하기',()=>printPages([cur.id])); it('PDF로 저장',()=>savePdf([cur.id])); it('이미지로 저장',savePng); it('다른 기기로 보내기',()=>sendPages([cur.id])); it('이 페이지 필기 모두 지우기',async()=>{ if(items.length&&await ask('이 페이지의 필기를 모두 지울까요?','페이지는 남습니다. 되돌리기 버튼으로 복구할 수 있습니다.','지우기')){ commit([]); paint(); } }); it('이 페이지 삭제',()=>askRemove([cur.id]),'bad'); m.append(el('hr'));
  }
  it('화면 넓게 쓰기',()=>setWide(true)); if(bar.float) it('도구 막대 위로 되돌리기',dockTools); if(tpos||tabAt.side||tabAt.x!==undefined) it('메뉴 위치 처음대로',()=>{ tpos=null; pref.set('tbar',null); setTabAt({}); dockTools(); });
  it(pref.get('flip',true)?'넘김 효과 끄기':'넘김 효과 켜기',()=>pref.set('flip',!pref.get('flip',true))); it(soundOn()?'넘기는 소리 끄기':'넘기는 소리 켜기',()=>{ pref.set('sound',!soundOn()); if(soundOn()) paperSound(); }); it(syncer().label(),syncer().open); it('백업과 기기 옮기기',openStore); it(newer?'새 버전 적용하기':'새 버전 확인',()=>newer?applyUpdate():checkUpdate(true)); m.hidden=false; m.style.top=$('#stage').getBoundingClientRect().top+6+'px';
};
document.addEventListener('pointerdown',e=>{ if(!e.target.closest('#menu,#more')) hideMenu(); });
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
function ask(t,p,yes,val){
  return new Promise(ok=>{ const d=$('#dask'), f=$('#ask-f'), i=f.querySelector('input'), isT=val!==undefined; $('#ask-t').textContent=t; $('#ask-p').textContent=p; $('#ask-yes').textContent=yes; f.hidden=!isT; f.querySelector('span').textContent='제목'; if(isT) i.value=val;
    let out=isT?null:false; $('#ask-yes').className='tb '+(yes==='삭제'||yes==='지우기'?'danger':'solid'); $('#ask-yes').onclick=()=>{ out=isT?i.value.trim():true; d.close(); }; i.onkeydown=e=>{ if(e.key==='Enter'&&!e.isComposing) $('#ask-yes').click(); }; $('#ask-no').onclick=()=>d.close(); d.onclose=()=>ok(out); d.showModal(); });
}
async function rename(){ const v=await ask('제목 바꾸기','','바꾸기',cur.title||''); if(v===null) return; cur.title=v; await tx('readwrite',a=>{ a.put(cur); }); tell(); $('#title').textContent=titleOf(cur); paint(); }
async function move(n){ const l=book(), o=l[l.indexOf(cur)+n]; if(!o) return toast(n<0?'이미 맨 앞입니다.':'이미 맨 뒤입니다.'); await placePages([cur.id],o.id,n<0?'b':'a'); }
let tt=0;
function toast(s,b,f,ms=5000){ const t=$('#toast'), k=t.querySelector('button'); t.querySelector('span').textContent=s; k.hidden=!b; k.textContent=b||''; k.onclick=()=>{ t.hidden=true; f&&f(); }; t.hidden=false; clearTimeout(tt); tt=setTimeout(()=>t.hidden=true,b?Math.max(ms,8000):ms); }

/* ---------- 파일로 내보내기, 백업 ---------- */
async function give(blob,name){
  const f=new File([blob],name,{type:blob.type}), ios=isIOS();
  if(ios&&navigator.canShare&&navigator.canShare({files:[f]})){ try{ await navigator.share({files:[f]}); return true; }catch(e){ if(e.name==='AbortError') return false; } }
  const a=el('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),60000); return true;
}
const isIOS=()=>/iPad|iPhone/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const inOrder=ids=>{ const s=new Set(ids); return inGroup('all').filter(p=>s.has(p.id)); };
/* 인쇄와 PDF: 페이지를 그림으로 만들어 A4에 꽉 차게 담는다 */
async function snapshots(ps){
  await flush(); const out=[], q=ps.length>20?1.2:1.7;
  for(const p of ps){
    if(ps.length>3) toast(`${out.length+1}/${ps.length}장 준비하는 중입니다.`,null,null,20000);
    const c=el('canvas'), its=p===cur?items:await getInk(p.id); c.width=widthOf(p)*q; c.height=H*q; drawPage(c.getContext('2d'),p,its,q);
    const b=await new Promise(r=>c.toBlob(r,'image/jpeg',.92)); if(!b) throw new Error('snapshot'); out.push({b,w:c.width,h:c.height,wide:widthOf(p)>1000}); c.width=c.height=0;
  }
  $('#toast').hidden=true; return out;
}
function makePdf(im){
  const parts=[], off=[]; let n=0; const put=x=>{ parts.push(x); n+=x.size===undefined?x.length:x.size; }, obj=(i,x)=>{ off[i]=n; put(`${i} 0 obj\n${x}`); };
  put('%PDF-1.4\n'); obj(1,'<</Type/Catalog/Pages 2 0 R>>\nendobj\n'); obj(2,`<</Type/Pages/Count ${im.length}/Kids[${im.map((_,i)=>`${3+i*3} 0 R`).join(' ')}]>>\nendobj\n`);
  im.forEach((m,i)=>{ const a=3+i*3, [w,h]=m.wide?[841.89,595.28]:[595.28,841.89], cmd=`q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
    obj(a,`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</I ${a+1} 0 R>>>>/Contents ${a+2} 0 R>>\nendobj\n`);
    obj(a+1,`<</Type/XObject/Subtype/Image/Width ${m.w}/Height ${m.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${m.b.size}>>\nstream\n`); put(m.b); put('\nendstream\nendobj\n');
    obj(a+2,`<</Length ${cmd.length}>>\nstream\n${cmd}\nendstream\nendobj\n`); });
  const x=n, c=3+im.length*3; put(`xref\n0 ${c}\n0000000000 65535 f \n${off.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<</Size ${c}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
  return new Blob(parts,{type:'application/pdf'});
}
const fileName=(ps,ext)=>(ps.length===1?(ps[0].type==='day'||ps[0].type==='week'?ps[0].date.slice(0,4)+'년 ':'')+titleOf(ps[0]):`다이어리_${ps.length}장`).replace(/[^\p{L}\p{N} ._-]/gu,' ').replace(/\s+/g,' ').trim()+ext;
async function savePdf(ids){
  const ps=inOrder(ids), t=Date.now(), b=makePdf(await snapshots(ps));
  // 아이패드 공유 창은 버튼을 누른 직후에만 열려서, 준비가 길었으면 한 번 더 누르게 한다
  if(isIOS()&&Date.now()-t>700&&!await ask('PDF가 준비됐습니다','공유 창에서 프린트나 파일에 저장을 고르세요.','계속')) return;
  await give(b,fileName(ps,'.pdf'));
}
let printed=[];
async function printPages(ids){
  if(isIOS()) return savePdf(ids); // 아이패드 홈 화면 앱은 인쇄 명령을 지원하지 않을 수 있어 공유 창의 프린트를 쓴다
  const ps=inOrder(ids), im=await snapshots(ps), box=$('#print'); printed.forEach(u=>URL.revokeObjectURL(u)); printed=[];
  box.replaceChildren(...im.map(m=>{ const d=el('div'), i=el('img'), u=URL.createObjectURL(m.b); printed.push(u); i.src=u; i.alt=''; d.append(i); return d; }));
  $('#page-size').textContent=`@page{size:A4 ${im.every(m=>!m.wide)?'portrait':'landscape'};margin:0}`;
  await Promise.all([...box.querySelectorAll('img')].map(i=>i.decode())); window.print();
}
/* 다른 기기로 보내기: 고른 페이지만 백업과 같은 형식으로 담는다 */
async function sendPages(ids){
  await flush(); const ps=inOrder(ids), ink=[]; for(const p of ps) ink.push({id:p.id,items:await getInk(p.id)});
  if(await give(new Blob([JSON.stringify({app:'my-paper-diary',v:1,saved:new Date().toISOString(),pages:ps,ink})],{type:'application/json'}),fileName(ps,'_복사.json'))) toast("다른 기기의 다이어리에서 메뉴의 '백업과 기기 옮기기'를 열고 이 파일을 불러오세요.",null,null,10000);
}
async function savePng(){ const c=el('canvas'); c.width=W*2; c.height=H*2; drawPage(c.getContext('2d'),cur,items,2); const b=await new Promise(r=>c.toBlob(r,'image/png')); await give(b,`${titleOf(cur).replace(/[\\/:*?"<>|]/g,'')}.png`); }
async function openStore(){
  await flush(); $('#s-pages').textContent=pages.length+'장'; const e=await navigator.storage?.estimate?.().catch(()=>null); $('#s-size').textContent=e?((e.usage||0)/1048576).toFixed(1)+'MB':'확인할 수 없음';
  const ok=await navigator.storage?.persisted?.().catch(()=>false); $('#s-persist').textContent=ok?'켜짐':'꺼짐 (홈 화면에 추가하면 더 안전합니다)';
  const l=pref.get('backup',0); $('#s-last').textContent=l?new Date(l).toLocaleDateString('ko-KR'):'없음'; $('#dstore').showModal();
}
$('#b-export').onclick=()=>safely(async()=>{
  const [ps,ks]=await Promise.all([tx('readonly',a=>a.getAll()),tx('readonly',(a,b)=>b.getAll())]);
  const b=new Blob([JSON.stringify({app:'my-paper-diary',v:1,saved:new Date().toISOString(),groups:GROUPS.map(g=>g[0]),pages:ps,ink:ks})],{type:'application/json'});
  if(await give(b,`다이어리백업_${key(new Date())}.json`)){ pref.set('backup',Date.now()); $('#s-last').textContent=new Date().toLocaleDateString('ko-KR'); }
});
$('#b-import').onclick=()=>$('#b-file').click();
const okNum=v=>typeof v==='number'&&isFinite(v), okCol=c=>/^#[0-9a-f]{6}$/i.test(c);
function cleanItem(i){
  if(!i||!okCol(i.c)||!okNum(i.w)||i.w<=0||i.w>200) return null;
  if(i.t==='text'){ if(!okNum(i.x)||!okNum(i.y)||typeof i.text!=='string') return null; const o={t:'text',c:i.c,w:i.w,x:i.x,y:i.y,m:okNum(i.m)?i.m:970,text:i.text};
    for(const k of ['b','u','s']) if(i[k]) o[k]=1; if(i.al==='c'||i.al==='r') o.al=i.al; if(i.ff==='s') o.ff='s'; if(okCol(i.bg)) o.bg=i.bg; if(okNum(i.bw)&&i.bw>=20&&i.bw<=2000) o.bw=i.bw; return o; }
  return (i.t==='pen'||i.t==='mark')&&Array.isArray(i.p)&&i.p.length>=3&&i.p.length%3===0&&i.p.every(okNum)?{t:i.t,c:i.c,w:i.w,p:i.p}:null;
}
function cleanPage(p){
  if(!p||typeof p.id!=='string'||!GROUPS.some(g=>g[0]===p.type)) return null;
  const note=p.type==='note'; if(note?!(Object.hasOwn(PAPERS,p.paper)):!/^\d{4}-\d\d-\d\d$/.test(p.date)) return null;
  const o={id:p.id,type:p.type,date:note?'':p.date,ws:p.ws===1?1:0,created:+p.created||0,updated:+p.updated||0,order:+p.order||0}; if(p.v>=2) o.v=p.v; if(p.style==='plan') o.style='plan'; if(p.at&&typeof p.at.to==='string') o.at={to:p.at.to,side:p.at.side==='b'?'b':'a',n:+p.at.n||0}; if(note){ o.paper=p.paper; o.title=String(p.title||'').slice(0,60); } return o;
}
$('#b-file').onchange=async e=>{
  const f=e.target.files[0]; e.target.value=''; if(!f) return; let d;
  try{ d=JSON.parse(await f.text()); if(d.app!=='my-paper-diary'||!Array.isArray(d.pages)||!Array.isArray(d.ink)) throw 0; }catch{ $('#dstore').close(); return toast('이 앱에서 만든 백업 파일이 아닙니다. 파일을 다시 골라 주세요.'); }
  if(d.pages.some(p=>p&&(p.v>LAYOUT||!GROUPS.some(g=>g[0]===p.type)||(p.type==='note'&&!Object.hasOwn(PAPERS,p.paper))))){ $('#dstore').close(); return toast('더 새로운 버전에서 만든 백업입니다. 메뉴에서 새 버전을 적용한 뒤 다시 불러와 주세요.',null,null,9000); }
  const ink=new Map(d.ink.map(i=>[i&&i.id,i&&Array.isArray(i.items)?i.items.map(cleanItem).filter(Boolean):[]])), have=new Map(pages.map(p=>[p.id,p]));
  // 두 기기에서 따로 만든 같은 날짜 페이지가 겹치지 않게, 필기가 없는 쪽을 버린다. 양쪽 다 필기가 있으면 둘 다 둔다
  await flush(); const mine=new Map((await tx('readonly',(a,b)=>b.getAll())).map(i=>[i.id,i.items.length])), drop=[], empty=p=>!(ink.get(p.id)||[]).length;
  const add=d.pages.map(cleanPage).filter(p=>{
    if(!p) return false; if(have.has(p.id)) return have.get(p.id).updated<p.updated;
    if(p.type==='note') return !(empty(p)&&!p.title&&pages.some(q=>q.type==='note'&&q.paper===p.paper&&!q.title&&!mine.get(q.id)));
    const same=pages.filter(q=>q.type===p.type&&q.date===p.date&&(q.style||'')===(p.style||'')); if(!same.length) return true;
    if(empty(p)) return false; same.filter(q=>!mine.get(q.id)).forEach(q=>drop.push(q.id)); return true;
  }), over=add.filter(p=>have.has(p.id)).length;
  $('#dstore').close(); if(!add.length) return toast('불러올 새 페이지가 없습니다. 백업 내용이 이미 모두 들어 있습니다.');
  if(!await ask('백업을 불러올까요?',`${add.length}장을 가져옵니다.`+(over?` 그중 ${over}장은 백업 쪽이 최신이라 지금 내용을 바꿉니다.`:'')+' 나머지 페이지는 그대로 둡니다.','불러오기')) return;
  safely(async()=>{ await flush(); if(!pref.get('groups',null)&&Array.isArray(d.groups)){ sortGroups(d.groups); pref.set('groups',GROUPS.map(g=>g[0])); } await tx('readwrite',(a,b)=>{ drop.forEach(i=>{ a.delete(i); b.delete(i); }); add.forEach(p=>{ a.put(p); b.put({id:p.id,items:ink.get(p.id)||[]}); }); }); pages=await tx('readonly',a=>a.getAll()); await syncer().removed(drop).catch(()=>{}); await syncer().restored(add.map(p=>p.id)).catch(()=>{}); tell(); dirty=false; await openPage(add.length===1?add[0].id:cur&&pages.some(p=>p.id===cur.id)?cur.id:add[0].id); toast(`${add.length}장을 불러왔습니다.`); });
};

/* ---------- 업데이트 ---------- */
// 예전 번호의 페이지 중 필기가 없는 것만 새 속지로 바꾼다. 필기가 있으면 자리가 어긋나지 않게 그대로 둔다.
async function upgrade(){
  if(!pages.some(p=>(p.v||1)<LAYOUT)) return;
  const ink=new Map((await tx('readonly',(a,b)=>b.getAll())).map(i=>[i.id,i.items.length])), ch=[];
  for(const p of pages.filter(p=>(p.v||1)<LAYOUT&&!ink.get(p.id)&&!(p.type==='week'&&p.ws!==1))){
    if(!p.v&&p.type==='year'){ p.date=p.date.slice(0,4)+'-03-01'; ch.push(make('year',p.date.slice(0,4)+'-09-01')); }
    p.v=LAYOUT; ch.push(p);
  }
  await tx('readwrite',a=>{ ch.forEach(p=>a.put(p)); }); pages.push(...ch.filter(p=>!pages.includes(p)));
}
let newer='', checking=0;
async function checkUpdate(manual){
  if(!location.protocol.startsWith('http')||(!manual&&Date.now()-checking<600000)) return; checking=Date.now();
  try{
    const r=await fetch('app.js?check='+Date.now(),{cache:'no-store'}); if(!r.ok) throw 0;
    const m=(await r.text()).match(/^const VERSION = '([^']+)'/m); newer=m&&m[1]!==VERSION?m[1]:'';
    if(newer) toast('다이어리 새 버전이 있습니다. 필기는 그대로 유지됩니다.','지금 적용',applyUpdate,60000); else if(manual) toast(`최신 버전입니다. (버전 ${VERSION})`);
  }catch{ if(manual) toast('새 버전을 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.'); }
}
async function applyUpdate(){
  endTyping(); await flush(); await saving; if(dirty) return;
  try{ // 모든 파일을 받은 뒤에만 바꿔서 옛 코드와 새 코드가 섞이지 않게 한다
    const names=['./','index.html','style.css','app.js','sync.js','firebase-sdk.js','manifest.webmanifest'], got=await Promise.all(names.map(n=>fetch(n+'?check='+Date.now(),{cache:'reload'}))); if(got.some(r=>!r.ok)) throw 0;
    if('caches' in window) for(const k of (await caches.keys()).filter(k=>k.startsWith('my-paper-diary-'))){ const c=await caches.open(k); await Promise.all(names.map((n,i)=>c.put(n,got[i].clone()))); }
    const g=await navigator.serviceWorker?.getRegistration(); if(g) await g.update().catch(()=>{});
    location.reload();
  }catch{ toast('새 버전을 받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.','다시 시도',applyUpdate); }
}
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&db) checkUpdate(); });

/* ---------- 시작 ---------- */
if(chan) chan.onmessage=async()=>{ near.clear(); nos=null; if(dirty||act||typingAt||fl) return; pages=await tx('readonly',a=>a.getAll()); const id=cur&&cur.id; if(!id||pages.some(p=>p.id===id)){ const v={...view}; await openPage(id||pages[0]?.id); if(id){ view=v; clamp(); paint(); } } else openPage(pages[0]?.id); refreshPanel(); };
(async()=>{
  drawTools(); drawTabs(); syncUndo(); if(pref.get('wide',false)) setWide(true);
  if(document.readyState==='loading') await new Promise(r=>document.addEventListener('DOMContentLoaded',r,{once:true})); // sync.js까지 읽은 뒤 시작한다
  try{ db=await openDB(); db.onversionchange=()=>db.close(); pages=await tx('readonly',a=>a.getAll()); }
  catch(e){ $('#empty').hidden=false; $('#empty h2').textContent='저장 공간을 열 수 없습니다'; $('#empty p').textContent='비공개 창이라면 일반 창에서 열어 주세요. 브라우저의 사이트 데이터 저장도 허용되어 있어야 합니다.'; $('#starter').hidden=$('#empty-add').hidden=true; return; }
  await safely(upgrade);
  const last=pref.get('last',null); await openPage((pages.find(p=>p.id===last)||find('day',key(new Date()))||find('week',key(new Date()))||pages[0]||{}).id);
  const was=pref.get('ver',null); pref.set('ver',VERSION);
  if(was!==VERSION&&pages.length) toast(`새 버전이 적용됐습니다. ${CHANGES}`,null,null,9000);
  setTimeout(checkUpdate,3000); syncer().start();
  if('serviceWorker' in navigator&&location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(()=>{});
  const ios=/iPad|iPhone/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  if(ios&&!navigator.standalone) toast('쓰기 전에 공유 버튼에서 홈 화면에 추가하고 그 아이콘으로 여세요. 사파리에서 쓴 필기는 오래 열지 않으면 지워질 수 있고, 홈 화면 앱으로 옮겨지지 않습니다.','알겠습니다',null,60000);
})();
