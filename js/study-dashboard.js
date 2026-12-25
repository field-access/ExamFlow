let studyCalendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let studySelectedDate = null;
let studySearchQuery = '', studySearchScope = 'all', studySearchTimer;
let studyViewMode = null, studySubject = 'all', studyQuickFilter = 'all', studySort = 'recent';
let studyVisibleLimit = 10, studySelectedIndex = -1;
const studyCollapsedSubjects = new Set();

function studyEscapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function studyHighlight(text, tokens) {
  let out = esc(text);
  tokens.filter(Boolean).forEach(token => {
    const re = new RegExp('(' + studyEscapeRegExp(esc(token)) + ')', 'ig');
    out = out.replace(re, '<mark>$1</mark>');
  });
  return out;
}
const studySubjectColors=['#c7d2fe','#bae6fd','#bbf7d0','#fde68a','#fecaca','#e9d5ff','#99f6e4','#fbcfe8','#ddd6fe','#d9f99d'];
function studySubjectColor(name) {
  let hash=0;for(let i=0;i<String(name||'').length;i++)hash=(hash*31+String(name).charCodeAt(i))|0;
  return studySubjectColors[Math.abs(hash)%studySubjectColors.length];
}
const studyGenericWords = new Set([
  'cbq','cbqs','mcq','mcqs','quiz','quizzes','test','tests','practice','exam','exams',
  'question','questions','set','sets','part','parts','chapter','chapters','unit','units',
  'topic','topics','revision','review','complete','completed','practical','viva','concept',
  'breakdown','full','solved','solution','solutions','answer','answers','and','the','for',
  'with','from','your','my','all','new','untitled','of','to','in','a','an','is','are','on','by','at'
]);
// Strips generic labels like "CBQ:", "cbq", "CBQ Practice Test" and punctuation noise.
function studyCleanLabel(raw, fallback) {
  const text = String(raw ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[_\/]+/g, ' ').replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  const words = text.split(/[\s-]+/).filter(word => word.length > 1 && !studyGenericWords.has(word.toLowerCase()));
  if (!words.length) return fallback;
  return words.map((word, i) => i === 0 ? word[0].toUpperCase() + word.slice(1) : word).join(' ').slice(0, 80);
}
function studyCleanTitle(raw) { return studyCleanLabel(raw, 'Untitled quiz'); }
function studyCleanSubject(raw) { return studyCleanLabel(raw, 'Other'); }
function studySubjects() {
  const raw = get('examflow_subjects_v1', {}) || {};
  const map = {};
  let changed = false;
  for (const [id, value] of Object.entries(raw)) {
    const clean = studyCleanLabel(value, '');
    if (!clean) { changed = true; continue; }
    if (clean !== value) changed = true;
    map[id] = clean;
  }
  if (changed) put('examflow_subjects_v1', map);
  return map;
}
function studySubjectId(item) { return item.examId || item.sessionId || item.resultId || ''; }
function studyDerivedSubject(item,source) {
  const known = ['physics','chemistry','biology','math','mathematics','history','geography','economics','law','medicine','engineering','computer','science','english','accounting','statistics','psychology','philosophy'];
  const section = studyCleanLabel(item.section, '');
  if (section) return section;
  const sections=(source?.questions||[]).map(q=>studyCleanLabel(q.section||q.category||q.topic, '')).filter(Boolean);
  if (sections.length) {
    const counts=new Map();sections.forEach(s=>counts.set(s,(counts.get(s)||0)+1));
    return [...counts].sort((a,b)=>b[1]-a[1])[0][0];
  }
  const cleaned = studyCleanLabel(item.name, '');
  if (!cleaned) return 'Other';
  const hit = known.find(word => new RegExp('\\b' + word + '\\b', 'i').test(cleaned));
  if (hit) return hit[0].toUpperCase() + hit.slice(1);
  return cleaned.split(' ')[0];
}
function studySubjectFor(item) {
  const saved = studySubjects()[studySubjectId(item)];
  return saved || studyDerivedSubject(item);
}
function setStudySubject(id, subject) {
  if (!id) return;
  const value = studyCleanLabel(subject, '');
  const map = studySubjects();
  if (value) map[id] = value; else delete map[id];
  put('examflow_subjects_v1', map);
  refreshStudySearch(true);
}
function renameStudySubject(oldName, newName) {
  const value = studyCleanLabel(newName, '');
  if (!value) { toast('Use a more descriptive subject name.'); return; }
  if (value === oldName) return;
  const map = studySubjects();
  // Cover both saved overrides and derived subjects currently shown under oldName.
  const inventory = studySearchInventory(get('examflow_sessions_v2', []), get('examflow_results_v2', []), get('examflow_exams_v1', []));
  inventory.forEach(item => {
    if (studySubjectFor(item) === oldName || studyDerivedSubject(item) === oldName) {
      const id = studySubjectId(item);
      if (id) map[id] = value;
    }
  });
  for (const [id, subject] of Object.entries(map)) if (subject === oldName) map[id] = value;
  put('examflow_subjects_v1', map);
  if (studySubject === oldName) studySubject = value;
  if (studyCollapsedSubjects.has(oldName)) { studyCollapsedSubjects.delete(oldName); studyCollapsedSubjects.add(value); }
  refreshStudySearch(true);
  toast('Subject renamed');
}

