const ALIGNMENT_API = "/api/vocabularies/site-types/alignments";
const ALIGNMENT_RELATIONS = [
  ["exactMatch","Exact match","CAAL and AAT terms have the same meaning."],
  ["closeMatch","Close match","CAAL and AAT terms have similar, but not necessarily identical, meanings."],
  ["broadMatch","AAT term is broader","The AAT term has a broader scope than the CAAL term."],
  ["narrowMatch","AAT term is narrower","The AAT term has a narrower scope than the CAAL term."],
  ["relatedMatch","Related terms","CAAL and AAT terms are related without an equivalence or broader/narrower assertion."]
];
const alignmentState={source:null,target:null,rows:[],liveRows:[],candidates:[],coverage:[],coverageReady:false,coverageRequest:0,sourceRequest:0,targetRequest:0,searchRequest:0,listRequest:0,offset:0,total:0,limit:30,dirty:false,decision:null,user:null};
const alignmentEl=id=>document.getElementById(id);
const alignmentEscape=value=>escapeHtml(value);
function alignmentRelation(value){return ALIGNMENT_RELATIONS.find(row=>row[0]===value)?.[1]||value;}
function alignmentStatus(value){return value==="deprecated"?"Withdrawn":value.charAt(0).toUpperCase()+value.slice(1);}
function alignmentGettyLink(uri,label){
  const id=/^http:\/\/vocab\.getty\.edu\/aat\/([0-9]{9})$/.exec(String(uri))?.[1];
  return id?`<a href="https://vocab.getty.edu/aat/${id}" target="_blank" rel="noopener">${alignmentEscape(label||id)}</a>`:alignmentEscape(label||uri);
}
async function renderConceptMatches(panel, conceptId) {
  panel.textContent = "Loading saved Getty AAT matches…";
  try {
    const { rows } = await api(`${ALIGNMENT_API}/source/${encodeURIComponent(conceptId)}`);
    if (!panel.isConnected) return;
    panel.innerHTML = rows.length ? `<h3>Getty AAT matches</h3>
      <p class="muted">Use Alignments to add or review a match.</p>
      <table class="data-table"><thead><tr><th>Getty AAT concept</th><th>Relationship</th><th>Status</th></tr></thead>
      <tbody>${rows.map(row => `<tr>
        <td>${alignmentGettyLink(row.target_uri, row.target_label)}</td>
        <td>${escapeHtml(alignmentRelation(row.relation))}</td>
        <td>${escapeHtml(alignmentStatus(row.status))}</td>
      </tr>`).join("")}</tbody></table>` : '<p class="empty-state">No saved Getty AAT matches for this concept.</p>';
  } catch (error) {
    if (panel.isConnected) panel.textContent = error.message;
  }
}

function gettyScopeNotesForLanguage(candidate, language) {
  const notes = candidate?.definitions;
  return (Array.isArray(notes) ? notes : [])
    .filter(note => typeof note?.language === "string"
      && note.language.toLowerCase().split("-")[0] === language
      && typeof note.text === "string" && note.text.trim())
    .map(note => ({ language: note.language.toLowerCase(), text: note.text.trim() }));
}

const pendingGettyScopeNoteLookups = new Map();

async function loadGettyScopeNoteSuggestions(container) {
  const lookups = new Map();
  for (const panel of container.querySelectorAll("[data-getty-note-lookup]")) {
    const id = panel.dataset.gettyNoteLookup;
    delete panel.dataset.gettyNoteLookup;
    if (!lookups.has(id)) lookups.set(id, []);
    lookups.get(id).push(panel);
  }

  // Process each visible list in order so a page of results does not flood Getty.
  for (const [id, panels] of lookups) {
    if (!panels.some(panel => panel.isConnected)) continue;
    let lookup = pendingGettyScopeNoteLookups.get(id);
    if (!lookup) {
      lookup = api(`${ALIGNMENT_API}/aat/${encodeURIComponent(id)}`)
        .finally(() => pendingGettyScopeNoteLookups.delete(id));
      pendingGettyScopeNoteLookups.set(id, lookup);
    }
    try {
      const { candidate } = await lookup;
      for (const panel of panels) {
        if (!panel.isConnected) continue;
        const status = panel.querySelector('[role="status"]');
        if (candidate.deprecated) {
          status.textContent = "Getty has retired this AAT concept. Review the match in Alignments.";
          continue;
        }
        const notes = gettyScopeNotesForLanguage(candidate, panel.dataset.gettyNoteLanguage);
        if (notes.length) {
          status.textContent = "Scope note from Getty AAT";
          panel.querySelector("[data-getty-live-notes]").innerHTML = renderGettyNoteTexts(notes);
        } else {
          status.textContent = `Getty did not return a ${panel.dataset.gettyNoteLanguageName} scope note for this concept.`;
        }
      }
    } catch (error) {
      for (const panel of panels) {
        if (panel.isConnected) panel.querySelector('[role="status"]').textContent = `Could not check Getty: ${error.message}`;
      }
    }
  }
}

