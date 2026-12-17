'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('./db');
const { parseProperties, hash, replaceValue, validateFormatting } = require('./properties');
const app = express();
const PORT = Number(process.env.PORT || 3000);
const root = path.join(__dirname, '..');
const upload = multer({ dest: path.join(root, 'imports'), limits: { fileSize: 100 * 1024 * 1024 } });
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(root, 'public')));
const q = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
function activeProject() {
  let p = q('SELECT * FROM projects ORDER BY id LIMIT 1');
  if (!p) { const r = run('INSERT INTO projects(name) VALUES (?)', 'WAKFU'); p = q('SELECT * FROM projects WHERE id=?', r.lastInsertRowid); }
  return p;
}
function readText(file) { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function normalizeForMatch(value) { return String(value || '').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim(); }
function bigrams(value) {
  const s = ` ${normalizeForMatch(value)} `;
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) out.set(s.slice(i, i + 2), (out.get(s.slice(i, i + 2)) || 0) + 1);
  return out;
}
function similarity(a, b) {
  const x = bigrams(a), y = bigrams(b);
  let overlap = 0, nx = 0, ny = 0;
  for (const n of x.values()) nx += n;
  for (const n of y.values()) ny += n;
  for (const [gram, count] of x) overlap += Math.min(count, y.get(gram) || 0);
  return nx + ny ? (2 * overlap) / (nx + ny) : 0;
}
app.get('/api/settings', (req,res) => {
  const row=q("SELECT value FROM app_settings WHERE key='page_size'");
  res.json({pageSize:Math.min(1000,Math.max(1,Number(row?.value)||50))});
});
app.put('/api/settings', (req,res) => {
  const raw=Number(req.body.pageSize);
  if(!Number.isInteger(raw)||raw<1||raw>1000) return res.status(400).json({error:'Количество строк должно быть целым числом от 1 до 1000'});
  run("INSERT INTO app_settings(key,value) VALUES('page_size',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(raw));
  res.json({ok:true,pageSize:raw});
});
app.get('/api/state', (req, res) => {
  const p = activeProject();
  const versions = all('SELECT id,filename,sha256,imported_at,entry_count,parent_version_id,notes,game_version FROM source_versions WHERE project_id=? ORDER BY id DESC', p.id);
  const latest = versions[0];
  const translated = q("SELECT COUNT(*) AS n FROM translations WHERE project_id=? AND locale=? AND status='translated'", p.id, p.target_locale).n;
  const total = latest?.entry_count || 0;
  res.json({ project: p, versions, latest, stats: { total, translated, remaining: Math.max(0,total-translated) } });
});
app.post('/api/project', (req,res) => {
  const name = String(req.body.name || 'WAKFU').trim().slice(0,100);
  const source = String(req.body.sourceLocale || 'en').slice(0,12);
  const target = String(req.body.targetLocale || 'ru').slice(0,12);
  const r = run('INSERT INTO projects(name,source_locale,target_locale) VALUES(?,?,?)',name,source,target);
  res.json(q('SELECT * FROM projects WHERE id=?',r.lastInsertRowid));
});
app.post('/api/import', upload.single('file'), (req,res) => {
  if (!req.file) return res.status(400).json({error:'Файл не получен'});
  try {
    const p = activeProject(); const text = readText(req.file.path); const parsed = parseProperties(text);
    const digest = sha(req.file.path);
    const previous = q('SELECT * FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id);
    if (previous?.sha256 === digest) return res.json({ unchanged:true, version:previous, message:'Этот файл уже импортирован.' });
    const tx = db.transaction(() => {
      const gameVersion=String(req.body.gameVersion||'').trim().slice(0,40);
      const v = run('INSERT INTO source_versions(project_id,filename,sha256,entry_count,parent_version_id,notes,game_version) VALUES(?,?,?,?,?,?,?)',p.id,req.file.originalname,digest,new Set(parsed.entries.map(e=>e.key)).size,previous?.id || null,req.body.notes || null,gameVersion || null);
      const insert = db.prepare('INSERT OR REPLACE INTO source_entries(version_id,key,source_value,raw_line,line_number,value_hash) VALUES(?,?,?,?,?,?)');
      for (const e of parsed.entries) insert.run(v.lastInsertRowid,e.key,e.value,e.raw,e.line,e.hash);
      const lineInsert = db.prepare('INSERT INTO source_lines(version_id,line_number,raw_line,entry_key) VALUES(?,?,?,?)');
      const keyByLine = new Map(parsed.entries.map(e => [e.line,e.key]));
      for (const line of parsed.lines) lineInsert.run(v.lastInsertRowid,line.line,line.raw,keyByLine.get(line.line) || null);
      run('INSERT INTO activity(project_id,action,details) VALUES(?,?,?)',p.id,'import',`Импорт ${req.file.originalname}: ${parsed.entries.length} ключей`);
      return v.lastInsertRowid;
    });
    const id = tx();
    res.json({version:q('SELECT * FROM source_versions WHERE id=?',id), duplicateKeys:parsed.duplicateKeys, message:'Версия успешно импортирована.'});
  } catch(e) { res.status(400).json({error:e.message}); }
  finally { fs.rmSync(req.file.path,{force:true}); }
});
app.put('/api/game-version', (req,res) => {
  const p=activeProject(); const version=q('SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id);
  if(!version) return res.status(400).json({error:'Сначала импортируйте оригинал'});
  const gameVersion=String(req.body.gameVersion||'').trim().slice(0,40);
  run('UPDATE source_versions SET game_version=? WHERE id=?',gameVersion||null,version.id);
  res.json({ok:true,gameVersion});
});
app.post('/api/import-translation', upload.single('file'), (req,res) => {
  if (!req.file) return res.status(400).json({error:'Файл перевода не получен'});
  try {
    const p=activeProject(); const parsed=parseProperties(readText(req.file.path));
    const latest=q('SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id);
    if(!latest) return res.status(400).json({error:'Сначала импортируйте оригинал'});
    const known=new Set(all('SELECT key FROM source_entries WHERE version_id=?',latest.id).map(x=>x.key));
    const locale=String(req.body.locale||p.target_locale).slice(0,12); let matched=0; const unknown=[];
    const tx=db.transaction(()=>{const up=db.prepare(`INSERT INTO translations(project_id,locale,key,value,status) VALUES(?,?,?,?,?) ON CONFLICT(project_id,locale,key) DO UPDATE SET value=excluded.value,status=excluded.status,updated_at=CURRENT_TIMESTAMP`);
      for(const e of parsed.entries){if(known.has(e.key)){const previous=q('SELECT value FROM translations WHERE project_id=? AND locale=? AND key=?',p.id,locale,e.key);if(previous && previous.value!==e.value){run('INSERT INTO translation_history(project_id,locale,key,value) VALUES(?,?,?,?)',p.id,locale,e.key,previous.value);run('DELETE FROM translation_history WHERE project_id=? AND locale=? AND key=? AND id NOT IN (SELECT id FROM translation_history WHERE project_id=? AND locale=? AND key=? ORDER BY id DESC LIMIT 30)',p.id,locale,e.key,p.id,locale,e.key);}up.run(p.id,locale,e.key,e.value,e.value.trim()?'translated':'untranslated');matched++;}else unknown.push(e.key);}
      run('INSERT INTO activity(project_id,action,details) VALUES(?,?,?)',p.id,'translation-import',`Импорт перевода ${req.file.originalname}: ${matched} совпадений, ${unknown.length} неизвестных ключей`);
    });tx();res.json({matched,unknownCount:unknown.length,unknown:unknown.slice(0,100),locale,message:`Импортировано переводов: ${matched}. Неизвестных ключей: ${unknown.length}.`});
  }catch(e){res.status(400).json({error:e.message});}finally{fs.rmSync(req.file.path,{force:true});}
});
app.get('/api/entries', (req,res) => {
  const p=activeProject(); const versionId=Number(req.query.versionId)||q('SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id)?.id;
  if(!versionId) return res.json({items:[],total:0});
  const search=String(req.query.search||'').slice(0,200); const status=String(req.query.status||'all');
  const page=Math.max(1,Number(req.query.page)||1), limit=Math.min(1000,Math.max(1,Number(req.query.limit)||50));
  let where='s.version_id=?'; const args=[versionId];
  if(search){where+=' AND (s.key LIKE ? OR s.source_value LIKE ? OR t.value LIKE ?)'; const pat=`%${search}%`;args.push(pat,pat,pat);}
  if(status==='translated') where+=" AND t.status='translated'";
  if(status==='untranslated') where+=" AND (t.status IS NULL OR t.status!='translated')";
  if(status==='changed') where+=' AND EXISTS (SELECT 1 FROM source_versions pv JOIN source_entries old ON old.version_id=pv.id AND old.key=s.key WHERE pv.id=(SELECT parent_version_id FROM source_versions WHERE id=s.version_id) AND old.value_hash!=s.value_hash)';
  const total=q(`SELECT COUNT(*) n FROM source_entries s LEFT JOIN translations t ON t.project_id=? AND t.locale=? AND t.key=s.key WHERE ${where}`,p.id,p.target_locale,...args).n;
  const items=all(`SELECT s.key,s.source_value,s.line_number,s.value_hash,t.value AS translation,t.status,t.updated_at FROM source_entries s LEFT JOIN translations t ON t.project_id=? AND t.locale=? AND t.key=s.key WHERE ${where} ORDER BY s.line_number LIMIT ? OFFSET ?`,p.id,p.target_locale,...args,limit,(page-1)*limit);
  res.json({items,total,page,limit,versionId});
});
// Translation Memory: ищем ранее переведённые совпадения по всем версиям оригинала.
app.get('/api/suggestions', (req,res) => {
  const p = activeProject();
  const key = String(req.query.key || '').slice(0, 1000);
  const version = q('SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1', p.id);
  if (!version || !key) return res.json({ suggestions: [] });
  const current = q('SELECT source_value FROM source_entries WHERE version_id=? AND key=?', version.id, key);
  if (!current) return res.json({ suggestions: [] });
  const source = current.source_value;
  const normalized = normalizeForMatch(source);
  if (!normalized) return res.json({ suggestions: [] });
  const candidates = all(`SELECT MIN(se.key) AS key, se.source_value, t.value AS translation, MAX(t.updated_at) AS updated_at
    FROM source_entries se JOIN source_versions sv ON sv.id=se.version_id
    JOIN translations t ON t.project_id=sv.project_id AND t.locale=? AND t.key=se.key
    WHERE sv.project_id=? AND t.status='translated' AND TRIM(t.value)!=''
    GROUP BY se.source_value, t.value
    ORDER BY MAX(t.updated_at) DESC LIMIT 12000`, p.target_locale, p.id);
  const unique = new Map();
  for (const item of candidates) {
    if (item.key === key) continue;
    const candidateNorm = normalizeForMatch(item.source_value);
    if (!candidateNorm || candidateNorm.length < 3) continue;
    const id = candidateNorm + '\u0000' + item.translation.trim();
    const old = unique.get(id);
    if (!old || item.updated_at > old.updated_at) unique.set(id, item);
  }
  const results = [];
  for (const item of unique.values()) {
    const candidateNorm = normalizeForMatch(item.source_value);
    const exact = candidateNorm === normalized;
    const score = exact ? 1 : similarity(source, item.source_value);
    if (exact || score >= 0.62) results.push({ key:item.key, source:item.source_value, translation:item.translation, score, matchType:exact?'exact':'similar' });
  }
  results.sort((a,b) => b.score-a.score || a.translation.localeCompare(b.translation));
  const seen = new Set();
  const suggestions = results.filter(x => { const k=x.translation.trim(); if(seen.has(k)) return false; seen.add(k); return true; }).slice(0,5);
  res.json({ suggestions });
});
app.post('/api/validate', (req,res) => { const p=activeProject(); const key=String(req.body.key||''); const source=q('SELECT source_value FROM source_entries WHERE version_id=(SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1) AND key=?',p.id,key); if(!source)return res.status(404).json({error:'Ключ не найден'}); res.json(validateFormatting(source.source_value,String(req.body.value||''))); });
app.put('/api/translation/:key', (req,res) => {
  const p=activeProject(); const key=String(req.params.key); const value=String(req.body.value ?? '');
  const exists=q('SELECT key FROM source_entries WHERE version_id=(SELECT id FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1) AND key=?',p.id,key);
  if(!exists) return res.status(404).json({error:'Ключ отсутствует в текущей версии оригинала'});
  const status=value.trim()?'translated':'untranslated';
  const previous=q('SELECT value FROM translations WHERE project_id=? AND locale=? AND key=?',p.id,p.target_locale,key);
  if(previous && previous.value !== value) { run('INSERT INTO translation_history(project_id,locale,key,value) VALUES(?,?,?,?)',p.id,p.target_locale,key,previous.value); run('DELETE FROM translation_history WHERE project_id=? AND locale=? AND key=? AND id NOT IN (SELECT id FROM translation_history WHERE project_id=? AND locale=? AND key=? ORDER BY id DESC LIMIT 30)',p.id,p.target_locale,key,p.id,p.target_locale,key); }
  run(`INSERT INTO translations(project_id,locale,key,value,status) VALUES(?,?,?,?,?) ON CONFLICT(project_id,locale,key) DO UPDATE SET value=excluded.value,status=excluded.status,updated_at=CURRENT_TIMESTAMP`,p.id,p.target_locale,key,value,status);
  run('INSERT INTO activity(project_id,action,details) VALUES(?,?,?)',p.id,'translation',`Изменён перевод: ${key}`);
  res.json({ok:true,status});
});
app.get('/api/translation/:key/history', (req,res) => {
  const p=activeProject(), key=String(req.params.key);
  res.json(all('SELECT id,value,saved_at FROM translation_history WHERE project_id=? AND locale=? AND key=? ORDER BY id DESC LIMIT 30',p.id,p.target_locale,key));
});
app.get('/api/compare', (req,res) => {
  const p=activeProject(); const versions=all('SELECT * FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 2',p.id);
  if(versions.length<2) return res.json({available:false,items:[]});
  const [newV,oldV]=versions; const oldMap=new Map(all('SELECT key,source_value,value_hash FROM source_entries WHERE version_id=?',oldV.id).map(x=>[x.key,x]));
  const newRows=all('SELECT key,source_value,value_hash FROM source_entries WHERE version_id=?',newV.id); const result=[];
  for(const n of newRows){const o=oldMap.get(n.key);if(!o)result.push({...n,change:'added'});else if(o.value_hash!==n.value_hash)result.push({...n,old_value:o.source_value,change:'modified'});oldMap.delete(n.key);}
  for(const [key,o] of oldMap) result.push({key,source_value:o.source_value,change:'removed'});
  res.json({available:true,from:oldV,to:newV,summary:{added:result.filter(x=>x.change==='added').length,modified:result.filter(x=>x.change==='modified').length,removed:result.filter(x=>x.change==='removed').length},items:result});
});
app.get('/api/glossary',(req,res)=>{const p=activeProject();res.json(all('SELECT * FROM glossary WHERE project_id=? ORDER BY source_term',p.id));});
app.post('/api/glossary',(req,res)=>{const p=activeProject();const a=String(req.body.sourceTerm||'').trim();const b=String(req.body.targetTerm||'').trim();if(!a||!b)return res.status(400).json({error:'Заполните оба термина'});run('INSERT INTO glossary(project_id,source_term,target_term,note) VALUES(?,?,?,?) ON CONFLICT(project_id,source_term) DO UPDATE SET target_term=excluded.target_term,note=excluded.note',p.id,a,b,String(req.body.note||''));res.json({ok:true});});
app.get('/api/export-template', (req,res)=>{
  const p=activeProject();
  const version=q('SELECT * FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id);
  if(!version) return res.status(400).json({error:'Сначала импортируйте английский оригинал во вкладке «Настройки»'});
  const lines=all('SELECT line_number,raw_line,entry_key FROM source_lines WHERE version_id=? ORDER BY line_number',version.id);
  const output=[];
  for(const line of lines){
    if(line.entry_key) output.push(replaceValue(line.raw_line,''));
    else output.push(line.raw_line);
  }
  const file=path.join(root,'exports',`texts_${p.target_locale}_template.properties`);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,output.join('\n')+'\n','utf8');
  res.download(file);
});
app.get('/api/export', (req,res)=>{
  const p=activeProject(); const version=q('SELECT * FROM source_versions WHERE project_id=? ORDER BY id DESC LIMIT 1',p.id);if(!version)return res.status(400).json({error:'Сначала импортируйте оригинал'});
  const translations=new Map(all('SELECT key,value FROM translations WHERE project_id=? AND locale=?',p.id,p.target_locale).map(x=>[x.key,x.value]));
  const lines=all('SELECT line_number,raw_line,entry_key FROM source_lines WHERE version_id=? ORDER BY line_number',version.id);
  const output=[];
  for(const line of lines){
    if(line.entry_key && translations.has(line.entry_key)) output.push(replaceValue(line.raw_line, translations.get(line.entry_key)));
    else output.push(line.raw_line);
  }
  const file=path.join(root,'exports',`texts_${p.target_locale}.properties`);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,output.join('\n')+'\n','utf8');
  res.download(file);
});
app.listen(PORT,()=>console.log(`Wakfu Localization Studio: http://localhost:${PORT}`));
