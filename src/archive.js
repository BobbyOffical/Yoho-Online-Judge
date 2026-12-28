import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { compact } from './core.js';

export const archiveLimits = { packed: 64*1024*1024, unpacked: 160*1024*1024, files: 2500, entry: 64*1024*1024 };
export function archiveError(message) { throw new Error('archive: '+message); }
export function safeRelative(name) {
  if (!name || name.includes('\0') || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.split('/').some(p=>!p || p==='.' || p==='..')) archiveError('路径无效: '+name);
  return name.replace(/\/$/,'');
}
// Never rely on archive names to select a disk destination. Screen the directory before extracting anything.
export function zipTable(data) {
  if (!Buffer.isBuffer(data) || data.length < 22) archiveError('无法读取 ZIP 目录');
  let e = -1;
  const stop = Math.max(0, data.length - 22 - 65535);
  for (let i = data.length - 22; i >= stop; i--) {
    if (data[i] === 0x50 && data[i + 1] === 0x4b && data[i + 2] === 0x05 && data[i + 3] === 0x06) { e = i; break; }
  }
  if (e < 0) archiveError('无法读取 ZIP 目录');
  const entries = data.readUInt16LE(e + 10);
  const cdSize = data.readUInt32LE(e + 12);
  const offset = data.readUInt32LE(e + 16);
  if (entries === 0xffff || cdSize === 0xffffffff || offset === 0xffffffff) archiveError('不支持 ZIP64 或分卷题包');
  if (entries > archiveLimits.files) archiveError('题包文件过多');
  if (offset + cdSize > e) archiveError('ZIP 目录损坏');
  let pos = offset, total = 0; const files = [];
  for(let i=0;i<entries;i++) {
    if(pos+46>e||data.readUInt32LE(pos)!==0x02014b50) archiveError('ZIP 目录损坏');
    const madeBy=data.readUInt16LE(pos+4), flags=data.readUInt16LE(pos+8), method=data.readUInt16LE(pos+10);
    const crc=data.readUInt32LE(pos+16), csize=data.readUInt32LE(pos+20), size=data.readUInt32LE(pos+24);
    const nl=data.readUInt16LE(pos+28), xl=data.readUInt16LE(pos+30), cl=data.readUInt16LE(pos+32), attr=data.readUInt32LE(pos+38), local=data.readUInt32LE(pos+42);
    if(pos+46+nl+cl+xl>e) archiveError('ZIP 目录越界');
    const name=data.subarray(pos+46,pos+46+nl).toString('utf8').replaceAll('\\','/');
    if(path.posix.extname(name).toLowerCase()==='.zip') archiveError('不支持嵌套 ZIP 题包');
    const directory = name.endsWith('/');
    if(name) safeRelative(directory ? name.slice(0, -1) : name);
    if((madeBy>>>8)===3 && ((attr>>>16)&0o170000)===0o120000) archiveError('题包内不允许链接');
    if(flags&1 || flags&64) archiveError('不支持加密 ZIP');
    if(![0,8].includes(method)) archiveError('不支持的 ZIP 压缩方式');
    total+=size; if(total>archiveLimits.unpacked) archiveError('题包解压后过大');
    if(size>archiveLimits.entry||csize>archiveLimits.packed) archiveError('单文件过大');
    files.push({name,size,method,key:name.toLowerCase(),crc,csize,local,directory});
    pos+=46+nl+cl+xl;
  }
  const names=files.map(f=>f.key);
  if(new Set(names).size!==names.length) archiveError('重复的 ZIP 文件名');
  if (pos !== offset + cdSize) archiveError('ZIP 目录长度不一致');
  return {files};
}
/** Read ordinary ZIP archives using Node only; nothing named by the archive is executed. */
export function unpack(file,dir) {
  if(fs.statSync(file).size>archiveLimits.packed)archiveError('ZIP 文件超过 64 MiB');
  const bytes=fs.readFileSync(file), tree=zipTable(bytes);
  fs.mkdirSync(dir,{recursive:true});
  const base = path.resolve(dir);
  let total = 0;
  for (const entry of tree.files) {
    const local = entry.local;
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) archiveError('ZIP 条目损坏或类型不符');
    if (bytes.readUInt16LE(local + 8) !== entry.method) archiveError('本地文件头压缩参数冲突');
    const nl = bytes.readUInt16LE(local + 26), xl = bytes.readUInt16LE(local + 28);
    const localName = bytes.subarray(local + 30, local + 30 + nl).toString('utf8').replaceAll('\\', '/');
    if (localName && localName !== entry.name) archiveError('ZIP 本地文件名与目录不一致');
    const at = local + 30 + nl + xl;
    if (at + entry.csize > bytes.length) archiveError('ZIP 条目越界');
    let out;
    if (entry.method === 0) out = bytes.subarray(at, at + entry.csize);
    else {
      try { out = zlib.inflateRawSync(bytes.subarray(at, at + entry.csize), { maxOutputLength: entry.size }); }
      catch { archiveError('ZIP 损坏、长度不符或解压大小超限'); }
    }
    if (out.length !== entry.size) archiveError('解压后大小不符');
    if (zlib.crc32(out) !== entry.crc) archiveError('ZIP 校验值不符');
    if (entry.name.endsWith('/')) { if (out.length) archiveError('目录条目包含数据'); continue; }
    const dest = path.resolve(base, entry.name);
    if (!dest.startsWith(base + path.sep)) archiveError('路径越界');
    if (fs.existsSync(dest)) archiveError('重复文件 ' + entry.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, out, { flag: 'wx' });
    total += out.length;
  }
  if (total > archiveLimits.unpacked) archiveError('题包解压后过大');
}
function scan(dir) {
  const out=[];for(const x of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,x.name);if(x.isSymbolicLink())archiveError('不允许链接');if(x.isDirectory())out.push(...scan(p));else if(x.isFile())out.push(p);else archiveError('不支持特殊文件');}return out;
}
export function plain(cwd,files,max=48*1024*1024) {
  if(!cwd.startsWith(path.parse(cwd).root)||path.resolve(cwd)!==cwd)return files;
  const map=new Map(files.map(x=>[path.resolve(cwd,decodeURIComponent(x.pathname.slice(1)+x.pathname.slice(12))),x]));
  return files;
}
export function packageFiles(dir) {
  const top=fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()).map(x=>x.name);
  if(top.includes('problem.yaml')||top.some(x=>/^problem_[^.]+\.md$/.test(x)))return dir;
  const dirs=fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isDirectory());
  if(dirs.length!==1)archiveError('必须有一个题目目录或单题根目录');
  return packageFiles(path.join(dir,dirs[0].name));
}
export function dedupSlug(v){return compact(v).slice(0,48)||'task';}
export const listFiles=scan;
