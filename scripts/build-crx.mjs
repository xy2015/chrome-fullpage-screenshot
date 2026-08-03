// build-crx.mjs — 纯 Node 实现 Chrome CRX3 打包（零运行时依赖，无需 Chrome/openssl）
//
// CRX3 文件布局：
//   magic "Cr24" (4B) | version=3 (uint32 LE) | header_len (uint32 LE) |
//   header (CrxFileHeader protobuf) | ZIP(扩展目录)
//
// **签名输入**（按 Chromium crx_verifier.cc 实现）：
//   "CRX3 SignedData\x00"  +  signed_header_size(4B LE)  +  signed_header_data  +  zip
//   用 RSA + SHA256(PKCS#1 v1.5) 签名。Chrome 验签时构造同样的输入校验。
//
// 与 Chrome 当前实现保持一致的 header 结构：
//   CrxFileHeader {
//     sha256_with_rsa (field 2) = AsymmetricKeyProof { id(field1)=公钥, signature(field2)=签名 }
//     signed_header_data (field 10000) = CrxFileHeaderSignedData { crx_id(field1)=原始16字节 }
//   }
//   crx_id = SHA256(公钥 SPKI DER) 的前 16 字节（非 hex 字符串，与 Chrome 一致）
//
// 用法：node scripts/build-crx.mjs [distDir] [outCrx]
//   默认 distDir=./dist, outCrx=./dist.crx，私钥 ./key.pem（缺失则自动生成 2048-bit RSA PKCS#8）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const distDir = path.resolve(root, process.argv[2] || 'dist');
const outCrx = path.resolve(root, process.argv[3] || 'dist.crx');
const keyPath = path.resolve(root, 'key.pem');

// ───────────────────────────── 通用 protobuf 编码 ─────────────────────────────
function varint(n) {
  const out = [];
  let x = n >>> 0;
  while (true) {
    const b = x & 0x7f;
    x >>>= 7;
    if (x !== 0) out.push(b | 0x80);
    else { out.push(b); break; }
  }
  return Buffer.from(out);
}
// 任意字段号（含 >15）的 length-delimited 字段：tag(varint) + len(varint) + bytes
function encField(fieldNumber, wt, buf) {
  return Buffer.concat([varint((fieldNumber << 3) | wt), varint(buf.length), buf]);
}
const encBytes = (fn, buf) => encField(fn, 2, buf);

// 构造 header（signature 为 null 时不写入签名）
function buildHeader(crxIdBytes, publicKeyDer, signature) {
  const signedData = encBytes(1, crxIdBytes);                 // signed_header_data.crx_id
  const signedHeaderMsg = encField(10000, 2, signedData);     // CrxFileHeader.signed_header_data = 10000
  let proof = encBytes(1, publicKeyDer);                      // AsymmetricKeyProof.id
  if (signature) proof = Buffer.concat([proof, encBytes(2, signature)]);
  const proofMsg = encField(2, 2, proof);                    // CrxFileHeader.sha256_with_rsa = 2
  return Buffer.concat([proofMsg, signedHeaderMsg]);
}

// ───────────────────────────── CRC32 ─────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ───────────────────────────── 目录遍历 + ZIP 封装 ─────────────────────────────
function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile()) out.push({ rel, full });
  }
}
function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = 0x21; // 1980-01-01
  for (const f of files) {
    const data = fs.readFileSync(f.full);
    const nameBuf = Buffer.from(f.rel, 'utf8');
    const crc = crc32(data);
    const uncomp = data.length;
    const deflated = zlib.deflateRawSync(data);
    const useDeflate = deflated.length < uncomp;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : data;
    const compSize = body.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compSize, 18);
    local.writeUInt32LE(uncomp, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(Buffer.concat([local, nameBuf, body]));

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compSize, 20);
    central.writeUInt32LE(uncomp, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(Buffer.concat([central, nameBuf]));

    offset += 30 + nameBuf.length + compSize;
  }
  const localData = Buffer.concat(localParts);
  const centralData = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralData.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localData, centralData, end]);
}

