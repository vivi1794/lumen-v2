/**
 * 开发辅助脚本：列出 app.asar 里的文件，确认打包路径是否正确。
 *
 * 用法：node desktop/build/asar-ls.mjs <app.asar 的路径>
 */
import fs from 'node:fs';

const asar = process.argv[2];
const fd = fs.openSync(asar, 'r');
const sizeBuf = Buffer.alloc(8);
fs.readSync(fd, sizeBuf, 0, 8, 0);
const headerSize = sizeBuf.readUInt32LE(4);
const headerBuf = Buffer.alloc(headerSize);
fs.readSync(fd, headerBuf, 0, headerSize, 8);
const stringLen = headerBuf.readUInt32LE(4);
const header = JSON.parse(headerBuf.toString('utf8', 8, 8 + stringLen));
fs.closeSync(fd);

const walk = (node, prefix) => {
  for (const [name, child] of Object.entries(node.files || {})) {
    const p = prefix ? `${prefix}/${name}` : name;
    if (child.files) walk(child, p);
    else console.log(`  ${p}  (${child.size} B)`);
  }
};
console.log(`asar: ${asar}`);
walk(header, '');
