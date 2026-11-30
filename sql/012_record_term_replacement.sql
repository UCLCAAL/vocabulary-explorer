-- Apply after 011 as the same database owner. Installs tools only; updates no records.
BEGIN;
SET LOCAL lock_timeout='15s';
DO $check$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM vocab_workbench.editor_migrations WHERE version='011_targeted_term_usage') THEN RAISE EXCEPTION 'Apply migration 011 first'; END IF;
END $check$;
CREATE TABLE IF NOT EXISTS vocab_workbench.term_replacement_operations(
 operation_id bigserial PRIMARY KEY,vocabulary_code text NOT NULL,source_concept_id text NOT NULL,replacement_concept_id text NOT NULL,
 schemas text[] NOT NULL,changed_by_user_id text,changed_by_username text NOT NULL,changed_at timestamptz NOT NULL DEFAULT now(),record_count integer NOT NULL);
CREATE TABLE IF NOT EXISTS vocab_workbench.term_replacement_records(
 operation_id bigint NOT NULL REFERENCES vocab_workbench.term_replacement_operations(operation_id),schema_name text NOT NULL,table_name text NOT NULL,
 record_id text NOT NULL,caal_id text,before_values jsonb NOT NULL,after_values jsonb NOT NULL,PRIMARY KEY(operation_id,schema_name,table_name,record_id));

-- Preserve unmatched values. Normalize only the serialization of changed lists;
-- all original bytes remain in the operation audit. Numbered scalar slots stay put.
CREATE OR REPLACE FUNCTION vocab_workbench.replace_selection_value(value jsonb,encoding text,old_keys text[],new_keys text[],canonical text,known_keys text[])
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $transform$
DECLARE raw text; format_name text; parts jsonb; part jsonb; result jsonb:='[]'; separator text;
 target_present boolean:=false; inserted boolean:=false; token text;
