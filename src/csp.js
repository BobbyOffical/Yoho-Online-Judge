import {sha} from './core.js';
import {zipTable,safeRelative} from './archive.js';
export function pack(bundle) {
  // Single reproducible, stored-entry ZIP. Source paths are generated only from IDs validated by the collector.
  const sources=[],manifest=scrubManifest(bundle);
  for(const f of bundle.files){
    const name=`src/${f.examNo}/${f.problem}/${f.path.split('/').at(-1)}`;
    const dst=bundle.srcNames[f.examNo+'/'+f.problem+'/'+f.path]??name;
    sources.push([safeRelative(dst),f.bytes]);
  }
  manifest.files=manifest.files.map((f,i)=>({...f,archivePath:sources[i][0]}));
  const entries=[['manifest.json',Buffer.from(JSON.stringify(manifest))],...sources];
  return zipEntries(entries);
}
export function zipEntries(entries) {
  const leaves=[],centrals=[];let offset=0;const crc=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crc[n]=c>>>0;}
  const checksum=b=>{let x=0xffffffff;for(const byte of b)x=crc[(x^byte)&255]^(x>>>8);return (x^0xffffffff)>>>0;};
  for(const [name,bytes]of entries){
    const n=Buffer.from(name),c=checksum(bytes);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0800,6);local.writeUInt32LE(c,14);local.writeUInt32LE(bytes.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(n.length,26);leaves.push(local,n,bytes);
    const cd=Buffer.alloc(46);cd.writeUInt32LE(0x02014b50,0);cd.writeUInt16LE(20,4);cd.writeUInt16LE(20,6);cd.writeUInt16LE(0x0800,8);cd.writeUInt32LE(c,16);cd.writeUInt32LE(bytes.length,20);cd.writeUInt32LE(bytes.length,24);cd.writeUInt16LE(n.length,28);cd.writeUInt32LE(offset,42);centrals.push(cd,n);offset+=30+n.length+bytes.length;
  }
  const cd=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...leaves,cd,end]);
}
export function readAco(bytes,max=32*1024*1024){
  if(bytes.length>max)throw new Error('收卷包超过大小上限');const t=zipTable(bytes);
  if(t.files.some(f=>f.method!==0||f.size>max))throw new Error('收卷包须是未压缩 ZIP');return bytes;
}
export function scrubManifest({exam,files,issues}) {
  return {examId:exam.id,examNoVersion:2,issues,files:files.map(f=>({examNo:f.examNo,problem:f.problem,path:f.path,sha256:f.sha256,bytes:f.bytes.length,modifiedAt:f.modifiedAt,version:f.version}))};
}
export function unpackBundle(bytes,full) {
  if(bytes.length>32*1024*1024)throw new Error('422: 收卷包过大');const t=zipTable(bytes);if(t.files.some(f=>f.method!==0))throw new Error('422: 收卷包不能压缩');
  let at=0;const values=new Map();
  for(const row of t.files){
    if(bytes.readUInt32LE(at)!==0x04034b50)throw new Error('422: 收卷损坏');
    const name=bytes.subarray(at+30,at+30+bytes.readUInt16LE(at+26)).toString('utf8');const start=at+30+bytes.readUInt16LE(at+26)+bytes.readUInt16LE(at+28);
    values.set(name,bytes.subarray(start,start+row.size));at=start+row.size;
  }
  const manifest=JSON.parse(values.get('manifest.json')?.toString('utf8')??'null');if(!manifest||manifest.examId!==full.exam.id||!Array.isArray(manifest.files)||manifest.files.length===0||manifest.files.length>2000)throw new Error('422: 收卷清单与本场考试不符');
  const out=[];let key='';
  for(const src of manifest.files){
    const pair=full.exam.tasks.find(t=>t.pid===src.problem);const person=full.exam.entries.find(e=>e.examNo===src.examNo);if(!pair||!person)throw new Error('422: 收卷考号或题目未报名');
    const exact=(pair.sources?pair.sources(person):[pair.slug+'.cpp']);const rel=pair.slug+'/'+src.path.split('/').at(-1);if(!exact.includes(src.path.split('/').at(-1))||src.path!==rel)throw new Error('422: 收卷源文件路径不符合本题规范');
    const name=`src/${src.examNo}/${pair.pid}/${src.path.split('/').at(-1)}`;safeRelative(name);const content=values.get(name);
    if(!content||sha(content)!==src.sha256||content.length!==src.bytes||content.length<1||content.length>full.exam.policy.maxSize)throw new Error('422: 收卷内容与清单不一致');
    if(full.exam.policy.maxTime&&src.modifiedAt>full.exam.policy.maxTime+(full.exam.policy.timestampAllowanceMs??5000))throw new Error('422: 源文件修改时间超出截止时间，需管理员核验');
    key+=src.examNo+'/'+pair.pid+'/'+src.sha256+';';out.push({...src,code:content.toString('utf8'),language:full.exam.policy.language});
  }
  if(values.size!==manifest.files.length+1)throw new Error('422: 收卷包含未列明的文件');
  return {manifest,files:out,key:sha(key)};
}
export function cspEvalScore(result,problem) {
  if(!problem.subtasks?.length)return result.cases.every(c=>c.status==='accepted')?100:0;
  const byId=new Map(result.cases.map(c=>[c.id,c]));const scores=new Map();
  if((problem.caseMode??'subtasks')==='subtasks')for(const st of problem.subtasks){
    const raw=st.cases.map((c,i)=>{const r=byId.get(c.id);return r?c.score*r.score/100:0;});const total=st.type==='min'?Math.min(...raw):st.type==='max'?Math.max(...raw):raw.reduce((a,b)=>a+b,0);
    scores.set(st.id,st.deps.every(id=>scores.get(id)===problem.subtasks[id].points)?total:0);
  }
  return (problem.caseMode??'subtasks')==='subtasks'?(scores.get(0)??0):result.cases.reduce((n,c)=>n+c.score,0);
}
export function cspPolicyDefaults(){return {topLevel:true,language:'cc.cc17o2',extensions:['cpp'],maxSize:1048576};}
