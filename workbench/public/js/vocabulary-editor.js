let selectedVocabularyCode='site-types';
let vocabularyCatalog=[];
let editorDirty=false;
let vocabularySwitchRequest=0;
const isGenericVocabulary=()=>selectedVocabularyCode!=='site-types';
function vocabularyTitle(){return vocabularyCatalog.find(v=>v.vocabulary_code===selectedVocabularyCode)?.title||'Site Types';}
// Site Types use individual save buttons, so compare each field with its own
// saved value. Generic vocabulary and review fields retain their existing guards.
const workbenchSavedFields=new WeakMap();
const workbenchFieldSelector=[
 '[data-label-input]','[data-alt-input]','[data-alt-lang]','[data-new-alt-input]',
 '[data-note-input]','[data-scope-note-input]','[data-bib-field]','[data-edit-bib-field]',
 '#newConceptForm input','#newConceptForm textarea','#newConceptForm select'
].join(',');
function workbenchFields(){return [...document.querySelectorAll(workbenchFieldSelector)];}
function workbenchFieldValue(input){
 return input.tagName==='SELECT'&&input.multiple?JSON.stringify([...input.selectedOptions].map(o=>o.value)):input.value;
}
function workbenchOriginalValue(input){
 if(workbenchSavedFields.has(input))return workbenchSavedFields.get(input);
 if(input.tagName!=='SELECT')return input.defaultValue;
 const selected=[...input.options].filter(o=>o.defaultSelected);
 return input.multiple?JSON.stringify(selected.map(o=>o.value)):(selected[0]||input.options[0])?.value||'';
}
function hasWorkbenchEditorChanges(){
 return editorDirty||workbenchFields().some(input=>workbenchFieldValue(input)!==workbenchOriginalValue(input));
}
function discardWorkbenchFieldChanges(){
 for(const input of workbenchFields())workbenchSavedFields.set(input,workbenchFieldValue(input));
 for(const input of document.querySelectorAll('[data-management-draft]'))input.dataset.original=input.value;
}
function snapshotWorkbenchSave(path,options){
 if(!options.method||options.method.toUpperCase()==='GET')return [];
 const match=/^\/api\/vocabularies\/site-types\/concepts(?:\/([^/?]+))?(?:\/([^/?]+))?(?:\/([^/?]+))?(?:\/([^/?]+))?$/.exec(path);
 if(!match)return [];
 const [,concept,area,encodedKey,action]=match;
 if(action)return [];
 const key=encodedKey?decodeURIComponent(encodedKey):'';
 let body={};try{body=JSON.parse(options.body||'{}');}catch{return [];}
 const fields=workbenchFields().filter(input=>{
  if(!concept)return input.closest('#newConceptForm')!==null;
  if(area==='labels'&&typeof body.label==='string')return input.dataset.labelInput===key;
  if(area==='definitions')return input.dataset.noteInput===key;
  if(area==='scope-notes')return input.dataset.scopeNoteInput===key;
  if(area==='alternative-labels'){
   if(key)return input.dataset.altInput===key||input.dataset.altLang===key;
   return input.dataset.newAltInput===body.lang;
  }
  if(area==='bibliography'){
   if(!key)return input.hasAttribute('data-bib-field');
   return input.closest('[data-reference-edit-panel]')?.dataset.referenceEditPanel===key;
  }
  return false;
 });
 return fields.map(input=>[input,workbenchFieldValue(input)]);
}
function markWorkbenchSaveComplete(snapshot){
 // Preserve edits made while a save request was in flight.
 for(const [input,value] of snapshot)workbenchSavedFields.set(input,value);
}

