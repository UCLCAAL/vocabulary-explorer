-- Run after 009 and 010, as the owner of managed_term_usage.
-- Does not delete any term or modify any record. Keeps the existing function's ACL.
BEGIN;
SET LOCAL lock_timeout='15s';
SET LOCAL statement_timeout='120s';
DO $check$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM vocab_workbench.editor_migrations WHERE version='010_retired_term_write_guard') THEN
  RAISE EXCEPTION 'Apply migration 010 before migration 011';
 END IF;
END $check$;
CREATE OR REPLACE FUNCTION vocab_workbench.managed_term_usage(slug text,cid text,aliases text[])
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,vocab_workbench,pg_temp AS $audit$
DECLARE src record; t record; fk record; original jsonb; source_name text; found boolean;
 known_values text[]; terms text[]; expression text; id_expression text; hit record;
BEGIN
 SELECT * INTO src FROM vocab_workbench.managed_sources WHERE vocabulary_code=slug;
 IF NOT FOUND THEN RAISE EXCEPTION 'Term management is not enabled for this list'; END IF;
 source_name:=format('%I.%I',src.source_schema,src.source_table);
 IF NOT EXISTS(SELECT 1 FROM vocab_workbench.retirement_guard_fields f WHERE f.vocabulary_code=slug) THEN
  RETURN format('No record usage mapping is configured for %s. Deletion cannot be verified; review the mappings before deleting.',slug);
 END IF;
 -- A newly created workspace or recognized field must not silently escape the audit.
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  JOIN vocab_workbench.retirement_field_rules rule ON rule.table_name=c.relname AND rule.vocabulary_code=slug
   AND rule.column_key=regexp_replace(regexp_replace(lower(a.attname),'[^a-z0-9]','','g'),'[0-9]+$','')
  LEFT JOIN vocab_workbench.retirement_guard_fields f ON f.schema_name=n.nspname AND f.table_name=c.relname AND f.column_name=a.attname AND f.vocabulary_code=slug
  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','p') AND NOT c.relispartition AND f.column_name IS NULL) THEN
  RETURN 'The record usage mappings need refreshing. Rerun migration 010 before deleting this term.';
 END IF;
 IF EXISTS(SELECT 1 FROM vocab_workbench.retirement_guard_fields f
  WHERE f.vocabulary_code=slug AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
   WHERE n.nspname=f.schema_name AND c.relname=f.table_name AND a.attname=f.column_name AND a.attnum>0 AND NOT a.attisdropped)) THEN
  RETURN 'A mapped record table or column has changed. Refresh the mappings before deleting this term.';
 END IF;
 SELECT array_agg(DISTINCT lower(btrim(value))) INTO terms FROM (
  SELECT unnest(aliases) AS value UNION ALL
  SELECT key_value FROM vocab_workbench.retirement_value_keys keys WHERE keys.vocabulary_code=slug AND keys.concept_id=cid
 ) all_keys WHERE NULLIF(btrim(value),'') IS NOT NULL;
 IF COALESCE(cardinality(terms),0)=0 THEN RAISE EXCEPTION 'No keys available for a complete usage audit'; END IF;
 SELECT array_agg(DISTINCT key_value) INTO known_values FROM vocab_workbench.retirement_value_keys keys WHERE keys.vocabulary_code=slug;
 -- Lock only relevant tables, in deterministic order, until the delete commits.
 FOR t IN SELECT DISTINCT f.schema_name,f.table_name FROM vocab_workbench.retirement_guard_fields f WHERE f.vocabulary_code=slug ORDER BY 1,2 LOOP
  IF row_security_active(format('%I.%I',t.schema_name,t.table_name)::regclass) THEN RAISE EXCEPTION 'Row security prevents a complete record audit'; END IF;
  EXECUTE format('LOCK TABLE %I.%I IN SHARE MODE',t.schema_name,t.table_name);
 END LOOP;
 FOR t IN SELECT DISTINCT f.schema_name,f.table_name FROM vocab_workbench.retirement_guard_fields f WHERE f.vocabulary_code=slug ORDER BY 1,2 LOOP
  SELECT string_agg(format('(%L,%s)',f.column_name,
   CASE WHEN f.encoding='scalar' THEN format('lower(btrim(r.%I::text))=ANY($1)',f.column_name)
   ELSE format('vocab_workbench.retirement_tokens(to_jsonb(r.%I),%L,$2) && $1',f.column_name,f.encoding) END),',' ORDER BY f.column_name)
   INTO expression FROM vocab_workbench.retirement_guard_fields f WHERE f.vocabulary_code=slug AND f.schema_name=t.schema_name AND f.table_name=t.table_name;
  id_expression:='NULL::text';
  IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=format('%I.%I',t.schema_name,t.table_name)::regclass AND attname='id' AND attnum>0 AND NOT attisdropped) THEN id_expression:='r.id::text'; END IF;
  EXECUTE format('SELECT %s AS row_id,cell.column_name FROM %I.%I r CROSS JOIN LATERAL (VALUES %s) cell(column_name,matches) WHERE cell.matches LIMIT 1',id_expression,t.schema_name,t.table_name,expression)
   INTO hit USING terms,known_values;
  IF hit.column_name IS NOT NULL THEN
   RETURN format('This term is used in %I.%I, field %I%s. Retire it instead of deleting it.',t.schema_name,t.table_name,hit.column_name,CASE WHEN hit.row_id IS NULL THEN '' ELSE format(', record ID %s',hit.row_id) END);
  END IF;
 END LOOP;
 EXECUTE format('SELECT to_jsonb(t) FROM %s t WHERE %I::text=$1%s',source_name,src.source_key,
  CASE WHEN src.reference_list THEN ' AND vocabulary_code=$2' ELSE '' END) INTO original USING cid,slug;
 IF original IS NULL THEN RAISE EXCEPTION 'The source row no longer exists'; END IF;
 FOR fk IN SELECT n.nspname AS schema,rel.relname AS name,c.conrelid,
  string_agg(format('%I::text=($1->>%L)',a.attname,b.attname),' AND ' ORDER BY x.ord) AS predicate
  FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid JOIN pg_namespace n ON n.oid=rel.relnamespace
  CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY x(local_key,source_key,ord)
  JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=x.local_key
  JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=x.source_key
  WHERE c.contype='f' AND c.confrelid=source_name::regclass GROUP BY c.oid,n.nspname,rel.relname,c.conrelid
 LOOP
  IF slug='cultural-periods' AND fk.schema='public' AND fk.name='labels_curated_cultural_periods' THEN CONTINUE; END IF;
  IF row_security_active(fk.conrelid) THEN RAISE EXCEPTION 'Row security prevents a complete reference audit'; END IF;
  EXECUTE format('LOCK TABLE %I.%I IN SHARE MODE',fk.schema,fk.name);
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %s)',fk.schema,fk.name,fk.predicate) INTO found USING original;
  IF found THEN RETURN format('This term has references in %I.%I. Retire it instead.',fk.schema,fk.name); END IF;
 END LOOP;
 RETURN NULL;
END $audit$;
REVOKE ALL ON FUNCTION vocab_workbench.managed_term_usage(text,text,text[]) FROM PUBLIC;
INSERT INTO vocab_workbench.editor_migrations(version) VALUES('011_targeted_term_usage') ON CONFLICT DO NOTHING;
COMMIT;