async function renderConceptGettySuggestions(container, concept) {
  const languagesWithText = new Set(
    [...(concept.definitions || []), ...(concept.scope_notes || [])]
      .filter(row => row.note?.trim()).map(row => row.lang)
  );
  const fields = Array.from(container.querySelectorAll("[data-concept-getty-language]"));
  for (const field of fields) field.replaceChildren();
  const gaps = fields.filter(field => !languagesWithText.has(field.dataset.conceptGettyLanguage));
  if (!gaps.length || concept.concept.lifecycle_status === "retired") return;

  const vocabulary = selectedVocabularyCode;
  try {
    const { rows } = await api(`${ALIGNMENT_API}/source/${encodeURIComponent(concept.concept.concept_id)}`);
    if (vocabulary !== selectedVocabularyCode || concept !== selectedConcept) return;
    const matches = rows.filter(row => row.relation === "exactMatch" && row.status === "accepted"
      && !row.candidate_snapshot?.deprecated);
    for (const field of gaps) {
      const lang = field.dataset.conceptGettyLanguage;
      if (!field.isConnected || [...(concept.definitions || []), ...(concept.scope_notes || [])]
        .some(row => row.lang === lang && row.note?.trim())) continue;
      const suggestions = matches.map(row => ({
        uri: row.target_uri, label: row.target_label,
        notes: gettyScopeNotesForLanguage(row.candidate_snapshot, lang)
      }));
      const languageName = LANGUAGES.find(([code]) => code === lang)?.[1] || lang;
      field.innerHTML = renderGettyScopeNoteSuggestions(suggestions, lang, languageName);
    }
    loadGettyScopeNoteSuggestions(container);
  } catch {
    // Definition and scope-note editing remain available if alignments cannot be loaded.
  }
}

