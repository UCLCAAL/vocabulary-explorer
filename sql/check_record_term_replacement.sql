-- Read-only checks, run as database owner.
SELECT current_database(),EXISTS(SELECT 1 FROM vocab_workbench.editor_migrations WHERE version='012_record_term_replacement') AS migration_012_applied;
SELECT source.vocabulary_code,array_agg(DISTINCT f.schema_name ORDER BY f.schema_name) FILTER(WHERE f.schema_name IS NOT NULL) AS available_collections
FROM vocab_workbench.managed_sources source LEFT JOIN vocab_workbench.retirement_guard_fields f USING(vocabulary_code) GROUP BY source.vocabulary_code ORDER BY 1;
SELECT operation_id,vocabulary_code,source_concept_id,replacement_concept_id,schemas,record_count,changed_by_username,changed_at
FROM vocab_workbench.term_replacement_operations ORDER BY operation_id DESC LIMIT 20;
-- Run with the chosen operation ID when reviewing a particular change:
-- SELECT schema_name,table_name,record_id,caal_id,before_values,after_values
-- FROM vocab_workbench.term_replacement_records WHERE operation_id=123;
SELECT NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
 WHERE n.nspname='vocab_workbench' AND p.proname IN ('replace_selection_value','preview_term_replacement','apply_term_replacement')
 AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS replacement_functions_restricted;