BEGIN
 IF value IS NULL OR value='null'::jsonb THEN RETURN value; END IF;
 IF NOT vocab_workbench.retirement_tokens(value,encoding,known_keys)&&old_keys THEN RETURN value; END IF;
 IF jsonb_typeof(value)='array' THEN parts:=value;format_name:='array';
 ELSE
  raw:=value#>>'{}';
  IF encoding='scalar' OR lower(btrim(raw))=ANY(known_keys) THEN RETURN to_jsonb(canonical); END IF;
  IF left(btrim(raw),1)='[' THEN
   BEGIN parts:=raw::jsonb;IF jsonb_typeof(parts)='array' THEN format_name:='json';ELSE parts:=NULL;END IF;
   EXCEPTION WHEN invalid_text_representation THEN parts:=NULL;END;
  END IF;
  IF parts IS NULL AND left(btrim(raw),1)='{' AND right(btrim(raw),1)='}' THEN
   BEGIN parts:=to_jsonb(raw::text[]);format_name:='pg';EXCEPTION WHEN invalid_text_representation THEN parts:=NULL;END;
  END IF;
  IF parts IS NULL THEN
   IF strpos(raw,'"')>0 OR strpos(raw,'{')>0 OR strpos(raw,'}')>0 THEN RAISE EXCEPTION 'Ambiguous quoted legacy list; review this field manually'; END IF;
   separator:=substring(raw FROM CASE WHEN encoding='vernacular' THEN '[,;/\n\r]+' ELSE '[,;\n\r]+' END);
   IF separator IS NULL THEN separator:=',';END IF;
   IF canonical ~ (CASE WHEN encoding='vernacular' THEN '[,;/\n\r]' ELSE '[,;\n\r]' END) THEN RAISE EXCEPTION 'Replacement contains a legacy list separator; review this field manually';END IF;
   SELECT jsonb_agg(t) INTO parts FROM regexp_split_to_table(raw,CASE WHEN encoding='vernacular' THEN '[,;/\n\r]+' ELSE '[,;\n\r]+' END) elements(t);
   format_name:='delimited';
  END IF;
 END IF;
 FOR part IN SELECT * FROM jsonb_array_elements(parts) LOOP
  IF jsonb_typeof(part) NOT IN ('string','number','null') THEN RAISE EXCEPTION 'Non-scalar list item requires manual review';END IF;
  IF lower(btrim(part#>>'{}'))=ANY(new_keys) THEN target_present:=true;END IF;
 END LOOP;
 FOR part IN SELECT * FROM jsonb_array_elements(parts) LOOP
  token:=part#>>'{}';
  IF lower(btrim(token))=ANY(old_keys) THEN
   IF NOT target_present AND NOT inserted THEN result:=result||jsonb_build_array(canonical);inserted:=true;END IF;
  ELSE result:=result||jsonb_build_array(part);END IF;
 END LOOP;
 IF format_name='array' THEN RETURN result;END IF;
 IF format_name='json' THEN RETURN to_jsonb(result::text);END IF;
 IF format_name='pg' THEN SELECT array_agg(t)::text INTO raw FROM jsonb_array_elements_text(result) elements(t);RETURN to_jsonb(COALESCE(raw,'{}'));END IF;
 SELECT string_agg(t,separator) INTO raw FROM jsonb_array_elements_text(result) elements(t);
 RETURN to_jsonb(COALESCE(raw,''));
END $transform$;
REVOKE ALL ON FUNCTION vocab_workbench.replace_selection_value(jsonb,text,text[],text[],text,text[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION vocab_workbench.preview_term_replacement(slug text,cid text,replacement text,selected_schemas text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,vocab_workbench,pg_temp AS $preview$
DECLARE source_term record; target_term record; old_keys text[]; new_keys text[]; known_keys text[]; t record; field_item record; r record;
 predicate text; projection text; caal_expr text; next_value jsonb; proposed jsonb; changes jsonb; block_reason text;
 entries jsonb:='[]'; blocked integer:=0; total integer:=0; plan jsonb;
BEGIN
 SELECT * INTO source_term FROM vocab_workbench.managed_terms WHERE vocabulary_code=slug AND concept_id=cid AND lifecycle_status IN ('active','retired');
 IF NOT FOUND THEN RAISE EXCEPTION 'Choose an existing active or retired source term';END IF;
 SELECT * INTO target_term FROM vocab_workbench.managed_terms WHERE vocabulary_code=slug AND concept_id=replacement AND lifecycle_status='active';
 IF NOT FOUND OR replacement=cid THEN RAISE EXCEPTION 'Choose a different active replacement';END IF;
 IF COALESCE(cardinality(selected_schemas),0)=0 OR array_position(selected_schemas,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Choose at least one workspace';END IF;
 IF EXISTS(SELECT 1 FROM unnest(selected_schemas) s WHERE NOT EXISTS(SELECT 1 FROM vocab_workbench.retirement_guard_fields f WHERE f.vocabulary_code=slug AND f.schema_name=s)) THEN RAISE EXCEPTION 'A selected workspace has no mapped fields for this vocabulary';END IF;
 -- Use the same coverage protections as migration 011 before trusting the bindings.
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  JOIN vocab_workbench.retirement_field_rules rule ON rule.table_name=c.relname AND rule.vocabulary_code=slug AND rule.column_key=regexp_replace(regexp_replace(lower(a.attname),'[^a-z0-9]','','g'),'[0-9]+$','')
  LEFT JOIN vocab_workbench.retirement_guard_fields f ON f.schema_name=n.nspname AND f.table_name=c.relname AND f.column_name=a.attname AND f.vocabulary_code=slug
  WHERE n.nspname=ANY(selected_schemas) AND c.relkind IN ('r','p') AND NOT c.relispartition AND f.column_name IS NULL) THEN RAISE EXCEPTION 'Workspace mappings are stale; rerun migration 010';END IF;
 SELECT array_agg(key_value) INTO old_keys FROM vocab_workbench.retirement_value_keys WHERE vocabulary_code=slug AND concept_id=cid;
 SELECT array_agg(key_value) INTO new_keys FROM vocab_workbench.retirement_value_keys WHERE vocabulary_code=slug AND concept_id=replacement;
 SELECT array_agg(DISTINCT key_value) INTO known_keys FROM vocab_workbench.retirement_value_keys WHERE vocabulary_code=slug;
 IF COALESCE(cardinality(old_keys),0)=0 OR COALESCE(cardinality(new_keys),0)=0 THEN RAISE EXCEPTION 'Term keys are missing';END IF;
 FOR t IN SELECT DISTINCT schema_name,table_name FROM vocab_workbench.retirement_guard_fields WHERE vocabulary_code=slug AND schema_name=ANY(selected_schemas) ORDER BY 1,2 LOOP
  IF row_security_active(format('%I.%I',t.schema_name,t.table_name)::regclass) THEN RAISE EXCEPTION 'Row security prevents a complete replacement preview';END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
   WHERE c.conrelid=format('%I.%I',t.schema_name,t.table_name)::regclass AND c.contype='p' AND cardinality(c.conkey)=1 AND a.attname='id') THEN RAISE EXCEPTION 'Table %.% requires a reviewed primary-key mapping',t.schema_name,t.table_name;END IF;
  SELECT string_agg(format('(%L,to_jsonb(r.%I))',column_name,column_name),',' ORDER BY column_name),
   string_agg(CASE WHEN encoding='scalar' THEN format('lower(btrim(r.%I::text))=ANY($1)',column_name)
    ELSE format('vocab_workbench.retirement_tokens(to_jsonb(r.%I),%L,$2)&&$1',column_name,encoding) END,' OR ' ORDER BY column_name)
   INTO projection,predicate FROM vocab_workbench.retirement_guard_fields WHERE vocabulary_code=slug AND schema_name=t.schema_name AND table_name=t.table_name;
  caal_expr:='NULL::text';IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=format('%I.%I',t.schema_name,t.table_name)::regclass AND attname='CAAL_ID' AND NOT attisdropped) THEN caal_expr:='NULLIF(btrim(r."CAAL_ID"::text),'''')';END IF;
  FOR r IN EXECUTE format('SELECT r.id::text AS id,to_jsonb(r.id) AS key,%s AS caal_id,(SELECT jsonb_object_agg(k,v) FROM (VALUES %s) fields(k,v)) AS old_values FROM %I.%I r WHERE %s ORDER BY r.id',caal_expr,projection,t.schema_name,t.table_name,predicate) USING old_keys,known_keys LOOP
   proposed:=r.old_values;changes:='{}';block_reason:=NULL;
   FOR field_item IN SELECT column_name,encoding FROM vocab_workbench.retirement_guard_fields WHERE vocabulary_code=slug AND schema_name=t.schema_name AND table_name=t.table_name ORDER BY column_name LOOP
    BEGIN
     next_value:=vocab_workbench.replace_selection_value(r.old_values->field_item.column_name,field_item.encoding,old_keys,new_keys,target_term.canonical_value,known_keys);
     IF next_value IS DISTINCT FROM r.old_values->field_item.column_name THEN proposed:=jsonb_set(proposed,ARRAY[field_item.column_name],COALESCE(next_value,'null'));changes:=changes||jsonb_build_object(field_item.column_name,jsonb_build_object('before',r.old_values->field_item.column_name,'after',next_value));END IF;
    EXCEPTION WHEN raise_exception THEN block_reason:=format('%s: %s',field_item.column_name,SQLERRM);EXIT;
    END;
   END LOOP;
   IF block_reason IS NULL THEN
    BEGIN
     -- Validate conversion to the existing column types during preview.
     EXECUTE format('SELECT to_jsonb(jsonb_populate_record(NULL::%I.%I,$1)) IS NOT NULL',t.schema_name,t.table_name) USING proposed;
    EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN block_reason:='Proposed values do not fit the source column types: '||SQLERRM;
    END;
   END IF;
   total:=total+1;IF total>5000 THEN RAISE EXCEPTION 'More than 5000 records are affected. Use smaller workspace selections or a separately reviewed migration';END IF;
   IF block_reason IS NOT NULL THEN blocked:=blocked+1;END IF;
   entries:=entries||jsonb_build_array(jsonb_build_object('schema',t.schema_name,'table',t.table_name,'record_id',r.id,'record_key',r.key,'caal_id',r.caal_id,'before_values',r.old_values,'after_values',proposed,'changes',changes,'blocked_reason',block_reason));
  END LOOP;
 END LOOP;
 plan:=jsonb_build_object('vocabulary',slug,'source',cid,'replacement',replacement,'schemas',(SELECT jsonb_agg(DISTINCT s ORDER BY s) FROM unnest(selected_schemas) s),'replacement_value',target_term.canonical_value,'count',total,'blocked_count',blocked,'records',entries);
 RETURN plan||jsonb_build_object('preview_token',md5(plan::text));
END $preview$;
REVOKE ALL ON FUNCTION vocab_workbench.preview_term_replacement(text,text,text,text[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION vocab_workbench.apply_term_replacement(slug text,cid text,replacement text,selected_schemas text[],expected_token text,actor_id text,actor_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,vocab_workbench,pg_temp AS $apply$
DECLARE t record; item jsonb; plan jsonb; sets text; projection text; operation bigint; changed integer; actual jsonb;
BEGIN
 IF NULLIF(btrim(actor_name),'') IS NULL OR NULLIF(expected_token,'') IS NULL THEN RAISE EXCEPTION 'Operator and reviewed preview are required';END IF;
 -- Same lock as Workbench term edits. The caller's retirement and this operation
 -- must share one transaction so neither can commit alone.
 PERFORM pg_advisory_xact_lock(hashtext('caal-generic-vocabulary-edit'));
 FOR t IN SELECT DISTINCT schema_name,table_name FROM vocab_workbench.retirement_guard_fields WHERE vocabulary_code=slug AND schema_name=ANY(selected_schemas) ORDER BY 1,2 LOOP
  EXECUTE format('LOCK TABLE %I.%I IN SHARE ROW EXCLUSIVE MODE',t.schema_name,t.table_name);
 END LOOP;
 plan:=vocab_workbench.preview_term_replacement(slug,cid,replacement,selected_schemas);
 IF (plan->>'preview_token') IS DISTINCT FROM expected_token THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Affected records changed. Generate and review a fresh preview before applying.';END IF;
 IF (plan->>'blocked_count')::integer>0 THEN RAISE EXCEPTION 'Some fields need manual review. No records were updated';END IF;
 INSERT INTO vocab_workbench.term_replacement_operations(vocabulary_code,source_concept_id,replacement_concept_id,schemas,changed_by_user_id,changed_by_username,record_count)
 VALUES(slug,cid,replacement,selected_schemas,actor_id,actor_name,(plan->>'count')::integer) RETURNING operation_id INTO operation;
 FOR item IN SELECT * FROM jsonb_array_elements(plan->'records') LOOP
  SELECT string_agg(format('%I=(jsonb_populate_record(NULL::%I.%I,$1)).%I',k,item->>'schema',item->>'table',k),',' ORDER BY k)
   INTO sets FROM jsonb_object_keys(item->'changes') keys(k);
  IF sets IS NULL THEN RAISE EXCEPTION 'Preview contains an affected row without a proposed change';END IF;
  SELECT string_agg(format('(%L,to_jsonb(r.%I))',k,k),',' ORDER BY k) INTO projection FROM jsonb_object_keys(item->'after_values') keys(k);
  EXECUTE format('UPDATE %I.%I r SET %s WHERE r.id=(jsonb_populate_record(NULL::%I.%I,jsonb_build_object(''id'',$2))).id RETURNING (SELECT jsonb_object_agg(k,v) FROM (VALUES %s) fields(k,v))',item->>'schema',item->>'table',sets,item->>'schema',item->>'table',projection) INTO actual USING item->'after_values',item->'record_key';
  GET DIAGNOSTICS changed=ROW_COUNT;IF changed<>1 THEN RAISE EXCEPTION 'A reviewed record could not be updated';END IF;
  IF actual IS DISTINCT FROM item->'after_values' THEN RAISE EXCEPTION 'A record trigger changed the proposed vocabulary values. Nothing was applied';END IF;
  INSERT INTO vocab_workbench.term_replacement_records VALUES(operation,item->>'schema',item->>'table',item->>'record_id',item->>'caal_id',item->'before_values',item->'after_values');
 END LOOP;
 RETURN jsonb_build_object('operation_id',operation,'record_count',(plan->>'count')::integer,'schemas',plan->'schemas');
END $apply$;
REVOKE ALL ON FUNCTION vocab_workbench.apply_term_replacement(text,text,text,text[],text,text,text) FROM PUBLIC;
DO $roles$ DECLARE r text;BEGIN
 FOR r IN SELECT DISTINCT grantee FROM information_schema.table_privileges WHERE table_schema='vocab_workbench' AND table_name='editor_texts' AND privilege_type='INSERT' AND grantee<>'PUBLIC' LOOP
  EXECUTE format('GRANT SELECT (schema_name,vocabulary_code) ON vocab_workbench.retirement_guard_fields TO %I',r);
  EXECUTE format('GRANT EXECUTE ON FUNCTION vocab_workbench.preview_term_replacement(text,text,text,text[]),vocab_workbench.apply_term_replacement(text,text,text,text[],text,text,text) TO %I',r);
 END LOOP;
END $roles$;
INSERT INTO vocab_workbench.editor_migrations(version) VALUES('012_record_term_replacement') ON CONFLICT DO NOTHING;
COMMIT;