function studySearchTokens(query) {
  const phrases=[];
  const cleaned=studySearchText(query).replace(/"([^"]+)"/g,(_,phrase)=>{if(phrase.trim())phrases.push(phrase.trim());return ' '});
  return [...new Set([...phrases,...cleaned.split(' ').filter(Boolean)])];
}
function studySearchText(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/g,' ').trim();
}
function studySessionRecord(session) {
  const record={kind:'session',sessionId:session.id,examId:session.examId,name:session.name,mode:session.mode,
    answered:studyProgress(session),total:session.questions?.length||0,updatedAt:session.updatedAt,active:!session.examFinished};
  record.subject=studySubjectFor(record);
  return record;
}
function studySearchInventory(sessions,results,exams) {
  const records=[],seen=new Set();
  const add=(item,key)=>{if(!seen.has(key)){seen.add(key);records.push(item)}};
  // Prefer resumable work, then the latest result, then the original quiz.
  const newest=list=>list.slice().sort((a,b)=>String(b.updatedAt||b.date||b.timestamp||'').localeCompare(String(a.updatedAt||a.date||a.timestamp||'')));
  newest(sessions.filter(s=>!s.examFinished)).forEach(s=>add(studySessionRecord(s),s.examId||s.id));
  newest(results).forEach(r=>add({kind:'result',resultId:r.id,examId:r.examId,name:r.name,mode:r.mode,answered:Number(r.correct||0)+Number(r.wrong||0),total:r.total,percent:r.percent,updatedAt:r.date||r.timestamp},r.examId||r.id));
  newest(sessions.filter(s=>s.examFinished)).forEach(s=>add(studySessionRecord(s),s.examId||s.id));
  newest(exams).forEach(e=>add({kind:'quiz',examId:e.id,name:e.name,answered:0,total:e.questions?.length||0,updatedAt:e.updatedAt},e.id));
  return records;
}
function studyFindMatch(item,source,tokens) {
  const title=studySearchText(item.name);
  const reveal=source?.mode==='practice'||source?.examFinished===true||item.kind==='result';
  const parts=(Array.isArray(source?.questions)?source.questions:[]).map((q,index)=>{
    if(!q||typeof q!=='object')return {index,text:'',normalized:''};
    const text=[q.text||q.question||'',...(Array.isArray(q.options)?q.options:[]),q.section||'',q.hint||'',...(reveal?[q.explanation||'']:[]),...(Array.isArray(q.pairs)?q.pairs.map(p=>p?.left||''):[])].join(' ');
    return {index,text,normalized:studySearchText(text)};
  });
  const body=parts.map(p=>p.normalized).join(' ');
  const haystack=studySearchScope==='title'?title:studySearchScope==='content'?body:studySearchScope==='subject'?studySubjectFor(item):studySearchScope==='explanation'?(reveal?parts.map(p=>p.text).join(' '):''):title+' '+body+' '+studySubjectFor(item);
  if(!tokens.every(token=>haystack.includes(token)))return null;
  const titleMatch=tokens.every(token=>title.includes(token));
  const hits=parts.map(p=>({...p,score:tokens.filter(token=>p.normalized.includes(token)).length})).filter(p=>p.score>0).sort((a,b)=>b.score-a.score||a.index-b.index);
  let snippet='';
  if(studySearchScope!=='title'&&hits.length){
    const hit=hits[0],text=hit.text.replace(/\s+/g,' ').trim();
    const position=Math.max(0,...tokens.map(t=>hit.normalized.indexOf(t)).filter(n=>n>=0).slice(0,1));
    const start=Math.max(0,position-45);
    snippet=`Question ${hit.index+1} · ${start?'…':''}${text.slice(start,start+150)}${text.length>start+150?'…':''}`;
  }
  const subjectText=studySearchText(studySubjectFor(item));
  const subjectMatch=tokens.every(token=>subjectText.includes(token));
  return {titleMatch,subjectMatch,snippet};
}
function refreshStudySearch(restoreFocus=false) {
  const host=document.getElementById('homeSessionsList');if(!host)return;
  const input=document.getElementById('studyQuizSearch'),position=input?.selectionStart,end=input?.selectionEnd;
  host.innerHTML=renderStudyWorkspace(get(K.sessions,[]));
  if(restoreFocus){const next=document.getElementById('studyQuizSearch');next.focus({preventScroll:true});if(position!=null)next.setSelectionRange(position,end??position)}
}

function studyDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function studyProgress(session) {
  return (session.answers || []).filter((answer, index) => answerIsPresent(answer, session.questions?.[index] || {})).length;
}
function recordStudyActivity(session) {
  const answered = studyProgress(session);
  if (!answered) return;
  const date = studyDateKey(session.updatedAt);
  const entries = get(K.study, []);
  const next = {sessionId:session.id, examId:session.examId, date, name:studyCleanTitle(session.name),
    mode:session.mode, answered, total:session.questions.length, updatedAt:session.updatedAt};
  const old = entries.find(item => item.sessionId === session.id && item.date === date);
  if (old) Object.assign(old, next); else entries.push(next);
  put(K.study, entries);
}
function studyHistory(sessions) {
  const entries = get(K.study, []).map(item => ({...item, kind:'session'}));
  for(const item of get(K.flashcards,{}).activity||[])entries.push({...item,kind:'flashcards',answered:item.reviewed,total:item.reviewed,mode:'flashcards'});
  for (const session of sessions) {
    const date = studyDateKey(session.updatedAt || session.createdAt);
    if (!date || !studyProgress(session) || entries.some(item => item.sessionId === session.id && item.date === date)) continue;
    entries.push({kind:'session', sessionId:session.id, examId:session.examId, date,
      name:session.name, mode:session.mode, answered:studyProgress(session), total:session.questions.length,
      updatedAt:session.updatedAt || session.createdAt});
  }
  for (const result of get(K.results, [])) {
    const date = studyDateKey(result.date || result.timestamp);
    if (!date) continue;
    // A completed result replaces that quiz's progress snapshot for the day.
    for (let i=entries.length-1;i>=0;i--) {
      if (entries[i].kind==='session' && result.examId && entries[i].examId===result.examId && entries[i].date===date) entries.splice(i,1);
    }
    entries.push({kind:'result', resultId:result.id, date, name:result.name, mode:result.mode,
      answered:Number(result.correct||0)+Number(result.wrong||0), total:result.total,
      percent:result.percent, updatedAt:result.date || result.timestamp});
  }
  return entries.sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
function chooseStudyDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return;
  const date = new Date(`${value}T12:00:00`);
  if (studyDateKey(date)!==value) return;
  studySelectedDate=value;
  studyCalendarMonth=new Date(date.getFullYear(),date.getMonth(),1);
  renderDashboard();
}
function shiftStudyMonth(delta) {
  studyCalendarMonth=new Date(studyCalendarMonth.getFullYear(),studyCalendarMonth.getMonth()+delta,1);
  renderDashboard();
}
function clearStudyDate(){studySelectedDate=null;renderDashboard()}
function openStudyResult(idValue){const result=get(K.results,[]).find(item=>item.id===idValue);if(result)openDetailedResults(result)}

