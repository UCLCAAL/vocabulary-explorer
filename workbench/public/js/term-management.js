/* Generic descriptive-list controls. Site Types retain their existing editor. */
function showManagedActionFeedback(message){
 let notice=document.getElementById('termActionFeedback');
 if(!notice){
  notice=document.createElement('div');notice.id='termActionFeedback';notice.className='label-flash success';
  notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
  const text=document.createElement('p');text.dataset.actionMessage='';notice.appendChild(text);
  const dismiss=document.createElement('button');dismiss.type='button';dismiss.textContent='Dismiss';
  dismiss.addEventListener('click',()=>{notice.hidden=true;});notice.appendChild(dismiss);
  document.getElementById('appView').prepend(notice);
 }
 notice.querySelector('[data-action-message]').textContent=message;notice.hidden=false;
}
function managedVocabulary(){return vocabularyCatalog.find(v=>v.vocabulary_code===selectedVocabularyCode)?.management;}
function managementDateFields(c={}){
 return `<fieldset><legend>Chronology (optional)</legend><p class="muted">Signed years: negative for BCE, positive for CE. Leave unknown dates blank. No year zero.</p>
 <label>Start year<input name="date_from" type="number" step="1" value="${escapeHtml(c.date_from??'')}" data-management-draft></label>
 <label>End year<input name="date_to" type="number" step="1" value="${escapeHtml(c.date_to??'')}" data-management-draft></label>
 <label>Date range label<input name="date_range" maxlength="500" value="${escapeHtml(c.date_range??'')}" data-management-draft placeholder="For example: c. 500 BCE to 200 CE"></label></fieldset>`;
}
function managementDates(form){return Object.fromEntries(['date_from','date_to','date_range'].map(k=>[k,form.elements[k].value]));}
function markManagementSaved(form){for(const el of form.querySelectorAll('[data-management-draft]'))el.dataset.original=el.value;markEditorDirty();}
function bindManagementDrafts(container){for(const el of container.querySelectorAll('[data-management-draft]')){el.dataset.original=el.value;el.addEventListener('input',markEditorDirty);el.addEventListener('change',markEditorDirty);}}
function openManagedNewTerm(){
 if(!managedVocabulary()||!allowEditorNavigation())return;
 creatingConcept=true;document.getElementById('conceptEmpty').hidden=true;document.getElementById('conceptDetail').hidden=false;
 document.getElementById('conceptTitle').textContent='New term';document.getElementById('conceptId').textContent='ID allocated when saved';document.getElementById('conceptLevel').textContent='';document.querySelector('.detail-tabs').hidden=true;
 const box=document.getElementById('detailContent');
 box.innerHTML=`<form id="managedNewTerm" class="new-concept-form"><p>Saving adds this term to the database lookup. Publish ${escapeHtml(vocabularyTitle())} to update the Vocabulary Explorer.</p>
 ${LANGUAGES.map(([lang,name])=>`<label>${escapeHtml(name)} preferred label${lang==='en'?' (required)':''}<input name="label_${lang}" maxlength="500" ${lang==='en'?'required':''} data-management-draft></label>`).join('')}
 ${managedVocabulary()==='hierarchical'?`<label>Parent<select name="parent_id" data-management-draft><option value="">No parent - top concept</option>${activeHierarchyConcepts.filter(c=>Number(String(c.level).replace(/^L/,''))<4).map(c=>`<option value="${escapeHtml(c.concept_id)}">${escapeHtml(c.en_label)} (${escapeHtml(c.concept_id)})</option>`).join('')}</select></label>${managementDateFields()}`:''}
 <button>Create term</button><button type="button" data-cancel>Cancel</button><span class="save-status" role="status"></span></form>`;
 bindManagementDrafts(box);box.querySelector('[data-cancel]').onclick=()=>{if(!allowEditorNavigation())return;creatingConcept=false;if(selectedConcept)loadConcept(selectedConcept.concept.concept_id,true);else{document.getElementById('conceptDetail').hidden=true;document.getElementById('conceptEmpty').hidden=false;}};
 const form=box.querySelector('form');form.onsubmit=async event=>{
  event.preventDefault();const button=form.querySelector('button'),status=form.querySelector('.save-status');button.disabled=true;
  const body={labels:Object.fromEntries(LANGUAGES.map(([lang])=>[lang,form.elements['label_'+lang].value]))};
  if(managedVocabulary()==='hierarchical')Object.assign(body,managementDates(form),{parent_id:form.elements.parent_id.value||null});
  try{const result=await api(`/api/vocabularies/${selectedVocabularyCode}/concepts`,{method:'POST',body:JSON.stringify(body)});markManagementSaved(form);creatingConcept=false;await Promise.all([loadHierarchyTree(),loadVocabularySummary()]);await loadConcept(result.concept.concept_id,true);}
  catch(e){status.textContent=e.message;}finally{button.disabled=false;}
 };
}
function openManagedTerm(){
 if(!managedVocabulary()||!selectedConcept||!allowEditorNavigation())return;
 const c=selectedConcept.concept,retired=c.lifecycle_status==='retired',box=document.getElementById('conceptManagementContent');
 document.getElementById('conceptManagementTitle').textContent='Manage '+c.concept_id;
 box.innerHTML=`${!retired&&managedVocabulary()==='hierarchical'?`<form data-action="dates" class="concept-management-section">${managementDateFields(c)}<button>Save chronology</button><span class="save-status"></span></form>
 <form data-action="parent" class="concept-management-section"><h3>Change parent</h3><p class="muted">Same-level moves retain the ID. A move to another level creates a successor for an unused leaf term.</p><select name="parent_id" data-management-draft><option value="">No parent</option>${managementOptions(c.parent_id,true)}</select><button>Save parent</button><span class="save-status"></span></form>`:''}
 ${`<form data-action="retire" class="concept-management-section"><h3>${retired?'Replace values on existing records':'Retire term'}</h3><p class="muted">Retiring prevents new assignments and preserves historical labels. Choose whether to keep existing record values or replace them after reviewing a preview.</p><label class="replacement-checkbox"><input type="checkbox" name="replace_records" ${retired?'required':''}><span>Replace values in affected records</span></label>
 <div class="replacement-term-choice" data-replacement-choice><label>Replacement term<select name="replacement_concept_id" aria-describedby="replacementTermHelp"><option value="">No replacement</option>${managementOptions(c.replaced_by_concept_id||'')}</select></label><p id="replacementTermHelp" data-replacement-help class="muted">You can retire this term without choosing a replacement. Existing records will keep their current values.</p></div>
 <div data-replacement-panel hidden><p data-collection-help>Choose which records to update.</p><fieldset data-workspaces>Loading workspaces...</fieldset><button type="button" data-preview-button>Preview affected records</button><p data-preview-status role="status"></p><div data-preview-list></div><p class="muted">A checked replacement updates the reviewed records and retires the term in one transaction. Unchecked retirement leaves existing record values unchanged.</p></div><button>${retired?'Apply replacement':'Retire term'}</button><span class="save-status"></span></form>`}
 <form data-action="delete" class="concept-management-section"><h3>Delete unused term</h3><p class="muted">Record use, narrower terms and references block deletion. The ID stays reserved.</p><label>Enter ${escapeHtml(c.concept_id)}<input name="confirm_id" required autocomplete="off"></label><button class="danger-button">Delete term</button><span class="save-status"></span></form>`;
 bindManagementDrafts(box);
 for(const form of box.querySelectorAll('form'))form.onsubmit=async event=>{
  event.preventDefault();const action=form.dataset.action,status=form.querySelector('.save-status'),buttons=[...box.querySelectorAll('button')];
  if(action!=='dates'&&[...box.querySelectorAll('[data-management-draft]')].some(el=>!form.contains(el)&&el.value!==el.dataset.original)){status.textContent='Save or discard the changes in the other sections first.';return;}
  const replaceRecords=action==='retire'&&form.elements.replace_records.checked;
  const preview=form.replacementPreview;
  if(replaceRecords&&(!preview||preview.blocked_count)){status.textContent='Generate and review an unblocked replacement preview first.';return;}
  if(action==='retire'&&!confirm(replaceRecords?`${retired?'Update records for retired term':'Retire'} ${c.en_label||c.concept_id} and update ${preview.count} records in ${preview.schemas.map(replacementWorkspaceLabel).join(', ')}?`:'Retire this term while retaining its existing record values?'))return;
  const body={expected:selectedConcept.version,confirm_id:c.concept_id};
  if(action==='dates')Object.assign(body,managementDates(form));
  if(action==='parent')body.parent_id=form.elements.parent_id.value||null;
  if(action==='retire'){
   body.replacement_concept_id=form.elements.replacement_concept_id.value||null;
   body.replace_records=replaceRecords;
   if(replaceRecords){body.schemas=preview.schemas;body.preview_token=preview.preview_token;}
  }
  if(action==='delete')body.confirm_id=form.elements.confirm_id.value;
  buttons.forEach(b=>b.disabled=true);managementDialog.dataset.saving='true';document.getElementById('closeConceptManagement').disabled=true;status.textContent='Checking and saving...';
  try{
   const result=await api(`/api/vocabularies/${selectedVocabularyCode}/concepts/${encodeURIComponent(c.concept_id)}${action==='delete'?'':'/'+action}`,{method:action==='delete'?'DELETE':action==='retire'?'POST':'PUT',body:JSON.stringify(body)});
   if(action==='delete')showManagedActionFeedback(`Deleted ${c.en_label||c.label_en||c.concept_id} (${c.concept_id}). No business records were changed. The concept ID stays reserved.`);
   if(action==='retire')showManagedActionFeedback(result.record_update?`${retired?'Retired term:':'Retired'} ${c.en_label||c.concept_id}. Updated ${result.record_update.record_count} record${result.record_update.record_count===1?'':'s'} in ${result.record_update.schemas.map(replacementWorkspaceLabel).join(', ')}. Change reference: ${result.record_update.operation_id}.`:`Retired ${c.en_label||c.concept_id}. Existing record values were retained.`);
   markManagementSaved(form);selectedConcept.version=result.version||selectedConcept.version;
   if(hasWorkbenchEditorChanges()){status.textContent='Saved. Other unsaved changes remain in this dialog.';return;}
   managementDialog.close();document.getElementById('termActionFeedback')?.scrollIntoView({block:'nearest'});document.getElementById('showRetiredConcepts').checked=action==='retire';
   await Promise.all([loadHierarchyTree(),loadVocabularySummary()]);
   if(action==='delete'){selectedConcept=null;document.getElementById('conceptDetail').hidden=true;document.getElementById('conceptEmpty').hidden=false;}
   else await loadConcept(result.concept.concept_id,true);
  }catch(e){status.textContent=e.message;if(action==='delete')form.elements.confirm_id.value='';markEditorDirty();}finally{buttons.forEach(b=>b.disabled=false);delete managementDialog.dataset.saving;document.getElementById('closeConceptManagement').disabled=false;}
 };
 managementDialog.showModal();
 bindReplacementControls(box,c);
}

