import fs from 'node:fs';
import path from 'node:path';
import { safeRelative,archiveError,packageFiles } from './archive.js';

/** Locate every Hydro problem directory in a bundle. A bundle may contain hundreds of problems. */
export function findPackageRoots(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'problem.yaml'))) return [dir];
  if (depth > 2) return [];
  const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory() && !x.isSymbolicLink());
  const roots = [];
  for (const x of dirs) {
    const full = path.join(dir, x.name);
    if (fs.existsSync(path.join(full, 'problem.yaml'))) roots.push(full);
  }
  if (roots.length) return roots;
  if (dirs.length === 1) return findPackageRoots(path.join(dir, dirs[0].name), depth + 1);
  return [];
}

// Strict YAML subset for Hydro manifests: maps, sequences, lists of records, inline JSON YAML nodes.
function readScalar(v) {
  v=v.trim();if(v===''||v==='null'||v==='~')return null;if(v==='true')return true;if(v==='false')return false;
  if(/^-?\d+(\.\d+)?$/.test(v))return Number(v);
  if(v.startsWith('"')){try{return JSON.parse(v);}catch{
    if(!v.endsWith('"')||v.length<2)archiveError('双引号 YAML 字符串未闭合');
    // Hydro bundles occasionally contain YAML-escaped punctuation such as \_ that JSON rejects.
    return v.slice(1,-1).replace(/\\(["\\/])/g,'$1').replace(/\\_/g,'_').replace(/\\([^"\\/bfnrtu])/g,'$1');
  }}
  if(v.startsWith("'")){if(!v.endsWith("'"))archiveError('单引号 YAML 字符串未闭合');return v.slice(1,-1).replaceAll("''", "'");}
  if(/^[\[{]/.test(v)){try{return JSON.parse(v);}catch{archiveError('内联 YAML 须为 JSON 格式');}}
  if(/[#](?=\s|$)/.test(v))v=v.replace(/\s+#.*$/,'');
  return v;
}
export function yaml(text) {
  const lines=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n').map((raw,i)=>({raw,i,n:raw.length-raw.trimStart().length,text:raw.trim(),blank:!raw.trim()||/^\s*#/.test(raw)||raw==='---'})).filter(x=>!x.blank);
  if(!lines.length)return {};
  const pair=s=>{const m=s.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s+|$)(.*)$/);return m?[m[1],m[2]]:null;};
  const block=(i,n)=> {
    const map={}; while(i<lines.length&&lines[i].n===n){
      if(lines[i].text.startsWith('-'))break;
      const p=pair(lines[i].text);if(!p||Object.hasOwn(map,p[0]))archiveError('无效或重复的 YAML 键: '+lines[i].text);
      const [k,v]=p;i++;
      if(v===''){if(i<lines.length&&lines[i].n>n){[map[k],i]=node(i,lines[i].n);}else map[k]=null;}
      else if(/^[|>][+-]?$/.test(v)){const b=i;while(i<lines.length&&lines[i].n>n)i++;const originals=lines.slice(b,i).map(x=>x.raw);const cut=Math.min(...originals.filter(x=>x.trim()).map(x=>x.length-x.trimStart().length));map[k]=originals.map(x=>x.slice(cut)).join(v.startsWith('|')?'\n':'\n').replace(/\n+$/,'')+'\n';}
      else map[k]=readScalar(v);
    }return [map,i];
  };
  const list=(i,n)=>{
    const arr=[];while(i<lines.length&&lines[i].n===n&&lines[i].text.startsWith('-')) {
      const s=lines[i].text.slice(1).trim(),p=pair(s);i++;if(!s){if(i<lines.length&&lines[i].n>n)[arr[arr.length],i]=node(i,lines[i].n);else arr.push(null);continue;}
      if(p){
        const val=p[1]===''&&i<lines.length&&lines[i].n>n?node(i,lines[i].n):(i++, [readScalar(p[1]),i]);
        const row={[p[0]]:val[0]};if(val[0]==='') {} // no special cases
        let fields=val[1];
        while(fields<lines.length&&lines[fields].n>n){
          if(lines[fields].n!==n+2&&!lines[fields].text.startsWith('-'))archiveError('对象缩进不一致');
          if(lines[fields].text.startsWith('-'))break;const q=pair(lines[fields].text);if(!q)archiveError('列表对象需要映射字段');fields++;if(q[1]===''&&fields<lines.length&&lines[fields].n>n+2)[row[q[0]],fields]=node(fields,lines[fields].n);else row[q[0]]=readScalar(q[1]);
        }
        arr.push(row);i=fields;
      }else{
        if(pair(arruts(s)))archiveError('YAML 列表结构不清晰');
        arr.push(readScalar(s));
      }
    }
    return [arr,i];
  };
  function arruts(s){return s;}
  function node(i,n){return lines[i].text.startsWith('-')?list(i,n):block(i,n);}
  if(lines[0].n!==0)archiveError('YAML 根缩进无效');const [v,i]=node(0,0);if(i!==lines.length)archiveError('YAML 缩进或结构无效');return v;
}
export function duration(v,fallback) { if(v==null)return fallback;const m=String(v).match(/^(\d+(\.\d+)?)(s|ms)?$/);if(!m)archiveError('无效时限');return Math.max(1,m[3]==='ms'?Number(m[1]):Number(m[1])*1000); }
export function memory(v,fallback) { if(v==null)return fallback;const m=String(v).match(/^(\d+(\.\d+)?)([kmg]b?)?$/i);if(!m)archiveError('无效内存限制');const k=(m[3]||'m')[0].toLowerCase();const mult=k==='k'?1/1024:k==='g'?1024:1;return Math.max(1,Math.floor(Number(m[1])*mult)); }
function safeAttached(v) {return typeof v==='string'&&v&&!/^[\\/]/.test(v)&&!v.includes(':')&&!v.includes('\0')&&!v.split(/[\\/]/).some(p=>p==='..'||p==='.');}
export function readPackage(dir) {
  let root;try{root=packageFiles(dir);}catch(e){throw new Error('archive: '+e.message);}
  const y=fs.existsSync(path.join(root,'problem.yaml'))?yaml(fs.readFileSync(path.join(root,'problem.yaml'),'utf8')):{};
  if(typeof y.title!=='string'||!y.title.trim())archiveError('缺少题目标题');
  const statements=fs.readdirSync(root).filter(x=>/^problem_[a-zA-Z_-]+\.md$/.test(x));if(!statements.length)archiveError('缺少题面');
  const test=path.join(root,'testdata');if(!fs.existsSync(test)||!fs.lstatSync(test).isDirectory())archiveError('缺少 testdata 目录');
  const files=fs.readdirSync(test,{withFileTypes:true}).filter(x=>x.isFile()).map(x=>x.name);
  const cfg=files.includes('config.yaml')?yaml(fs.readFileSync(path.join(test,'config.yaml'),'utf8')):{};
  const type=cfg.type||'default';if(!['default','remote_judge','interactive','objective'].includes(type))archiveError('不支持的 Hydro 题型 '+type);
  const spec={type,filename:cfg.filename??null,timeMs:duration(cfg.time,1000),memoryMb:memory(cfg.memory,256),checkerType:cfg.checker_type||'default',checker:cfg.checker||null,interactor:cfg.interactor||null,cases:[],subtasks:[],userExtra:cfg.user_extra_files||[],judgeExtra:cfg.judge_extra_files||[],raw:cfg,root:path.relative(dir,root).split(path.sep).join('/')};
  if (type === 'remote_judge') {
    const subType = typeof cfg.subType === 'string' ? cfg.subType.trim() : '';
    const target = typeof cfg.target === 'string' ? cfg.target.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(subType)) archiveError('remote_judge 缺少合法的 subType');
    if (!/^[A-Za-z0-9_.-]{1,80}(?:\/[A-Za-z0-9_.-]{1,80})?$/.test(target)) archiveError('remote_judge 缺少合法的 target');
    spec.remote = { subType, target };
    return {pid:typeof y.pid==='string'?y.pid:null,title:y.title,tags:y.tag??[],statement:fs.readFileSync(path.join(root,statements.find(x=>x.includes('zh'))??statements[0]),'utf8'),spec,root:path.dirname(test),supported:true};
  }
  if(spec.filename!=null&&(typeof spec.filename!=='string'||!/^[a-zA-Z0-9_]+$/.test(spec.filename)))archiveError('filename 仅允许 ASCII 字母下划线数字');
  for(const f of [spec.checker,spec.interactor,...spec.userExtra,...spec.judgeExtra].filter(Boolean))if(!safeAttached(f)||!fs.existsSync(path.resolve(test,f)))archiveError('缺少附加评测文件 '+f);
  if(spec.checkerType!=='default'&&!spec.checker)archiveError('自定义比较器没有 checker');
  if(type!=='default')return {pid:typeof y.pid==='string'?y.pid:null,title:y.title,tags:y.tag??[],statement:fs.readFileSync(path.join(root,statements.find(x=>x.includes('zh'))??statements[0]),'utf8'),spec,root:path.dirname(test),supported:false};
  const pair=(c)=>{if(!c||!files.includes(c.input)||!files.includes(c.output))archiveError('测试点缺少对应输入或输出文件');return {input:c.input,output:c.output,timeMs:duration(c.time,spec.timeMs),memoryMb:memory(c.memory,spec.memoryMb),score:Number(c.score??100)};};
  const groups=cfg.cases?[{score:100,type:'min',cases:cfg.cases}]:cfg.subtasks;
  if(groups!=null){
    if(!Array.isArray(groups)||!groups.length)archiveError('测试点配置为空');
    let total=0;
    for(const [i,s]of groups.entries()) {
      if(!Array.isArray(s.cases)||!s.cases.length||!['min','sum','max'].includes(s.type||'min'))archiveError('不支持的子任务配置');
      const points=Number(s.score??s.points??0), type=s.type||'min';if(!Number.isFinite(points)||points<0)archiveError('无效子任务分值');if(cfg.cases&&type!=='min')archiveError('平铺测试点模式需要 min');
      total+=points;const deps=cfg.subtasks?(s.if||[]):[];if(!Array.isArray(deps)||deps.some(n=>!Number.isInteger(n)||n<0||n>=groups.length))archiveError('无效的子任务依赖');
      const cases=s.cases.map((c,j)=>({...pair(c),score:type==='min'?points:points/Math.max(1,s.cases.length),id:spec.cases.length+1}));spec.cases.push(...cases);
      spec.subtasks.push({id:i,points,type,deps,timeMs:duration(s.time,spec.timeMs),memoryMb:memory(s.memory,spec.memoryMb),cases});
    }
    if(total>1000)archiveError('子任务配置分值过大');
  }else{
    for(const f of files.filter(x=>/^[a-z]*\d+\.in$/i.test(x))){const out=files.find(x=>/^[a-z]*\d+\.(out|ans)$/i.test(x)&&x.slice(0,-4)===f.slice(0,-3));if(!out)archiveError('缺少输出 '+f);spec.cases.push({input:f,output:out,timeMs:spec.timeMs,memoryMb:spec.memoryMb,score:100,id:spec.cases.length+1});}
    if(!spec.cases.length)archiveError('没有自动识别到带编号的测试点');
    spec.subtasks=[{id:0,points:100,type:'sum',deps:[],timeMs:spec.timeMs,memoryMb:spec.memoryMb,cases:spec.cases.map(c=>({...c,score:100/spec.cases.length}))}];
  }
  if(spec.cases.some(c=>!(c.timeMs>0&&c.memoryMb>0)))archiveError('测试点时空限制无效');
  if(spec.cases.length>3000||spec.subtasks.length>100)archiveError('题包测试点或子任务数目过大');
  return {pid:typeof y.pid==='string'?y.pid:null,title:y.title,tags:y.tag??[],statement:fs.readFileSync(path.join(root,statements.find(x=>x.includes('zh'))??statements[0]),'utf8'),spec,root:path.dirname(test),supported:true};
}
