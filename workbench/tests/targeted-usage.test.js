const {PGlite}=require('@electric-sql/pglite');
const fs=require('fs'),assert=require('assert/strict'),vm=require('vm');
const E=require('../services/vocabularyEditor'),M=require('../services/termManagement');
require('node:test')('targeted vocabulary usage audit',async()=>{
const db=new PGlite();await db.exec(fs.readFileSync(require('path').join(__dirname,'fixtures/term_management.sql'),'utf8'));
await db.exec(`INSERT INTO public."ThsReligion"(id,"Hierarchy 1") VALUES(19,'Possibillionism');
 ALTER TABLE public."CAAL_Monuments" ADD COLUMN "Religion2" text;
 INSERT INTO public."CAAL_Monuments"("Religion1",notes) VALUES(NULL,'Possibillionism is a test term');
 CREATE TABLE public."CAAL_Archive"(id integer PRIMARY KEY,"Related Religions" text,notes text);
 INSERT INTO public."CAAL_Archive" VALUES(1,'Existing religion','Possibillionism');
 ALTER TABLE kg."CAAL_Archive" ADD COLUMN "Related Religions" text[];
 CREATE TABLE public."CAAL_Unrelated"(id int,notes text);INSERT INTO public."CAAL_Unrelated" VALUES(1,'Possibillionism');
 CREATE TABLE public.test_religion_reference(id integer REFERENCES public."ThsReligion"(id) ON DELETE CASCADE);
 CREATE ROLE limited_editor;GRANT USAGE ON SCHEMA ui,vocab_workbench TO limited_editor;
 GRANT SELECT ON ALL TABLES IN SCHEMA ui TO limited_editor;
 GRANT SELECT,INSERT,UPDATE,DELETE ON vocab_workbench.editor_texts TO limited_editor;
 GRANT SELECT,INSERT ON vocab_workbench.editor_revisions TO limited_editor;
 GRANT USAGE,SELECT ON SEQUENCE vocab_workbench.editor_revisions_revision_id_seq TO limited_editor;
 GRANT SELECT ON vocab_workbench.canonical_keys,vocab_workbench.editor_alignments TO limited_editor;`);
for(const f of ['009_term_management.sql','010_retired_term_write_guard.sql','011_targeted_term_usage.sql','011_targeted_term_usage.sql'])await db.exec(fs.readFileSync(require('path').join(__dirname,'../../sql',f),'utf8'));
const audit=async(slug='religions',id='19',labels=['possibillionism'])=>{
 await db.exec('BEGIN');try{return (await db.query('SELECT vocab_workbench.managed_term_usage($1,$2,$3::text[]) reason',[slug,id,labels])).rows[0].reason;}finally{await db.exec('ROLLBACK');}
};
assert.equal(await audit(),null);console.log('Unused term: matching notes and unrelated tables do not count as selections');
await db.query(`UPDATE public."CAAL_Monuments" SET "Religion2"='Possibillionism' WHERE id=1`);
assert.match(await audit(),/CAAL_Monuments.*Religion2.*record ID 1/);
await db.query(`UPDATE public."CAAL_Monuments" SET "Religion2"=NULL WHERE id=1`);
for(const value of ['Existing religion, Possibillionism','["Possibillionism","Existing religion"]','{"Existing religion","Possibillionism"}']){
 await db.query(`UPDATE public."CAAL_Archive" SET "Related Religions"=$1 WHERE id=1`,[value]);assert.match(await audit(),/CAAL_Archive.*Related Religions.*record ID 1/);
}
await db.query(`UPDATE public."CAAL_Archive" SET "Related Religions"='Existing religion' WHERE id=1`);
await db.query(`INSERT INTO kg."CAAL_Archive"("Related Religions") VALUES(ARRAY['Possibillionism'])`);assert.match(await audit(),/kg.*CAAL_Archive/);
await db.query(`DELETE FROM kg."CAAL_Archive"`);console.log('Scalar/numbered, comma, JSON, PostgreSQL and native-array selections block deletion with record detail');
await db.query('INSERT INTO public.test_religion_reference VALUES(19)');assert.match(await audit(),/references.*test_religion_reference/);await db.query('DELETE FROM public.test_religion_reference');
assert.match(await audit('name-types','1',['initial name-types']),/No record usage mapping/);
await db.exec('CREATE SCHEMA kz;CREATE TABLE kz."CAAL_Monuments"(id int,"Religion1" text)');assert.match(await audit(),/mappings need refreshing/);
await db.exec(fs.readFileSync(require('path').join(__dirname,'../../sql/010_retired_term_write_guard.sql'),'utf8'));assert.equal(await audit(),null);
console.log('Foreign keys preserved; absent and stale mappings fail closed; rerun 010 refreshes new workspace bindings');
await db.exec('SET ROLE limited_editor');await assert.rejects(db.query('SELECT * FROM public."CAAL_Monuments"'),e=>e.code==='42501');
const v=E.vocabulary('religions');let d=await E.detail(db,v,'19');
await db.exec('BEGIN');await M.remove(db,v,'19',{expected:d.version,confirm_id:'19'},{username:'tester'});await db.exec('COMMIT');
assert.equal((await db.query('SELECT * FROM ui.v_lkp_religion WHERE id=19')).rows.length,0);
assert.equal((await db.query("SELECT lifecycle_status FROM vocab_workbench.managed_terms WHERE vocabulary_code='religions' AND concept_id='19'")).rows[0].lifecycle_status,'deleted');
console.log('Full Workbench delete succeeds under limited editor role; ID stays reserved');
// Check actual lock footprint while an audit transaction is open.
await db.exec('RESET ROLE;BEGIN');await db.query("SELECT vocab_workbench.managed_term_usage('religions','1',ARRAY['existing religion'])");
const locks=await db.query(`SELECT c.relname FROM pg_locks l JOIN pg_class c ON c.oid=l.relation WHERE l.mode='ShareLock' AND c.relname='CAAL_Unrelated'`);assert.equal(locks.rows.length,0);await db.exec('ROLLBACK');
const source=fs.readFileSync(require('path').join(__dirname,'../routes/allVocabularies.js'),'utf8');const handler=source.slice(source.indexOf('function error('),source.indexOf('\nconst get='));const ctx={console:{error(){}}};vm.createContext(ctx);vm.runInContext(handler,ctx);
let status,body;const res={status(n){status=n;return this;},json(x){body=x;return this;}};
ctx.error(res,{code:'57014'});assert.equal(status,503);assert.match(body.error,/cancelled/);assert.match(body.error,/not saved/);
ctx.error(res,{code:'55P03'});assert.match(body.error,/lock/);
console.log('Unrelated table is not locked; timeout and lock failures have actionable error messages');
await db.close();
});