function resetAlignments(){
  alignmentState.sourceRequest++;alignmentState.targetRequest++;alignmentState.searchRequest++;alignmentState.listRequest++;alignmentState.coverageRequest++;
  Object.assign(alignmentState,{source:null,target:null,rows:[],liveRows:[],candidates:[],coverage:[],coverageReady:false,offset:0,total:0,dirty:false,decision:null,user:null});
  alignmentEl("alignmentDecisionDialog").close();
  alignmentEl("alignmentSource").innerHTML='<option value="">Choose a concept</option>';
  alignmentEl("alignmentSourceDetail").innerHTML='<p class="muted">Choose a CAAL concept to compare with AAT.</p>';
  for(const id of ["alignmentCandidates","alignmentTargetDetail","alignmentSaved","alignmentCounts","alignmentSourceMappings","alignmentCoverageCounts"]) alignmentEl(id).innerHTML="";
  alignmentEl("alignmentCoverageFilter").value="";alignmentEl("alignmentCoverageStatus").textContent="Concepts with accepted and proposed alignments appear under both Mapped and Awaiting approval.";alignmentEl("alignmentCandidateSort").value="suggested";
  for(const id of ["alignmentSearch","alignmentSearchStatus","alignmentListStatus","alignmentPage"]) {
    if(id==="alignmentSearch") alignmentEl(id).value="";else alignmentEl(id).textContent="";
  }
  alignmentEl("alignmentAllTerms").checked=false;
  alignmentEl("alignmentSearchButton").disabled=false;
  alignmentEl("alignmentStatusFilter").value="";
}
function allowAlignmentNavigation(){
  if(!alignmentState.dirty)return true;
  if(!window.confirm("Leave the unsaved alignment proposal?"))return false;
  alignmentState.dirty=false;
  alignmentEl("alignmentProposalForm")?.reset();
  if(alignmentEl("alignmentRelationHelp"))alignmentEl("alignmentRelationHelp").textContent="";
  return true;
}
async function loadAlignmentsView(){
  await loadAlignmentCoverage();
  const select=alignmentEl("alignmentSource");
  const old=select.value;
  const concepts=activeHierarchyConcepts;
  select.innerHTML='<option value="">Choose a concept</option>'+concepts.map(c=>`<option value="${alignmentEscape(c.concept_id)}">${alignmentEscape(conceptNavigationLabel(c))} (${alignmentEscape(c.concept_id)})</option>`).join("");
  const selected=workspaceSelectedId || old || (selectedConcept?.concept?.lifecycle_status!=="retired"?selectedConcept?.concept?.concept_id:"");
  if(concepts.some(c=>c.concept_id===selected))select.value=selected;
  if(!select.value)alignmentEl("alignmentAllTerms").checked=true;
  if(select.value && alignmentState.source?.concept?.concept_id!==select.value) await selectAlignmentSource(select.value);
  else await loadSavedAlignments();
}
async function loadAlignmentCoverage(){
  const request=++alignmentState.coverageRequest;
  alignmentEl("alignmentCoverageStatus").textContent="Loading mapping coverage...";
  try{
    const data=await api(`${ALIGNMENT_API}/coverage`);if(request!==alignmentState.coverageRequest)return;
    alignmentState.coverage=data.rows;alignmentState.coverageReady=true;
    alignmentEl("alignmentCoverageStatus").textContent="Concepts with accepted and proposed alignments appear under both Mapped and Awaiting approval.";
    alignmentEl("alignmentCoverageCounts").innerHTML=[["","All concepts",data.counts.total],["unmapped","No mapping",data.counts.unmapped],["awaiting","Awaiting approval",data.counts.awaiting],["mapped","Mapped",data.counts.mapped]].map(([key,label,count])=>`<button type="button" data-coverage-filter="${key}" class="${alignmentEl('alignmentCoverageFilter').value===key?'active':''}">${label} <strong>${count}</strong></button>`).join("");
    alignmentEl("alignmentCoverageCounts").querySelectorAll("[data-coverage-filter]").forEach(b=>b.addEventListener("click",()=>{alignmentEl("alignmentCoverageFilter").value=b.dataset.coverageFilter;applyAlignmentCoverageFilter();}));
    renderHierarchyTree();
  }catch(error){if(request!==alignmentState.coverageRequest)return;alignmentState.coverageReady=false;alignmentState.coverage=[];alignmentEl("alignmentCoverageCounts").innerHTML="";alignmentEl("alignmentCoverageStatus").textContent=error.message;renderHierarchyTree();}
}
function applyAlignmentCoverageFilter(){
  const filter=alignmentEl("alignmentCoverageFilter").value;
  alignmentEl("alignmentCoverageCounts").querySelectorAll("[data-coverage-filter]").forEach(b=>b.classList.toggle("active",b.dataset.coverageFilter===filter));
  if(filter){for(const r of alignmentState.coverage.filter(r=>alignmentCoverageMatches(r,filter)))expandPathToConcept(r.concept_id);}
  renderHierarchyTree();
}
function renderSourceLiveMappings(){
  alignmentState.liveRows.sort((a,b)=>ALIGNMENT_RELATIONS.findIndex(r=>r[0]===a.relation)-ALIGNMENT_RELATIONS.findIndex(r=>r[0]===b.relation)||Number(b.status==='accepted')-Number(a.status==='accepted')||Number(a.alignment_id)-Number(b.alignment_id));
  alignmentEl("alignmentSourceMappings").innerHTML=alignmentState.liveRows.length?`<div class="alignment-saved-indicator">Saved mappings</div>${alignmentState.liveRows.map(r=>`<button type="button" class="secondary" data-live-alignment="${r.alignment_id}">${alignmentEscape(alignmentRelation(r.relation))} · ${alignmentEscape(r.target_label)} <span class="muted">(${alignmentStatus(r.status)})</span></button>`).join("")}`:"";
  alignmentEl("alignmentSourceMappings").querySelectorAll("[data-live-alignment]").forEach(b=>b.addEventListener("click",()=>{const r=alignmentState.liveRows.find(r=>String(r.alignment_id)===b.dataset.liveAlignment);if(r)compareAlignmentCandidate(r.target_uri.split('/').pop(),r.search_text,r);}));
}
async function selectAlignmentSource(id,restore=true){
  const request=++alignmentState.sourceRequest;
  alignmentState.targetRequest++;alignmentState.searchRequest++;
  alignmentState.source=null;alignmentState.target=null;alignmentState.liveRows=[];alignmentState.candidates=[];alignmentState.dirty=false;alignmentState.offset=0;
  renderSourceLiveMappings();workspaceMarkConcept(id);
  alignmentState.listRequest++;
  alignmentEl("alignmentAllTerms").checked=!id;
  alignmentEl("alignmentSaved").innerHTML="";
  alignmentEl("alignmentSearchButton").disabled=false;
  alignmentEl("alignmentCandidates").innerHTML="";alignmentEl("alignmentTargetDetail").innerHTML="";alignmentEl("alignmentSearchStatus").textContent="";
  alignmentEl("alignmentSourceDetail").textContent=id?"Loading concept...":"Choose a CAAL concept to compare with AAT.";
  alignmentEl("alignmentSearch").value="";
  if(!id){await loadSavedAlignments();return;}
  try{
    const [source,live]=await Promise.all([api(`/api/vocabularies/site-types/concepts/${encodeURIComponent(id)}`),api(`${ALIGNMENT_API}/source/${encodeURIComponent(id)}`)]);
    if(request!==alignmentState.sourceRequest)return;
    alignmentState.source=source;
    alignmentState.liveRows=live.rows;renderSourceLiveMappings();
    const preferred=source.labels.filter(row=>String(row.status).toLowerCase()==="preferred");
    const english=preferred.find(row=>row.lang==="en")?.label||source.concept.en_label||id;
    alignmentEl("alignmentSearch").value=english;
    alignmentEl("alignmentSourceDetail").innerHTML=`
      <h4>${alignmentEscape(english)}</h4><p class="muted alignment-id">${alignmentEscape(id)} · ${alignmentEscape(source.concept.level||"")}</p>
      ${source.hierarchy.parent?`<p class="alignment-parent">Parent: ${alignmentEscape(source.hierarchy.parent.label_en||source.hierarchy.parent.concept_id)}</p>`:""}
      <div class="alignment-labels">${preferred.map(l=>`<span><strong>${alignmentEscape(l.lang)}</strong> ${alignmentEscape(l.label)}</span>`).join("")}</div>
      <h5>Definitions</h5>${source.definitions.length?source.definitions.map(d=>`<div class="alignment-definition"><span class="muted">${alignmentEscape(d.lang)}</span><p>${alignmentEscape(d.note)}</p></div>`).join(""):'<p class="muted">No definitions recorded.</p>'}
      ${source.scope_notes?.length?`<details><summary>Scope notes</summary>${source.scope_notes.map(n=>`<p><strong>${alignmentEscape(n.lang)}</strong> ${alignmentEscape(n.note)}</p>`).join("")}</details>`:""}`;
    await loadSavedAlignments();
    if(restore&&request===alignmentState.sourceRequest&&alignmentState.liveRows.length){const row=alignmentState.liveRows[0];await compareAlignmentCandidate(row.target_uri.split('/').pop(),row.search_text,row);}
  }catch(error){if(request===alignmentState.sourceRequest)alignmentEl("alignmentSourceDetail").textContent=error.message;}
}
async function searchAlignmentCandidates(event){
  event?.preventDefault();
  if(!allowAlignmentNavigation())return;
  const text=alignmentEl("alignmentSearch").value.trim();
  if(!text){alignmentEl("alignmentSearchStatus").textContent="Enter a term or AAT ID.";return;}
  const request=++alignmentState.searchRequest;
  alignmentState.targetRequest++;alignmentState.target=null;alignmentState.candidates=[];
  alignmentEl("alignmentTargetDetail").innerHTML="";alignmentEl("alignmentCandidates").innerHTML="";
  const status=alignmentEl("alignmentSearchStatus");status.textContent="Searching Getty AAT...";
  alignmentEl("alignmentSearchButton").disabled=true;
  try{
    const data=await api(`${ALIGNMENT_API}/aat/search?${new URLSearchParams({q:text})}`);
    if(request!==alignmentState.searchRequest)return;
    status.textContent=data.results.length?(data.has_more?"Showing 20 candidates. Refine the search for more specific results.":`${data.results.length} candidate${data.results.length===1?"":"s"}.`):"No AAT candidates found. Try another term or an AAT ID.";
    alignmentState.candidates=data.results;alignmentState.candidateSearch=text;renderAlignmentCandidates();
  }catch(error){if(request===alignmentState.searchRequest)status.textContent=error.message;}
  finally{if(request===alignmentState.searchRequest)alignmentEl("alignmentSearchButton").disabled=false;}
}
function alignmentLabelKey(value){return String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();}
function alignmentCandidateRank(candidate){
  const label=alignmentLabelKey(candidate.label),source=alignmentLabelKey(alignmentState.source?.concept?.en_label),query=alignmentLabelKey(alignmentState.candidateSearch);
  if(label && [source,query].includes(label))return 0;
  if([source,query].some(q=>q&&(label.startsWith(q)||q.startsWith(label))))return 1;
  return 2;
}
function renderAlignmentCandidates(){
  const alphabetical=alignmentEl("alignmentCandidateSort").value==="alphabetical";
  const results=[...alignmentState.candidates].sort((a,b)=>(alphabetical?0:alignmentCandidateRank(a)-alignmentCandidateRank(b))||a.label.localeCompare(b.label)||a.id.localeCompare(b.id));
  alignmentEl("alignmentCandidates").innerHTML=results.length?`<p class="muted alignment-candidate-hint">Suggestions use label similarity; compare the definitions before choosing a relationship.</p><ul class="alignment-candidates">${results.map(c=>`<li><div><strong>${alignmentEscape(c.label)}</strong><span class="muted"> ${alignmentEscape(c.id)}</span>${alignmentCandidateRank(c)<2?`<span class="alignment-candidate-hint">${alignmentCandidateRank(c)===0?'Same label':'Similar label'}</span>`:""}${c.parent_string?`<p>${alignmentEscape(c.parent_string)}</p>`:""}</div><button type="button" class="secondary" data-alignment-compare="${alignmentEscape(c.id)}">Compare</button></li>`).join("")}</ul>`:"";
  alignmentEl("alignmentCandidates").querySelectorAll("[data-alignment-compare]").forEach(b=>b.addEventListener("click",()=>compareAlignmentCandidate(b.dataset.alignmentCompare,alignmentState.candidateSearch)));
}
function showSavedAlignmentInForm(saved){
  if(!alignmentEl("alignmentRelation"))return;
  if(saved){alignmentEl("alignmentRelation").value=saved.relation;alignmentEl("alignmentEvidence").value=saved.evidence||"";alignmentEl("alignmentRelationHelp").textContent=ALIGNMENT_RELATIONS.find(r=>r[0]===saved.relation)?.[2]||"";}
  for(const id of ["alignmentRelation","alignmentEvidence","alignmentProposeButton"])alignmentEl(id).disabled=!!saved;
  alignmentEl("alignmentProposeButton").textContent=saved?`${alignmentStatus(saved.status)} mapping`:"Save proposal";
  alignmentEl("alignmentProposalStatus").textContent=saved?`${alignmentStatus(saved.status)} · ${alignmentRelation(saved.relation)} saved.`:"";
  alignmentState.dirty=false;
}
async function compareAlignmentCandidate(id,searchText="",saved=null){
  if(!allowAlignmentNavigation())return;
  const request=++alignmentState.targetRequest;
  alignmentState.target=null;
  const panel=alignmentEl("alignmentTargetDetail");panel.textContent="Loading AAT concept...";
  try{
    saved=saved||alignmentState.liveRows.find(r=>r.target_uri.split('/').pop()===id)||null;
    const snapshot=saved?.candidate_snapshot;
    const data=snapshot?.uri&&snapshot.label&&Array.isArray(snapshot.labels)&&Array.isArray(snapshot.definitions)?{candidate:snapshot}:await api(`${ALIGNMENT_API}/aat/${encodeURIComponent(id)}`);
    if(request!==alignmentState.targetRequest)return;
    const c=data.candidate;alignmentState.target=c;
    panel.innerHTML=`<section class="alignment-selected-target"><div class="alignment-section-heading"><h4>${alignmentEscape(c.label)}</h4>${alignmentGettyLink(c.uri,"Open in Getty")}</div>
      ${data.candidate===snapshot?`<p class="muted alignment-saved-indicator">Saved AAT comparison${c.fetched_at?` · ${alignmentEscape(formatDate(c.fetched_at))}`:""}</p>`:""}
      <p class="muted alignment-id">AAT ${alignmentEscape(c.id)}</p>${c.deprecated?'<p class="error">Getty marks this concept as deprecated.</p>':""}
      ${c.parent_string?`<p class="alignment-parent">${alignmentEscape(c.parent_string)}</p>`:""}
      <h5>Definition / scope note</h5>${c.definitions.length?c.definitions.map(d=>`<div class="alignment-definition"><span class="muted">${alignmentEscape(d.language||"Unspecified language")}</span><p>${alignmentEscape(d.text)}</p></div>`).join(""):'<p class="muted">No scope note returned by Getty.</p>'}
      ${c.labels.length?`<details><summary>Labels (${c.labels.length})</summary><div class="alignment-labels">${c.labels.map(l=>`<span><strong>${alignmentEscape(l.language)}</strong> ${alignmentEscape(l.label)}</span>`).join("")}</div></details>`:""}
      ${alignmentState.source && !c.deprecated?`<form id="alignmentProposalForm" class="alignment-proposal-form">
        <label for="alignmentRelation">Relationship</label><select id="alignmentRelation" required><option value="">Choose a relationship</option>${ALIGNMENT_RELATIONS.map(([value,label])=>`<option value="${value}">${label}</option>`).join("")}</select>
        <p id="alignmentRelationHelp" class="muted"></p>
        <label for="alignmentEvidence">Reason / evidence (optional)</label><textarea id="alignmentEvidence" rows="3" maxlength="4000"></textarea>
        <button type="submit" id="alignmentProposeButton">Save proposal</button><p id="alignmentProposalStatus" class="save-status" role="status"></p>
      </form>`:!alignmentState.source?'<p class="muted">Choose a CAAL concept before proposing an alignment.</p>':""}
    </section>`;
    const relation=alignmentEl("alignmentRelation");
    if(relation)showSavedAlignmentInForm(saved);
    relation?.addEventListener("change",()=>{alignmentEl("alignmentRelationHelp").textContent=ALIGNMENT_RELATIONS.find(row=>row[0]===relation.value)?.[2]||"";alignmentState.dirty=!!relation.value||!!alignmentEl("alignmentEvidence").value;});
    alignmentEl("alignmentEvidence")?.addEventListener("input",()=>{alignmentState.dirty=!!relation.value||!!alignmentEl("alignmentEvidence").value;});
    alignmentEl("alignmentProposalForm")?.addEventListener("submit",async event=>{
      event.preventDefault();
      const sourceId=alignmentState.source?.concept?.concept_id;
      const button=alignmentEl("alignmentProposeButton"),status=alignmentEl("alignmentProposalStatus");
      if(!sourceId||!relation.value)return;
      button.disabled=true;status.textContent="Saving proposal...";
      try{
        const result=await api(ALIGNMENT_API,{method:"POST",body:JSON.stringify({source_concept_id:sourceId,target_uri:c.uri,relation:relation.value,evidence:alignmentEl("alignmentEvidence").value,search_text:searchText})});
        if(request!==alignmentState.targetRequest)return;
        alignmentState.liveRows.push(result.alignment);renderSourceLiveMappings();showSavedAlignmentInForm(result.alignment);
        alignmentState.offset=0;alignmentEl("alignmentStatusFilter").value="";
        await loadSavedAlignments();
        await loadAlignmentCoverage();
      }catch(error){if(request===alignmentState.targetRequest)status.textContent=error.message;}
      finally{button.disabled=alignmentState.liveRows.some(r=>r.target_uri===c.uri);}
    });
  }catch(error){if(request===alignmentState.targetRequest)panel.textContent=error.message;}
}
async function loadSavedAlignments(){
  const request=++alignmentState.listRequest;
  const status=alignmentEl("alignmentListStatus");status.textContent="Loading alignments...";
  const params=new URLSearchParams({offset:alignmentState.offset});
  if(alignmentEl("alignmentSource").value&&!alignmentEl("alignmentAllTerms").checked)params.set("source_concept_id",alignmentEl("alignmentSource").value);
  if(alignmentEl("alignmentStatusFilter").value)params.set("status",alignmentEl("alignmentStatusFilter").value);
  try{
    let data=await api(`${ALIGNMENT_API}?${params}`);
    if(request!==alignmentState.listRequest)return;
    if(data.total && data.offset>=data.total){alignmentState.offset=0;return loadSavedAlignments();}
    alignmentState.rows=data.rows;alignmentState.total=data.total;alignmentState.limit=data.limit;
    alignmentEl("alignmentCounts").innerHTML=Object.entries(data.counts).map(([key,value])=>`<span>${alignmentStatus(key)} <strong>${value}</strong></span>`).join("");
    status.textContent="";
    alignmentEl("alignmentSaved").innerHTML=data.rows.length?data.rows.map(a=>`<article class="alignment-saved-row">
      <div class="alignment-saved-main"><div><strong>${alignmentEscape(a.source_label)}</strong> <span class="muted">${alignmentEscape(a.source_concept_id)}</span><span class="alignment-relation">${alignmentEscape(alignmentRelation(a.relation))}</span>${alignmentGettyLink(a.target_uri,a.target_label)} <span class="muted">${alignmentEscape(a.target_uri.split('/').pop())}</span></div>
        <span class="alignment-status alignment-status-${alignmentEscape(a.status)}">${alignmentStatus(a.status)}</span></div>
      <p class="muted alignment-attribution">${a.imported_from_publication?"Imported from published mapping file":`Proposed by ${alignmentEscape(a.proposed_by_username)}`} · ${alignmentEscape(formatDate(a.proposed_at))}${a.reviewed_by_username?` · ${a.status==="deprecated"?"Withdrawn":"Reviewed"} by ${alignmentEscape(a.reviewed_by_username)}`:""}</p>
      ${a.evidence?`<p class="alignment-evidence">${alignmentEscape(a.evidence)}</p>`:""}
      ${a.review_note?`<p><strong>Review note:</strong> ${alignmentEscape(a.review_note)}</p>`:""}
      ${a.candidate_snapshot?.definitions?.length?`<details class="alignment-saved-definition"><summary>Saved AAT definition</summary>${a.candidate_snapshot.definitions.map(d=>`<p><span class="muted">${alignmentEscape(d.language)}</span> ${alignmentEscape(d.text)}</p>`).join("")}${a.candidate_snapshot.fetched_at?`<p class="muted">Retrieved ${alignmentEscape(formatDate(a.candidate_snapshot.fetched_at))}</p>`:""}</details>`:""}
      <div class="alignment-row-actions">${a.status==="proposed"?`<button type="button" data-alignment-action="accept" data-alignment-id="${a.alignment_id}">Approve</button><button type="button" class="secondary" data-alignment-action="reject" data-alignment-id="${a.alignment_id}">Reject</button>`:a.status==="accepted"?`<button type="button" class="secondary" data-alignment-action="deprecate" data-alignment-id="${a.alignment_id}">Withdraw</button>`:""}
        <button type="button" class="secondary" data-alignment-inspect="${a.alignment_id}">Inspect</button>
        <button type="button" class="secondary" data-alignment-history="${a.alignment_id}">History</button>
      </div><div id="alignmentHistory${a.alignment_id}"></div>
    </article>`).join(""):'<p class="empty-state">No alignments match this selection.</p>';
    alignmentEl("alignmentPrevious").disabled=alignmentState.offset===0;
    alignmentEl("alignmentNext").disabled=alignmentState.offset+data.limit>=data.total;
    alignmentEl("alignmentPage").textContent=data.total?`${data.offset+1}-${Math.min(data.offset+data.rows.length,data.total)} of ${data.total}`:"";
    alignmentEl("alignmentSaved").querySelectorAll("[data-alignment-action]").forEach(b=>b.addEventListener("click",()=>openAlignmentDecision(b.dataset.alignmentId,b.dataset.alignmentAction)));
    alignmentEl("alignmentSaved").querySelectorAll("[data-alignment-inspect]").forEach(b=>b.addEventListener("click",async()=>{
      if(!allowAlignmentNavigation())return;
      const row=alignmentState.rows.find(a=>String(a.alignment_id)===b.dataset.alignmentInspect);
      if(!row)return;
      alignmentEl("alignmentSource").value=row.source_concept_id;
      if(alignmentEl("alignmentSource").value){await selectAlignmentSource(row.source_concept_id,false);await compareAlignmentCandidate(row.target_uri.split('/').pop(),row.search_text);}
      else {alignmentEl("alignmentListStatus").textContent="This CAAL concept is retired. Its saved evidence remains in History.";}
    }));
    alignmentEl("alignmentSaved").querySelectorAll("[data-alignment-history]").forEach(b=>b.addEventListener("click",async()=>{
      const panel=alignmentEl(`alignmentHistory${b.dataset.alignmentHistory}`);
      if(panel.textContent){panel.textContent="";return;}
      panel.textContent="Loading history...";
      try{const result=await api(`${ALIGNMENT_API}/${b.dataset.alignmentHistory}/history`);panel.innerHTML=`<ul class="alignment-history">${result.events.map(e=>`<li><strong>${alignmentEscape(e.action)}</strong> · ${alignmentEscape(e.changed_by_username)} · ${alignmentEscape(formatDate(e.changed_at))}${e.new_data.review_note?`<p>${alignmentEscape(e.new_data.review_note)}</p>`:""}</li>`).join("")}</ul>`;}
      catch(error){panel.textContent=error.message;}
    }));
  }catch(error){if(request===alignmentState.listRequest)status.textContent=error.message;}
}
function openAlignmentDecision(id,action){
  const row=alignmentState.rows.find(a=>String(a.alignment_id)===String(id));if(!row)return;
  alignmentState.decision={row,action};
  const word={accept:"Approve",reject:"Reject",deprecate:"Withdraw"}[action];
  alignmentEl("alignmentDecisionTitle").textContent=`${word} alignment`;
  alignmentEl("alignmentDecisionSummary").innerHTML=`<p><strong>${alignmentEscape(row.source_label)}</strong> → ${alignmentEscape(row.target_label)}</p><p>${alignmentEscape(alignmentRelation(row.relation))}</p>${action==="deprecate"?'<p class="muted">The mapping will be removed from the public vocabulary on the next publication.</p>':action==="accept"?'<p class="muted">The mapping will be included in the next publication.</p>':""}`;
  alignmentEl("alignmentDecisionNote").value="";alignmentEl("alignmentDecisionStatus").textContent="";alignmentEl("alignmentDecisionConfirm").textContent=word;
  alignmentEl("alignmentDecisionDialog").showModal();
}
async function refreshAlignmentDecisions(){
  await Promise.all([loadSavedAlignments(),loadAlignmentCoverage()]);
  const id=alignmentState.source?.concept?.concept_id,request=alignmentState.sourceRequest;
  if(!id)return;
  try{
    const data=await api(`${ALIGNMENT_API}/source/${encodeURIComponent(id)}`);
    if(request!==alignmentState.sourceRequest)return;
    alignmentState.liveRows=data.rows;renderSourceLiveMappings();
    if(!alignmentState.dirty&&alignmentState.target)showSavedAlignmentInForm(data.rows.find(r=>r.target_uri===alignmentState.target.uri)||null);
  }catch(error){if(request===alignmentState.sourceRequest)alignmentEl("alignmentListStatus").textContent=error.message;}
}
alignmentEl("alignmentDecisionForm").addEventListener("submit",async event=>{
  event.preventDefault();const decision=alignmentState.decision;if(!decision)return;
  const dialog=alignmentEl("alignmentDecisionDialog");dialog.dataset.saving="true";
  alignmentEl("alignmentDecisionConfirm").disabled=true;alignmentEl("alignmentDecisionCancel").disabled=true;
  alignmentEl("alignmentDecisionStatus").textContent="Saving decision...";
  try{
    await api(`${ALIGNMENT_API}/${decision.row.alignment_id}/decision`,{method:"POST",body:JSON.stringify({action:decision.action,version:decision.row.version,note:alignmentEl("alignmentDecisionNote").value})});
    dialog.close();alignmentState.decision=null;await refreshAlignmentDecisions();
  }catch(error){alignmentEl("alignmentDecisionStatus").textContent=error.message;}
  finally{delete dialog.dataset.saving;alignmentEl("alignmentDecisionConfirm").disabled=false;alignmentEl("alignmentDecisionCancel").disabled=false;}
});
alignmentEl("alignmentDecisionCancel").addEventListener("click",()=>alignmentEl("alignmentDecisionDialog").close());
alignmentEl("alignmentDecisionDialog").addEventListener("cancel",event=>{if(event.currentTarget.dataset.saving)event.preventDefault();});
alignmentEl("alignmentSearchForm").addEventListener("submit",searchAlignmentCandidates);
alignmentEl("alignmentSource").addEventListener("change",event=>{
  if(!allowAlignmentNavigation()){event.target.value=alignmentState.source?.concept?.concept_id||"";return;}
  selectAlignmentSource(event.target.value);
});
for(const id of ["alignmentAllTerms","alignmentStatusFilter"])alignmentEl(id).addEventListener("change",()=>{alignmentState.offset=0;loadSavedAlignments();});
alignmentEl("alignmentRefresh").addEventListener("click",refreshAlignmentDecisions);
alignmentEl("alignmentCoverageFilter").addEventListener("change",applyAlignmentCoverageFilter);
alignmentEl("alignmentCandidateSort").addEventListener("change",renderAlignmentCandidates);
alignmentEl("alignmentPrevious").addEventListener("click",()=>{alignmentState.offset=Math.max(0,alignmentState.offset-alignmentState.limit);loadSavedAlignments();});
alignmentEl("alignmentNext").addEventListener("click",()=>{alignmentState.offset+=alignmentState.limit;loadSavedAlignments();});
document.querySelectorAll("[data-main-tab]").forEach(button=>button.addEventListener("click",event=>{if(button.dataset.mainTab!=="alignments"&&!allowAlignmentNavigation()){event.preventDefault();event.stopImmediatePropagation();}},{capture:true}));
window.addEventListener("beforeunload",event=>{if(alignmentState.dirty){event.preventDefault();event.returnValue="";}});