function replacementWorkspaceLabel(schema){return {public:'CAAL records',kg:'Kyrgyzstan workspace',kz:'Kazakhstan workspace',tj:'Tajikistan workspace',tm:'Turkmenistan workspace',uz:'Uzbekistan workspace'}[schema]||'Other workspace';}
function replacementRecordType(table){return {CAAL_Monuments:'Monuments',CAAL_Archive:'Archive',CAAL_RS3_Line:'Remote sensing lines',CAAL_RS3_Poly:'Remote sensing polygons',CAAL_RS3_Group:'Remote sensing groups',CAAL_Vernacular:'Vernacular buildings',CAAL_Institution:'Institutions',CAAL_Datasets:'Datasets',CAAL_Cartography:'Cartography'}[table]||'Records';}
function replacementValueLabel(value){if(value==null)return '(empty)';if(Array.isArray(value))return value.map(replacementValueLabel).join('; ');return typeof value==='object'?JSON.stringify(value):String(value);}
function replacementPreviewRows(preview){
 return preview.records.flatMap(r=>{
  const changed=Object.entries(r.changes);
  if(!changed.length)return [[replacementWorkspaceLabel(r.schema),replacementRecordType(r.table),r.caal_id||`No CAAL ID (internal ID: ${r.record_id})`,'',JSON.stringify(r.before_values),'',r.blocked_reason||'']];
  return changed.map(([field,v])=>[replacementWorkspaceLabel(r.schema),replacementRecordType(r.table),r.caal_id||`No CAAL ID (internal ID: ${r.record_id})`,field,replacementValueLabel(v.before),replacementValueLabel(v.after),r.blocked_reason||'']);
 });
}
function downloadReplacementPreview(preview){
 const cell=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 const csv=[['Record collection','Record type','CAAL ID','Field','Current value','Proposed value','Review note'],...replacementPreviewRows(preview)].map(row=>row.map(cell).join(',')).join('\r\n');
 const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
 const link=document.createElement('a');link.href=url;link.download='term-replacement-preview.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function bindReplacementControls(box,c){
 const form=box.querySelector('[data-action="retire"]');if(!form)return;
 const enabled=form.elements.replace_records,panel=form.querySelector('[data-replacement-panel]'),choices=form.querySelector('[data-workspaces]'),status=form.querySelector('[data-preview-status]'),list=form.querySelector('[data-preview-list]');
 let request=0;enabled.disabled=true;
 const invalidate=()=>{request++;form.replacementPreview=null;list.innerHTML='';status.textContent=enabled.checked?'Choose the records to include and generate a preview.':'';};
 const replacementSelect=form.elements.replacement_concept_id,choice=form.querySelector('[data-replacement-choice]'),help=form.querySelector('[data-replacement-help]');
 const syncReplacementChoice=()=>{
  replacementSelect.required=enabled.checked;
  replacementSelect.options[0].textContent=enabled.checked?'Choose a replacement term':'No replacement';
  choice.classList.toggle('replacement-required',enabled.checked);
  help.textContent=enabled.checked?(replacementSelect.value?'This term will replace the current value in the records you select below.':'Choose a replacement term below before previewing affected records.'):'You can retire this term without choosing a replacement. Existing records will keep their current values.';
 };
 enabled.addEventListener('change',()=>{panel.hidden=!enabled.checked;syncReplacementChoice();invalidate();});
 replacementSelect.addEventListener('change',()=>{syncReplacementChoice();invalidate();});choices.addEventListener('change',invalidate);
 syncReplacementChoice();
 const code=selectedVocabularyCode;
 try{
  const data=await api(`/api/vocabularies/${code}/replacement-options`);if(!form.isConnected)return;
  form.querySelector('[data-collection-help]').textContent=data.workspaces.includes('public')?'CAAL records are selected by default. Include national workspace records only if needed. Records in collections you do not select keep their original term.':'Choose which available records to update. Records outside the selected collections keep their original term.';
  choices.innerHTML=data.workspaces.length?[...data.workspaces].sort((a,b)=>a==='public'?-1:b==='public'?1:replacementWorkspaceLabel(a).localeCompare(replacementWorkspaceLabel(b))).map(schema=>`<label class="replacement-checkbox"><input type="checkbox" name="replacement_workspace" value="${escapeHtml(schema)}" ${schema==='public'?'checked':''}><span>${escapeHtml(replacementWorkspaceLabel(schema))}</span></label>`).join(''):'No record collections are available to this account for replacement.';
  enabled.disabled=!data.workspaces.length;
 }catch(e){choices.textContent=e.message;enabled.disabled=true;}
 form.querySelector('[data-preview-button]').addEventListener('click',async()=>{
  const schemas=[...choices.querySelectorAll('input:checked')].map(i=>i.value),replacement=form.elements.replacement_concept_id.value;
  if(!replacement||!schemas.length){status.textContent='Choose a replacement and at least one record collection.';return;}
  invalidate();const current=++request,button=form.querySelector('[data-preview-button]');button.disabled=true;status.textContent='Checking affected records...';
  try{
   const result=await api(`/api/vocabularies/${code}/concepts/${encodeURIComponent(c.concept_id)}/replacement-preview`,{method:'POST',body:JSON.stringify({replacement_concept_id:replacement,schemas})});
   if(current!==request||!form.isConnected)return;
   const p=result.preview;form.replacementPreview=p;
   status.textContent=`${p.count} affected records. ${p.blocked_count?`${p.blocked_count} need manual review; the update is blocked.`:'Review the proposed changes before pressing Retire term.'}`;
   const rows=replacementPreviewRows(p);
   list.innerHTML=`<p>Showing ${Math.min(rows.length,100)} of ${rows.length} field changes. <button type="button" data-download-preview>Download full preview (CSV)</button></p><div style="overflow:auto;max-height:24rem"><table class="data-table"><thead><tr>${['Record collection','Record type','CAAL ID','Field','Current','Proposed','Review note'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.slice(0,100).map(row=>'<tr>'+row.map(v=>`<td>${escapeHtml(v)}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`;
   list.querySelector('[data-download-preview]').onclick=()=>downloadReplacementPreview(p);
  }catch(e){if(current===request)status.textContent=e.message;}finally{button.disabled=false;}
 });
}