function renderStudyWorkspace(sessions) {
  const history=studyHistory(sessions),year=studyCalendarMonth.getFullYear(),month=studyCalendarMonth.getMonth();
  const dayCounts=new Map();
  for(const item of history)dayCounts.set(item.date,(dayCounts.get(item.date)||0)+1);
  const offset=(new Date(year,month,1).getDay()+6)%7,days=new Date(year,month+1,0).getDate(),today=studyDateKey(new Date());
  const dayButtons=Array.from({length:offset},()=>'<span></span>');
  for(let day=1;day<=days;day++){
    const key=studyDateKey(new Date(year,month,day)),count=dayCounts.get(key)||0;
    const label=new Date(year,month,day).toLocaleDateString(undefined,{dateStyle:'full'});
    const dots=count>=10?3:count>=5?2:count?1:0;
    dayButtons.push(`<button class="study-day${key===today?' is-today':''}${key===studySelectedDate?' is-selected':''}" type="button" aria-label="${esc(label)}${count?`, ${count} study records`:''}" aria-pressed="${key===studySelectedDate}" onclick="chooseStudyDate('${key}')"><span>${day}</span>${dots?`<span class="study-day-dots">${'<i aria-hidden="true"></i>'.repeat(dots)}</span>`:''}</button>`);
  }
  const active=sessions.filter(session=>!session.examFinished);
  const savedResults=get(K.results,[]);
  const savedExams=get(K.exams,[]),sessionMap=new Map(sessions.map(s=>[s.id,s])),resultMap=new Map(savedResults.map(r=>[r.id,r])),examMap=new Map(savedExams.map(e=>[e.id,e]));
  const sourceFor=item=>item.kind==='result'?resultMap.get(item.resultId):item.sessionId?sessionMap.get(item.sessionId)||examMap.get(item.examId):examMap.get(item.examId);
  const tokens=studySearchTokens(studySearchQuery);
  const searching=tokens.length>0;
  const inventory=studySearchInventory(sessions,savedResults,savedExams);
  inventory.forEach(item=>{item.subject=studySubjectFor(item,sourceFor(item))});
  if(studyViewMode===null){
    const today=studyDateKey(new Date());
    studyViewMode=inventory.some(item=>studyDateKey(item.updatedAt)===today)?'today':'recent';
  }
  const allSubjects=[...new Set(inventory.map(item=>item.subject).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  let records;
  if(studySelectedDate)records=history.filter(item=>item.date===studySelectedDate).map(item=>({...item,subject:item.subject||studyDerivedSubject(item)}));
  else if(searching)records=inventory;
  else if(studyViewMode==='active')records=active.map(studySessionRecord);
  else records=inventory;

  if(searching){
    records=records.filter(item=>item.kind!=='flashcards').map(item=>({...item,match:studyFindMatch(item,sourceFor(item),tokens)})).filter(item=>item.match)
      .sort((a,b)=>Number(b.match.titleMatch)-Number(a.match.titleMatch)||Number(b.match.subjectMatch)-Number(a.match.subjectMatch)||String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }else{
    const now=new Date(),today=studyDateKey(now.getTime()),weekAgo=new Date(now.getTime()-7*86400000);
    if(studyViewMode==='today'&&!studySelectedDate)records=records.filter(item=>studyDateKey(item.updatedAt)===today);
    if(studyQuickFilter==='today')records=records.filter(item=>studyDateKey(item.updatedAt)===today);
    if(studyQuickFilter==='week')records=records.filter(item=>{const d=new Date(item.updatedAt);return !Number.isNaN(d.getTime())&&d>=weekAgo});
    if(studyQuickFilter==='active')records=records.filter(item=>item.active||item.kind==='session'&&!sourceFor(item)?.examFinished);
    if(studyQuickFilter==='completed')records=records.filter(item=>item.kind==='result');
    if(studyQuickFilter==='marked')records=records.filter(item=>(sourceFor(item)?.reviews||[]).length>0);
    if(studyQuickFilter==='low')records=records.filter(item=>Number(item.percent)<60);
    if(studyViewMode==='recent'&&!studySelectedDate)records=records.slice().sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0,10);
  }
  if(studySubject!=='all')records=records.filter(item=>item.subject===studySubject);
  if(studySort==='title')records=records.slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  else if(studySort==='score')records=records.slice().sort((a,b)=>Number(b.percent||0)-Number(a.percent||0));
  else if(studySort==='progress')records=records.slice().sort((a,b)=>(b.answered||0)/Math.max(b.total||0,1)-(a.answered||0)/Math.max(a.total||0,1));
  else records=records.slice().sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
  if(!searching&&!studySelectedDate)records=records.slice(0,studyVisibleLimit);
  const title=studySelectedDate?new Date(`${studySelectedDate}T12:00:00`).toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric',year:'numeric'}):searching?'Matching quizzes':studyViewMode==='today'?'Today':studyViewMode==='active'?'In progress':studyViewMode==='all'?'All quizzes':'Recent quizzes';
  const cardHtml=item=>{
    const session=item.sessionId&&sessions.find(s=>s.id===item.sessionId),completed=item.kind==='result',flashcard=item.kind==='flashcards';
    const preview=flashcard?'':window.CBQReviewPreview?.controls(completed?savedResults.find(r=>r.id===item.resultId):session,completed?'result':'session')||'';
    const downloadKind=completed?"result":session?"session":"quiz",downloadId=completed?item.resultId:session?session.id:item.examId;
    const menu=!flashcard&&downloadId?`<details class="study-session-menu"><summary aria-label="Quiz options for ${esc(item.name||'Untitled quiz')}" title="Quiz options">⋯</summary><div class="study-session-menu-panel"><button type="button" data-set-study-subject="${esc(studySubjectId(item))}">Set subject</button><button type="button" data-download-study-quiz="${esc(downloadId)}" data-study-quiz-kind="${downloadKind}">Download quiz JSON</button><button type="button" data-rename-study-quiz="${esc(downloadId)}" data-study-quiz-kind="${downloadKind}">Edit title</button><button type="button" class="study-menu-delete" data-delete-study-quiz="${esc(downloadId)}" data-study-quiz-kind="${downloadKind}">Delete saved quiz</button></div></details>`:'';
    const action=flashcard?'flashcards':completed&&resultMap.has(item.resultId)?'result':session?'session':item.examId&&examMap.has(item.examId)?'quiz':'';
    const actionId=completed?item.resultId:session?session.id:item.examId||'';
    const progress=Math.min(100,Math.round((item.answered||0)/Math.max(item.total||0,1)*100));
    const updated=item.updatedAt?new Date(item.updatedAt):null;
    const time=updated&&!Number.isNaN(updated.getTime())?updated.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
    const index=records.indexOf(item);
    return `<article class="study-session-card${index===studySelectedIndex?' is-selected':''}" data-study-index="${index}"><div class="study-card-meta"><span><i class="study-subject-dot" style="--subject-color:${studySubjectColor(item.subject||'Other')}" aria-hidden="true"></i>${esc(item.subject||'Other')} · ${flashcard?'Flashcards':item.kind==='quiz'?'Saved quiz':item.mode==='practice'?'Practice':'Exam'}</span><div class="study-card-status">${completed?'Completed':item.kind==='quiz'?'Ready to start':'Progress saved'}${menu}</div></div><h4>${esc(item.name||'Untitled quiz')}</h4>${item.match?.snippet?`<p class="study-search-match">${studyHighlight(item.match.snippet,tokens)}</p>`:''}<p>${flashcard?`<div>${item.answered} card reviews</div>`:`<div>${completed?`${item.percent}% score · `:''}${item.answered||0} / ${item.total||0} answered</div>`}</p><div class="study-progress" role="progressbar" aria-label="${flashcard?'Saved flashcard reviews':'Answered questions'}" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100"><i style="width:${progress}%"></i></div>${preview}<div class="study-card-footer"><small>${esc(time)}</small>${action?`<button class="btn" type="button" data-study-open="${action}" data-study-id="${esc(actionId)}">${flashcard?'Open flashcards':completed?'Review':item.kind==='quiz'?'Start':'Continue'} →</button>`:'<small>Session no longer saved</small>'}</div></article>`;
  };
  const groups=new Map();
  records.forEach(item=>{const key=item.subject||'Other';if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item)});
  const cards=[...groups].map(([subject,items])=>{
    const collapsed=studyCollapsedSubjects.has(subject);
    const color=studySubjectColor(subject);
    return `<section class="study-group" style="--subject-color:${color}"><div class="study-group-head"><button class="study-group-toggle" type="button" data-toggle-study-group="${esc(subject)}" aria-expanded="${!collapsed}"><span><i class="study-subject-dot" aria-hidden="true"></i>${esc(subject)}</span><span>${items.length} quiz${items.length===1?'':'zes'}</span></button><button class="study-group-rename" type="button" data-rename-study-subject="${esc(subject)}" title="Rename subject" aria-label="Rename subject ${esc(subject)}">✎</button></div><div class="study-session-grid"${collapsed?' hidden':''}>${items.map(cardHtml).join('')}</div></section>`;
  }).join('');
  const showMore=!searching&&!studySelectedDate&&studyViewMode!=='recent'&&records.length>=studyVisibleLimit?'<div class="study-more"><button class="btn" type="button" data-study-more>Show more</button></div>':'';
  const viewAll=!searching&&!studySelectedDate&&studyViewMode==='recent'&&inventory.length>10?'<div class="study-more"><button class="btn" type="button" data-study-view-all>View all quizzes</button></div>':'';
  const viewTabs=[['recent','Recent'],['today','Today'],['active','In progress'],['all','All']].map(([value,label])=>`<button class="study-tab${studyViewMode===value?' active':''}" type="button" data-study-view="${value}">${label}</button>`).join('');
  const quickFilters=[['all','Any'],['week','7 days'],['completed','Completed'],['marked','Marked'],['low','Low score']].map(([value,label])=>`<button class="study-chip${studyQuickFilter===value?' active':''}" type="button" data-study-quick="${value}">${label}</button>`).join('');
  const subjectOptions=['all',...allSubjects].map(value=>`<option value="${esc(value)}"${studySubject===value?' selected':''}>${value==='all'?'All subjects':esc(value)}</option>`).join('');
  const activeCount=(studyQuickFilter!=='all'?1:0)+(studySort!=='recent'?1:0)+(studySearchScope!=='all'?1:0)+(studySubject!=='all'?1:0);
  const advancedActive=activeCount>0;
  const searchBar=`<div class="study-search-row"><input id="studyQuizSearch" type="search" maxlength="160" value="${esc(studySearchQuery)}" placeholder="Search quizzes…" aria-label="Search previous quizzes" aria-controls="studySearchResults" autocomplete="off"><select id="studySubjectFilter" aria-label="Subject"${studySubject!=='all'?` style="border-left:4px solid ${studySubjectColor(studySubject)}"`:''}>${subjectOptions}</select>${searching?'<button class="study-clear" type="button" data-clear-study-search aria-label="Clear quiz search">×</button>':''}</div>
  <div class="study-view-tabs" role="tablist" aria-label="Quiz list view">${viewTabs}</div>
  <details class="study-filters"${advancedActive?' open':''}><summary>Filters${activeCount?` · ${activeCount} active`:''}</summary><div class="study-filter-group"><span class="study-filter-label">Status</span><div class="study-quick-filters">${quickFilters}</div></div><div class="study-filter-selects"><label>Search in <select id="studySearchScope" aria-label="Search in"><option value="all"${studySearchScope==='all'?' selected':''}>All fields</option><option value="title"${studySearchScope==='title'?' selected':''}>Title</option><option value="content"${studySearchScope==='content'?' selected':''}>Question text</option><option value="subject"${studySearchScope==='subject'?' selected':''}>Subject</option><option value="explanation"${studySearchScope==='explanation'?' selected':''}>Explanation</option></select></label><label>Sort by <select id="studySort" aria-label="Sort quizzes"><option value="recent"${studySort==='recent'?' selected':''}>Most recent</option><option value="title"${studySort==='title'?' selected':''}>Title A–Z</option><option value="score"${studySort==='score'?' selected':''}>Highest score</option><option value="progress"${studySort==='progress'?' selected':''}>Most progress</option></select></label></div>${activeCount?'<button class="study-filter-reset" type="button" data-reset-study-filters>Reset filters</button>':''}</details>`;
  return `<div class="study-workspace"><div class="study-calendar-column"><div class="study-month-nav"><button class="btn" type="button" aria-label="Previous month" onclick="shiftStudyMonth(-1)">‹</button><strong>${studyCalendarMonth.toLocaleDateString(undefined,{month:'long',year:'numeric'})}</strong><button class="btn" type="button" aria-label="Next month" onclick="shiftStudyMonth(1)">›</button></div><div class="study-weekdays">${['M','T','W','T','F','S','S'].map(day=>`<span>${day}</span>`).join('')}</div><div class="study-calendar-days">${dayButtons.join('')}</div><p class="study-calendar-legend"><i></i> Saved study activity</p><label class="study-date-label" for="studyDateJump">Go to date</label><input id="studyDateJump" type="date" value="${studySelectedDate||''}" onchange="chooseStudyDate(this.value)"><div class="study-date-actions"><button class="btn" type="button" onclick="chooseStudyDate('${today}')">Today</button><button class="btn" type="button" onclick="clearStudyDate()">All sessions</button></div></div><div class="study-content-column">${searchBar}<div class="study-list-heading"><h4>${esc(title)}</h4><span>${records.length} ${studySelectedDate?'records':searching?'quizzes':'quizzes'}</span></div><div id="studySearchResults" class="study-session-groups">${cards||`<div class="study-empty"><strong>${searching?'No matching quizzes':studySelectedDate?'No recorded study on this date':'Nothing to review yet'}</strong><p>${searching?'Try fewer keywords or another search scope.':studySelectedDate?'Choose a marked date to see its saved activity.':'Load a CBQ and your progress will appear here.'}</p></div>`}</div>${showMore}${viewAll}</div></div>`;
}

document.addEventListener('click',event=>{
  const view=event.target.closest('[data-study-view]');
  if(view){studyViewMode=view.dataset.studyView;studyVisibleLimit=10;studySelectedIndex=-1;refreshStudySearch();return}
  const quick=event.target.closest('[data-study-quick]');
  if(quick){studyQuickFilter=quick.dataset.studyQuick;studySelectedIndex=-1;refreshStudySearch();return}
  const renameSubject=event.target.closest('[data-rename-study-subject]');
  if(renameSubject){const oldName=renameSubject.dataset.renameStudySubject;const value=prompt('Rename subject:',oldName);if(value!==null)renameStudySubject(oldName,value);return}
  const group=event.target.closest('[data-toggle-study-group]');
  if(group){const key=group.dataset.toggleStudyGroup;if(studyCollapsedSubjects.has(key))studyCollapsedSubjects.delete(key);else studyCollapsedSubjects.add(key);refreshStudySearch();return}
  if(event.target.closest('[data-study-more]')){studyVisibleLimit+=10;refreshStudySearch();return}
  if(event.target.closest('[data-study-view-all]')){studyViewMode='all';studyVisibleLimit=10;refreshStudySearch();return}
  const subjectButton=event.target.closest('[data-set-study-subject]');
  if(subjectButton){const id=subjectButton.dataset.setStudySubject,current=studySubjects()[id]||'';const value=prompt('Subject for this quiz:',current);if(value!==null)setStudySubject(id,value);return}
  const card=event.target.closest('#homeSessionsList [data-study-index]');
  if(card&&!event.target.closest('button,summary,input,select')){studySelectedIndex=Number(card.dataset.studyIndex);document.querySelectorAll('#homeSessionsList .study-session-card').forEach(el=>el.classList.toggle('is-selected',el===card));return}
  if(event.target.closest('[data-reset-study-filters]')){studyQuickFilter='all';studySearchScope='all';studySort='recent';studySubject='all';refreshStudySearch(true);return}
  if(event.target.closest('[data-clear-study-search]')){clearTimeout(studySearchTimer);studySearchQuery='';refreshStudySearch(true);return}
  const open=event.target.closest('[data-study-open]');
  if(open){const kind=open.dataset.studyOpen,sourceId=open.dataset.studyId;if(kind==='flashcards')showView('flashcards');else if(kind==='result')openStudyResult(sourceId);else if(kind==='session')restoreSession(sourceId);else if(kind==='quiz')openRecentQuiz(sourceId);return}
  const menu=event.target.closest('.study-session-menu');
  document.querySelectorAll('.study-session-menu[open]').forEach(item=>{if(item!==menu)item.open=false});
  const download=event.target.closest('[data-download-study-quiz]');
  if(download){downloadSavedQuiz(download.dataset.studyQuizKind,download.dataset.downloadStudyQuiz);if(menu)menu.open=false;return}
  const rename=event.target.closest('[data-rename-study-quiz]');
  if(rename){renameSavedQuiz(rename.dataset.studyQuizKind,rename.dataset.renameStudyQuiz);if(menu)menu.open=false;document.getElementById('studyQuizSearch')?.focus({preventScroll:true});return}
  const remove=event.target.closest('[data-delete-study-quiz]');
  if(remove){deleteSavedQuiz(remove.dataset.studyQuizKind,remove.dataset.deleteStudyQuiz);if(menu)menu.open=false;document.getElementById('studyQuizSearch')?.focus({preventScroll:true});return}
  const button=event.target.closest('[data-delete-study-session]');
  if(button){
    deleteSession(button.dataset.deleteStudySession);
    document.querySelector('#homeSessionsList .study-session-menu summary')?.focus({preventScroll:true});
  }
});
function queueStudySearch(event){
  if(event.target.id!=='studyQuizSearch'||event.isComposing)return;
  studySearchQuery=event.target.value;
  clearTimeout(studySearchTimer);
  studySearchTimer=setTimeout(()=>refreshStudySearch(document.activeElement?.id==='studyQuizSearch'),140);
}
document.addEventListener('input',queueStudySearch);
document.addEventListener('compositionend',queueStudySearch);
document.addEventListener('change',event=>{
  if(event.target.id==='studySearchScope'){
    if(!['all','title','content','subject','explanation'].includes(event.target.value))return;
    clearTimeout(studySearchTimer);studySearchScope=event.target.value;refreshStudySearch();document.getElementById('studySearchScope')?.focus({preventScroll:true});return;
  }
  if(event.target.id==='studySubjectFilter'){studySubject=event.target.value;studySelectedIndex=-1;refreshStudySearch(true);return}
  if(event.target.id==='studySort'){studySort=event.target.value;refreshStudySearch(true);return}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){
    const menu=document.querySelector('.study-session-menu[open]');
    if(menu){menu.open=false;menu.querySelector('summary').focus({preventScroll:true});return}
    if(studySearchQuery){studySearchQuery='';refreshStudySearch(true);return}
  }
  if(!document.getElementById('homeView')?.classList.contains('active'))return;
  const tag=(event.target?.tagName||'').toLowerCase(),typing=tag==='input'||tag==='textarea'||tag==='select'||event.target?.isContentEditable;
  if(event.key==='/'&&!typing){event.preventDefault();document.getElementById('studyQuizSearch')?.focus();return}
  if((event.key==='ArrowDown'||event.key==='ArrowUp')&&!typing){
    const cards=[...document.querySelectorAll('#homeSessionsList .study-session-card')];if(!cards.length)return;
    event.preventDefault();
    studySelectedIndex=studySelectedIndex<0?0:Math.max(0,Math.min(cards.length-1,studySelectedIndex+(event.key==='ArrowDown'?1:-1)));
    cards.forEach((el,i)=>el.classList.toggle('is-selected',i===studySelectedIndex));
    cards[studySelectedIndex].scrollIntoView({block:'center',behavior:'smooth'});return;
  }
  if(event.key==='Enter'&&studySelectedIndex>=0&&!typing){
    const card=document.querySelectorAll('#homeSessionsList .study-session-card')[studySelectedIndex];
    card?.querySelector('[data-study-open]')?.click();return;
  }
});
