async function addGettyScopeNoteSuggestions(pool, vocabulary, rows, language) {
  const eligible = new Map(rows
    .filter(row => !row.definition?.trim() && !row.has_scope_note)
    .map(row => [row.concept_id, row]));
  if (!eligible.size) return rows;

  const siteTypes = vocabulary === "site-types";
  const table = siteTypes ? "site_type_alignments" : "editor_alignments";
  const vocabularyFilter = siteTypes ? "" : "AND vocabulary_code = $2";
  const params = [[...eligible.keys()]];
  if (!siteTypes) params.push(vocabulary);
  let result;
  try {
    result = await pool.query(`
    SELECT source_concept_id, target_uri, target_label, candidate_snapshot
    FROM vocab_workbench.${table}
    WHERE source_concept_id = ANY($1::text[]) AND relation = 'exactMatch'
      AND status = 'accepted' ${vocabularyFilter}
    ORDER BY alignment_id
    `, params);
  } catch (error) {
    // Review also runs on installations where alignments have not been enabled.
    if (error.code === "42P01") return rows;
    throw error;
  }
  for (const match of result.rows) {
    const row = eligible.get(match.source_concept_id);
    const candidate = match.candidate_snapshot || {};
    if (candidate.deprecated) continue;
    const notes = (Array.isArray(candidate.definitions) ? candidate.definitions : [])
      .filter(note => typeof note?.language === "string" && note.language.toLowerCase().split("-")[0] === language && typeof note.text === "string")
      .map(note => ({ text: note.text.trim(), language: note.language.toLowerCase() }))
      .filter(note => note.text);
    (row.getty_suggestions ??= []).push({
      uri: match.target_uri,
      label: match.target_label,
      notes: [...new Map(notes.map(note => [JSON.stringify(note), note])).values()]
    });
  }
  return rows;
}

module.exports = { addGettyScopeNoteSuggestions };
