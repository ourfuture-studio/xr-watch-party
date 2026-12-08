import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export function localDb(path=':memory:'){
 const sql=new DatabaseSync(path);sql.exec('PRAGMA foreign_keys=ON');
 const journal=JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json',import.meta.url),'utf8'));
 for(const entry of journal.entries)sql.exec(readFileSync(new URL('../drizzle/'+entry.tag+'.sql',import.meta.url),'utf8'));
 const statement=(query,args=[])=>({bind(...values){return statement(query,values);},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){return {meta:{changes:sql.prepare(query).run(...args).changes}};},_run(){const prepared=sql.prepare(query);return /^\s*SELECT\b/i.test(query)?{results:prepared.all(...args)}:{meta:{changes:prepared.run(...args).changes}};}});
 return {prepare:query=>statement(query),async batch(statements){sql.exec('BEGIN IMMEDIATE');try{const values=statements.map(s=>s._run());sql.exec('COMMIT');return values;}catch(error){sql.exec('ROLLBACK');throw error;}},close(){sql.close();},sql};
}