function allowEditorNavigation(){
 if(!hasWorkbenchEditorChanges())return true;
 if(!confirm('You have unsaved changes. Leave without saving?'))return false;
 editorDirty=false;discardWorkbenchFieldChanges();return true;
}
async function loadVocabularyCatalog(){
 const data=await api('/api/vocabularies/catalog');vocabularyCatalog=[...data.vocabularies].sort((a,b)=>
  a.title.localeCompare(b.title,'en',{sensitivity:'base'})||a.vocabulary_code.localeCompare(b.vocabulary_code));
 renderWorkspaceVocabularyOptions();
 updateVocabularyControls();
}
function updateVocabularyControls(){
 const generic=isGenericVocabulary(),title=vocabularyTitle();
 newConceptButton.hidden=(generic&&!managedVocabulary())||workbenchTab!=='vocabularies';
 document.querySelector('.retired-toggle').hidden=(generic&&!managedVocabulary())||workbenchTab!=='vocabularies';
 document.getElementById('manageConceptButton').hidden=generic&&!managedVocabulary();
 conceptSearch.placeholder='Search labels or concept ID';conceptTree.setAttribute('aria-label',title+' hierarchy');
 for(const id of ['reviewView','publishingView'])document.querySelector('#'+id+' .eyebrow').textContent=title;
 document.querySelector('#alignmentsView .eyebrow').textContent=title+' · Getty AAT';
 document.querySelector('#publishingView p.muted').textContent='Saving updates PostgreSQL immediately. Publishing updates this vocabulary in Skosmos, including accepted alignments.';
 document.getElementById('publishSiteTypesButton').textContent='Publish '+title;
 document.querySelector('[data-detail-tab="bibliography"]').hidden=generic;
}
async function changeVocabulary(code){
 if(code===selectedVocabularyCode)return;
 const select=document.getElementById('workspaceVocabulary');
 if(!allowEditorNavigation()||!allowReviewNavigation()||!allowAlignmentNavigation()){select.value=selectedVocabularyCode;return;}
 const request=++vocabularySwitchRequest;
 selectedVocabularyCode=code;currentVocabulary=null;selectedConcept=null;workspaceSelectedId='';creatingConcept=false;
 renderWorkspaceVocabularyOptions();
 conceptDetailRequestId++;hierarchyRequestId++;conceptSearchRequestId++;reviewRequestId++;reviewUsageRequestId++;reviewUsageController?.abort();
 document.getElementById('reviewUsageDialog').close();document.getElementById('conceptManagementDialog').close();
 resetAlignments();reviewOffset=0;reviewCoverage.clear();editorDirty=false;
 document.getElementById('showRetiredConcepts').checked=false;document.getElementById('reviewScope').value='all';
 document.getElementById('conceptDetail').hidden=true;document.getElementById('conceptEmpty').hidden=false;
 document.getElementById('conceptSearchResults').hidden=true;conceptSearch.value='';
 document.getElementById('reviewTable').innerHTML='';document.getElementById('reviewCounts').innerHTML='';
 hierarchyConcepts=[];activeHierarchyConcepts=[];hierarchyById.clear();hierarchyChildren.clear();expandedTreeIds.clear();renderHierarchyTree();updateVocabularyControls();
 try{
  await Promise.all([loadVocabularySummary(),loadHierarchyTree()]);if(request!==vocabularySwitchRequest)return;
  if(workbenchTab==='review')await loadReview();if(workbenchTab==='alignments')await loadAlignmentsView();if(workbenchTab==='publishing')await loadPublishingStatus();
 }catch(e){document.getElementById('vocabularySummary').textContent=e.message;}
}
function markEditorDirty(){editorDirty=Array.from(document.querySelectorAll('[data-generic-text],[data-vocabulary-text],[data-management-draft]')).some(i=>i.value!==i.dataset.original);}
function genericValues(field,lang){const rows=field==='definition'?selectedConcept.definitions:field==='scopeNote'?selectedConcept.scope_notes:selectedConcept.labels;return rows.filter(r=>r.lang===lang&&(field==='preferred'?r.status==='preferred':field==='alternative'?r.status==='alt':true)).map(r=>r.label??r.note);}
function renderGenericTextEditor(field){
 return '<div class="editor-list">'+LANGUAGES.map(([lang,name])=>{
 const isDirectional=selectedVocabularyCode==='resource-relationships'&&field==='preferred';
 const directionalInput=isDirectional?['forward','reverse'].map(d=>{
  const value=escapeHtml(selectedConcept.concept[d+'_'+lang]??'');
  const label=d==='forward'?'Forward (parent to child)':'Reverse (child to parent)';
  return `<label>${label}<input required data-generic-text data-direction="${d}" data-original="${value}" value="${value}" aria-label="${name} ${label}"></label>`;
 }).join(''):'';
 const vals=genericValues(field,lang),multiple=field!=='alternative'&&vals.length>1,value=vals.join('\n'),input=field==='preferred'?`<input data-generic-text data-original="${escapeHtml(value)}" value="${escapeHtml(value)}" aria-label="${name} preferred label">`:`<textarea data-generic-text data-original="${escapeHtml(value)}" rows="${field==='alternative'?2:4}" aria-label="${name} ${escapeHtml(field)}">${escapeHtml(value)}</textarea>`;
 return `<form class="editor-row" data-generic-form data-field="${field}" data-lang="${lang}" data-expected="${escapeHtml(JSON.stringify(vals))}"><div class="editor-language"><strong>${name}</strong><span>${lang}</span></div><div class="editor-field">${isDirectional?directionalInput:input}<span class="save-status" role="status"></span>${field==='definition'||field==='scopeNote'?`<div data-concept-getty-language="${lang}"></div>`:''}</div><button type="submit" ${multiple?"disabled title=\"Multiple stored notes need review\"":""}>Save</button></form>`;
 }).join('')+'</div>';
}
function renderGenericDetail(){
 const container=document.getElementById('detailContent'),tab=selectedDetailTab;
 if(tab==='labels')container.innerHTML='<h3>Preferred labels</h3>'+renderGenericTextEditor('preferred')+'<h3>Alternative labels <span class="muted">(optional, one per line)</span></h3>'+renderGenericTextEditor('alternative');
 else if(tab==='definitions'||tab==='scope-notes')container.innerHTML=renderGenericTextEditor(tab==='definitions'?'definition':'scopeNote');
 else if(tab==='history'){
  container.innerHTML='<table class="data-table"><thead><tr><th>When / who</th><th>Field / language</th><th>Previous</th><th>Saved</th></tr></thead><tbody>'+selectedConcept.history.map(r=>`<tr><td>${escapeHtml(formatDate(r.changed_at))}<br>${escapeHtml(r.changed_by_username)}</td><td>${escapeHtml(r.entity_type)} (${escapeHtml(r.lang)})</td><td>${escapeHtml(r.old_data.join('; '))}</td><td>${escapeHtml(r.new_data.join('; '))}</td></tr>`).join('')+'</tbody></table>';
 }else if(tab==='hierarchy'){
  const relatives=[...selectedConcept.hierarchy.ancestors,selectedConcept.concept,...selectedConcept.hierarchy.children];
  container.innerHTML=relatives.map(r=>`<p><button type="button" class="tree-text-action" data-generic-open="${escapeHtml(r.concept_id)}">${escapeHtml(r.en_label||r.concept_id)}</button> <span class="muted">${escapeHtml(r.concept_id)}</span></p>`).join('');
 }else {
  container.innerHTML=renderOverview(selectedConcept);
  if(selectedVocabularyCode==='cultural-periods'){
   const c=selectedConcept.concept,year=v=>v==null||v===''?'Unknown':Math.abs(Number(v))+(Number(v)<0?' BCE':' CE');
   container.innerHTML+=`<h3>Chronology</h3><p>${escapeHtml(c.date_range||'No date-range label recorded')}</p><p class="muted">Start: ${escapeHtml(year(c.date_from))}; end: ${escapeHtml(year(c.date_to))}</p>`;
  }
 }
 bindCopyButtons();
 container.querySelectorAll('[data-generic-open]').forEach(b=>b.addEventListener('click',()=>{if(allowEditorNavigation())loadConcept(b.dataset.genericOpen);}));
 container.querySelectorAll('[data-generic-text]').forEach(i=>i.addEventListener('input',markEditorDirty));
 container.querySelectorAll('[data-generic-form]').forEach(f=>f.addEventListener('submit',async event=>{
  event.preventDefault();const field=f.dataset.field,lang=f.dataset.lang,i=f.querySelector('[data-generic-text]'),b=f.querySelector('button'),status=f.querySelector('.save-status');
  const vals=field==='alternative'?i.value.split('\n').map(s=>s.trim()).filter(Boolean):i.value.trim()?[i.value.trim()]:[];
  const inputs=Array.from(f.querySelectorAll('[data-direction]'));
  const directions=inputs.length?Object.fromEntries(inputs.map(input=>[input.dataset.direction,input.value.trim()])):undefined;
  if(directions)vals.splice(0,vals.length,directions.forward===directions.reverse?directions.forward:directions.forward+' / '+directions.reverse);
  const code=selectedVocabularyCode,id=selectedConcept.concept.concept_id; b.disabled=true;status.textContent='Saving...';
  try{
   const saved=await api(`/api/vocabularies/${code}/concepts/${encodeURIComponent(id)}/text/${field}/${lang}`,{method:'PUT',body:JSON.stringify({values:vals,expected:JSON.parse(f.dataset.expected),directions})});
   if(code!==selectedVocabularyCode||!f.isConnected)return;
   if(saved.version)selectedConcept.version=saved.version;
   f.dataset.expected=JSON.stringify(vals);
   if(directions)for(const input of inputs){
    input.value=directions[input.dataset.direction];input.dataset.original=input.value;
    selectedConcept.concept[input.dataset.direction+'_'+lang]=input.value;
   }else{i.value=vals.join('\n');i.dataset.original=i.value;}
   status.textContent='Saved';markEditorDirty();
   const prop=field==='definition'?'definitions':field==='scopeNote'?'scope_notes':'labels';
   selectedConcept[prop]=selectedConcept[prop].filter(r=>!(r.lang===lang&&(field==='preferred'?r.status==='preferred':field==='alternative'?r.status==='alt':true)));
   selectedConcept[prop].push(...vals.map((value,n)=>prop==='labels'?{lang,label:value,status:field==='preferred'?'preferred':'alt',label_id:field+':'+lang+':'+n}:{lang,note:value,note_type:field}));
   if(prop!=='labels')renderConceptGettySuggestions(container,selectedConcept);
   if(field==='preferred'&&lang==='en'){selectedConcept.concept.en_label=vals[0];document.getElementById('conceptTitle').textContent=vals[0];}
   await Promise.all([loadVocabularySummary(),loadHierarchyTree()]);
  }catch(e){status.textContent=e.message;}finally{b.disabled=false;}
 }));
}
async function loadVocabularyDescriptions(){
 const code=selectedVocabularyCode,panel=document.getElementById('vocabularyDescriptions');if(!panel)return;
 try{
  const data=await api(`/api/vocabularies/${code}/descriptions`);if(code!==selectedVocabularyCode||!panel.isConnected)return;
  panel.innerHTML='<details><summary>About this vocabulary</summary><label>Language<select id="descriptionLanguage">'+LANGUAGES.map(([l,n])=>`<option value="${l}">${n}</option>`).join('')+'</select></label><div id="descriptionEditor"></div></details>';
  const select=panel.querySelector('select');select.value=document.getElementById('reviewLanguage').value||'en';let prev=select.value;
  const render=()=>{
   const row=data.rows.find(r=>r.lang===select.value);
   const fields=[['schemeName','Vocabulary name'],['description','Public vocabulary description'],['editorial','Editorial note (workbench only)']];
   panel.querySelector('#descriptionEditor').innerHTML=fields.map(([field,label])=>{
    const value=escapeHtml(row[field]||''),attrs=`data-vocabulary-text data-original="${value}"`;
    const input=field==='schemeName'?`<input ${attrs} value="${value}" maxlength="300" required>`:`<textarea ${attrs} rows="4">${value}</textarea>`;
    const multiple=(row[field+'_values']||[]).length>1;
    return `<form data-description-form data-field="${field}"><label>${label}${input}</label><button type="submit" ${multiple?'disabled title="Multiple stored notes need review"':''}>Save</button> <span class="save-status" role="status"></span></form>`;
   }).join('');
   panel.querySelectorAll('[data-vocabulary-text]').forEach(i=>i.addEventListener('input',markEditorDirty));
   panel.querySelectorAll('form').forEach(f=>f.addEventListener('submit',async e=>{
    e.preventDefault();const field=f.dataset.field,i=f.querySelector('[data-vocabulary-text]'),b=f.querySelector('button'),status=f.querySelector('.save-status'),text=i.value.trim();
    b.disabled=true;status.textContent='Saving...';
    try{
     await api(`/api/vocabularies/${code}/descriptions/${row.lang}`,{method:'PUT',body:JSON.stringify({field,text,expected:row[field+'_values']})});
     row[field]=text;row[field+'_values']=text?[text]:[];i.value=text;i.dataset.original=text;markEditorDirty();status.textContent='Saved';
     if(field==='schemeName'&&row.lang==='en')loadVocabularyCatalog().catch(()=>{});
    }catch(e){status.textContent=e.message;}finally{b.disabled=false;}
   }));
  };render();select.addEventListener('change',()=>{if(!allowEditorNavigation()){select.value=prev;return;}prev=select.value;render();});
 }catch(e){panel.textContent=e.message;}
}
async function loadGenericPublishingStatus(){
 const code=selectedVocabularyCode,container=document.getElementById('publishingStatus');
 container.textContent='Loading publishing status...';
 try{const d=await api(`/api/publishing/${code}/status`);if(code!==selectedVocabularyCode)return;container.innerHTML=`<p><strong>${d.unpublished_changes}</strong> recorded text or mapping changes awaiting publication.</p><p>${d.running?'Publication in progress.':d.latest_success?'Last published: '+escapeHtml(formatDate(d.latest_success.finished_at))+' by '+escapeHtml(d.latest_success.started_by_username||'Not recorded'):'No successful workbench publication recorded yet.'}</p>`;
  document.getElementById('publishSiteTypesButton').disabled=!!d.running;
  document.getElementById('publicationHistory').innerHTML=renderLookupPublicationHistory(d.latest_runs||[]);
 }catch(e){container.textContent=e.message;}
}
async function publishGenericVocabulary(){
 const code=selectedVocabularyCode,title=vocabularyTitle(),button=document.getElementById('publishSiteTypesButton'),status=document.getElementById('publishActionStatus');
 if(!confirm('Publish the current '+title+' changes?'))return;button.disabled=true;status.textContent='Publishing...';
 try{const r=await api(`/api/publishing/${code}/publish`,{method:'POST',body:'{}'});
  let data=r;while(data.publication.status==='running'){
   await new Promise(resolve=>setTimeout(resolve,1800));data=await api(`/api/publishing/${code}/runs/${r.publication.publication_id}`);
  }
  if(code!==selectedVocabularyCode)return;
  status.textContent=data.publication.status==='success'?'Published successfully.':data.publication.error||'Publication failed. Check the server log.';
 }catch(e){if(code===selectedVocabularyCode)status.textContent=e.message;}finally{if(code===selectedVocabularyCode){button.disabled=false;await loadGenericPublishingStatus();}}
}
window.addEventListener('beforeunload',e=>{if(hasWorkbenchEditorChanges()){e.preventDefault();e.returnValue='';}});

function renderLookupPublicationHistory(rows){
 const heading='<section class="publication-history"><h3>Publication history</h3>';
 if(!rows.length)return heading+'<p class="muted">No workbench publications have been recorded for this vocabulary yet.</p></section>';
 const statusLabel=status=>({success:'Published',failed:'Failed',running:'In progress'}[status]||status);
 return heading+'<p class="muted">Latest 10 runs. Times are shown in your local time.</p><div class="review-table-wrap"><table class="data-table"><thead><tr><th>Published by</th><th>Started</th><th>Finished</th><th>Result</th></tr></thead><tbody>'+rows.map(row=>`<tr><td>${escapeHtml(row.started_by_username||'Not recorded')}</td><td>${escapeHtml(formatDate(row.started_at))}</td><td>${row.finished_at?escapeHtml(formatDate(row.finished_at)):'Pending'}</td><td><strong>${escapeHtml(statusLabel(row.status))}</strong></td></tr>${row.error?`<tr><td colspan="4" class="error">${escapeHtml(row.error)}</td></tr>`:''}`).join('')+'</tbody></table></div></section>';
}