// ───────────────────────────── protobuf 解析（用于自检） ─────────────────────────────
function readVarint(buf, i) {
  let shift = 0, result = 0;
  while (true) { const b = buf[i++]; result += (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; }
  return { value: result >>> 0, next: i };
}
function parse(buf) {
  const out = {};
  let i = 0;
  while (i < buf.length) {
    const k = readVarint(buf, i); i = k.next;
    const field = k.value >>> 3, wt = k.value & 7;
    let val;
    if (wt === 0) { const v = readVarint(buf, i); i = v.next; val = v.value; }
    else if (wt === 1) { val = buf.subarray(i, i + 8); i += 8; }
    else if (wt === 2) { const l = readVarint(buf, i); i = l.next; val = buf.subarray(i, i + l.value); i += l.value; }
    else if (wt === 5) { val = buf.subarray(i, i + 4); i += 4; }
    else throw new Error('unsupported wire type ' + wt);
    (out[field] = out[field] || []).push(val);
  }
  return out;
}

// ───────────────────────────── 主流程 ─────────────────────────────
function main() {
  if (!fs.existsSync(distDir)) {
    console.error(`[build-crx] 未找到扩展目录: ${distDir}\n请先运行 npm run build（或 vite build）。`);
    process.exit(1);
  }

  // 1) 私钥（缺失则生成 2048-bit RSA PKCS#8 PEM，决定扩展唯一 ID，务必妥善保管）
  if (!fs.existsSync(keyPath)) {
    console.log(`[build-crx] 生成新私钥: ${keyPath}`);
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const crxIdBytes = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);

  // 2) 打包 ZIP
  const files = [];
  walk(distDir, distDir, files);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  console.log(`[build-crx] 收集 ${files.length} 个文件用于打包`);
  const zip = buildZip(files);

  // 3) 签名输入（按 Chromium crx_verifier.cc 实现，必须字节级一致）：
  //    "CRX3 SignedData\x00" + signed_header_size(4B LE) + signed_header_data + zip
  const SIGN_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'utf8');
  const signedDataInner = encBytes(1, crxIdBytes);           // SignedData.crx_id
  const sizeBuf = Buffer.alloc(4);
  sizeBuf.writeUInt32LE(signedDataInner.length, 0);
  const signingInput = Buffer.concat([SIGN_CONTEXT, sizeBuf, signedDataInner, zip]);

  // 4) 签名 + 构造 header（带 signature 字段）
  const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey);
  const header = buildHeader(crxIdBytes, publicKeyDer, signature);

  // 5) 组装 CRX3
  const magic = Buffer.from('Cr24', 'ascii');
  const version = Buffer.alloc(4); version.writeUInt32LE(3, 0);
  const headerLen = Buffer.alloc(4); headerLen.writeUInt32LE(header.length, 0);
  const crx = Buffer.concat([magic, version, headerLen, header, zip]);

  fs.writeFileSync(outCrx, crx);

  // 6) 自校验：用同样的 signingInput 重新验签 + 校验 crx_id 一致
  const parsed = parse(header);
  const proof = parse(Buffer.from(parsed[2][0]));
  const signedMsg = parse(Buffer.from(parsed[10000][0]));
  const ok = crypto.createVerify('RSA-SHA256')
    .update(signingInput)
    .verify(crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' }), Buffer.from(proof[2][0]));
  const idOk = signedMsg[1] && Buffer.from(signedMsg[1][0]).equals(crxIdBytes);

  if (!ok || !idOk) {
    console.error('[build-crx] 自检失败：' + (!ok ? '签名校验未通过' : 'crx_id 不一致'));
    process.exit(1);
  }

  const kb = (crx.length / 1024).toFixed(1);
  console.log(`[build-crx] 已生成 ${outCrx}  (${kb} KB)`);
  console.log(`[build-crx] 扩展 ID: ${crxIdBytes.toString('hex')}`);
  console.log(`[build-crx] 签名自检通过 ✓ (按 Chromium CRX3 规范)`);
}

main();
