import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';

export const sha = (v) => createHash('sha256').update(v).digest('hex');
export const now = () => Date.now();
export const uid = (p) => `${p}_${randomUUID().replaceAll('-', '')}`;
export const compact = (s) => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
export const fail = (status, message) => { throw new Error(status + ': ' + message); };
export const limit = (n, lo, hi) => { const v = Number(n); if (!Number.isInteger(v) || v < lo || v > hi) fail(422, `需要 ${lo}–${hi} 的整数`); return v; };
export const dateAt = (day, time = '12:00', zone = 'Asia/Shanghai') => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) fail(422, '日期或时间格式无效');
  const d = new Date(day + 'T' + (time.length === 5 ? time + ':00' : time) + '+08:00');
  if (Number.isNaN(d.getTime()) || new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10) !== day) fail(422, '日期不存在');
  return d.getTime();
};
export function sqlite(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  db.exec(`
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,role TEXT NOT NULL,pw TEXT NOT NULL,salt TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,uid TEXT NOT NULL,csrf TEXT NOT NULL,expires INTEGER NOT NULL, FOREIGN KEY(uid) REFERENCES users(id));
  CREATE TABLE IF NOT EXISTS visits(uid TEXT PRIMARY KEY,seen INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS problems(id TEXT PRIMARY KEY,pid TEXT UNIQUE NOT NULL,title TEXT NOT NULL,statement TEXT NOT NULL,spec TEXT NOT NULL,package_path TEXT,source TEXT,license TEXT,status TEXT NOT NULL,created INTEGER NOT NULL,hfm TEXT,owner TEXT);
  CREATE TABLE IF NOT EXISTS problem_attachments(id TEXT PRIMARY KEY,problem TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,mime TEXT NOT NULL,path TEXT NOT NULL,uploader TEXT,created INTEGER NOT NULL,UNIQUE(problem,name),FOREIGN KEY(problem) REFERENCES problems(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS concepts(id TEXT PRIMARY KEY,name TEXT NOT NULL,branch TEXT NOT NULL,level INTEGER NOT NULL,summary TEXT NOT NULL,checker TEXT NOT NULL DEFAULT 'product');
  CREATE TABLE IF NOT EXISTS edges(src TEXT NOT NULL,dst TEXT NOT NULL,PRIMARY KEY(src,dst));
  CREATE TABLE IF NOT EXISTS links(problem TEXT NOT NULL,concept TEXT NOT NULL,PRIMARY KEY(problem,concept));
  CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,session TEXT,problem TEXT,concept TEXT,uid TEXT NOT NULL,kind TEXT NOT NULL,ok INTEGER,score REAL,detail TEXT,seconds REAL,created INTEGER NOT NULL,withheld INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS attempts_idx ON attempts(uid,created);
  CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,uid TEXT NOT NULL,exam TEXT NOT NULL,level TEXT,date TEXT NOT NULL,exam_at INTEGER NOT NULL,active INTEGER NOT NULL DEFAULT 1,sim_at INTEGER);
  CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,uid TEXT NOT NULL,date TEXT NOT NULL,title TEXT NOT NULL,items TEXT NOT NULL,origin TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft',created INTEGER NOT NULL,UNIQUE(uid,date));
  CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL,title TEXT NOT NULL,payload TEXT,error TEXT,result TEXT,created INTEGER NOT NULL,decided_by TEXT,decided INTEGER);
  CREATE TABLE IF NOT EXISTS contests(id TEXT PRIMARY KEY,title TEXT NOT NULL,format TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,freeze INTEGER,published INTEGER NOT NULL DEFAULT 0,config TEXT NOT NULL,meta TEXT NOT NULL DEFAULT '{}',created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS problemsets(contest TEXT NOT NULL,problem TEXT NOT NULL,ord INTEGER NOT NULL,points REAL NOT NULL DEFAULT 100,PRIMARY KEY(contest,problem));
  CREATE TABLE IF NOT EXISTS entries(contest TEXT NOT NULL,uid TEXT NOT NULL,exam_no TEXT,PRIMARY KEY(contest,uid));
  CREATE TABLE IF NOT EXISTS submissions(id TEXT PRIMARY KEY,contest TEXT NOT NULL,problem TEXT NOT NULL,uid TEXT NOT NULL,code TEXT NOT NULL,language TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',score REAL,verdict TEXT,detailed TEXT,hydro_url TEXT,hydro_id TEXT,created INTEGER NOT NULL,submitted_at INTEGER NOT NULL,source TEXT NOT NULL DEFAULT 'web',mode TEXT NOT NULL DEFAULT 'points');
  CREATE INDEX IF NOT EXISTS submissions_rank ON submissions(contest,uid,problem,submitted_at);
  CREATE TABLE IF NOT EXISTS appeals(id TEXT PRIMARY KEY,contest TEXT NOT NULL,submission TEXT NOT NULL,uid TEXT NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',created INTEGER NOT NULL,resolved_by TEXT,resolved INTEGER,response TEXT);
  CREATE INDEX IF NOT EXISTS appeals_contest ON appeals(contest,created);
  CREATE TABLE IF NOT EXISTS audits(id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT,action TEXT NOT NULL,payload TEXT,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS knowledge(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,content TEXT NOT NULL,source TEXT,license TEXT,created INTEGER NOT NULL);
  `);
  // Existing alpha databases were created before problem ownership existed.
  try { db.exec('ALTER TABLE problems ADD COLUMN owner TEXT'); } catch (e) {
    if (!/duplicate column|already exists/i.test(String(e.message))) throw e;
  }
  return db;
}
export function seed(db) {
  const rows = [
    ['io','输入输出与边界','基础',1,'按题目格式读写；区分调试 IO 和比赛文件 IO。','product'],
    ['logic','判断、枚举与模拟','基础',2,'把规则逐条变成正确的状态转移，独立验证边界。','sorted'],
    ['array','数组、排序与双指针','基础',2,'维护下标、有序性、重复元素和区间不变量。','distinct'],
    ['prefix','前缀和与差分','基础',3,'用可减信息把区间统计转为端点；注意数值范围。','prefix'],
    ['nonadjacent','二分与二分答案','基础',3,'先确定单调性；检查上下界、终止与移位。','sqrt'],
    ['recursion','递归与搜索','基础',4,'拆分子问题；选择剪枝、记忆化和搜索顺序。','search'],
    ['graph','图论遍历与最短路','进阶',5,'区分图模型、连通性、最优子结构和负权限制。','shortest'],
    ['tree','树与二叉树','进阶',4,'处理父子关系、子树信息及路径结构。','treeHeight'],
    ['dp','动态规划','进阶',5,'定义状态、转移、初值、遍历与空间优化。','nonadjacent'],
    ['data','栈、队列与优先队列','进阶',4,'按出队契约组织数据；区分能删除和只能延迟删除。','twoQueues'],
    ['intervals','贪心与证明','进阶',5,'验证交换论证或可行性；用暴力作反例搜索。','greedy'],
    ['number','数论与计数','进阶',6,'整除性质、最大值域、重复与溢出；计数对拍。','gcd'],
    ['dsu','并查集','进阶',5,'根、路径压缩、合并以及增量维护；注意删除操作的边界。','distinct'],
    ['segtree','线段树与区间数据结构','进阶',7,'确认可合并信息、叶子定义及查询/更新的边界。','rangeMax'],
  ];
  db.exec('BEGIN IMMEDIATE');
  try {
    const ins = db.prepare('INSERT OR IGNORE INTO concepts VALUES(?,?,?,?,?,?)');
    for (const r of rows) ins.run(...r);
    for (const [a,b] of [['io','logic'],['logic','array'],['array','prefix'],['prefix','search'],['logic','recursion'],['array','graph'],['array','tree'],['graph','tree'],['logic','dp'],['prefix','dp'],['graph','dp'],['dp','tree'],['array','data'],['greedy','search'],['number','greedy'],['tree','dsu'],['prefix','segtree'],['dp','segtree']]) db.prepare('INSERT OR IGNORE INTO edges VALUES(?,?)').run(a,b);
    db.exec('COMMIT');
  } catch(e) { db.exec('ROLLBACK'); throw e; }
}
export function tx(db, fn) { db.exec('BEGIN IMMEDIATE'); try { const r=fn(); db.exec('COMMIT'); return r; } catch(e) { db.exec('ROLLBACK'); throw e; } }
export function settings(db) { return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x=>[x.key,JSON.parse(x.value)])); }
export function setting(db,k,fallback=null) { const r=db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : fallback; }
export function setSetting(db,k,v) { db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,JSON.stringify(v)); }
export function audit(db,uid,action,payload=null) { db.prepare('INSERT INTO audits(uid,action,payload,created) VALUES(?,?,?,?)').run(uid,action,JSON.stringify(payload),now()); }
export function hashPassword(pw,salt=randomBytes(16).toString('hex')) { return [salt,createHash('sha256').update(salt+':'+pw).digest('hex')]; }
export function verifyPassword(pw,salt,hash) { return hashPassword(pw,salt)[1]===hash; }
export const json = (value) => JSON.stringify(value);
export function writePrivate(file, data) { fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,data,{mode:0o600}); }
export function decodeJson(text) { try {return JSON.parse(text);} catch {return {};} }
export function readJson(file) { return JSON.parse(fs.readFileSync(file,'utf8')); }
export function splitLines(s) { return s.replace(/\r\n?/g,'\n').replace(/[ \t]+$/gm,'').replace(/\n+$/,'').split('\n'); }
export function isMain(p) { return fs.realpathSync(path.resolve(p))===fs.realpathSync(process.argv[1]); }
