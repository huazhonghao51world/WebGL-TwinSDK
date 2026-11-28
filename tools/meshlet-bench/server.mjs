// Meshlet 对照测试静态服务：/three/* → node_modules/three，/models/* → XY 场景包模型，其余 → 本目录。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 5199);
const models = process.env.XY_MODELS || path.resolve(here, '../../../threejs-twin-research/xy-versionpackage/xy-1.1.6/models');
const roots = [['/three/', path.resolve(here, '../../node_modules/three') + path.sep], ['/models/', models + path.sep], ['/', here + path.sep]];
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const [prefix, dir] = roots.find(([p]) => url.startsWith(p));
  const file = path.join(dir, url.slice(prefix.length) || 'index.html');
  if (!file.startsWith(dir)) { res.writeHead(403).end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'max-age=3600' });
    fs.createReadStream(file).pipe(res);
  });
}).listen(port, '127.0.0.1', () => console.log(`meshlet bench http://127.0.0.1:${port}/  models=${models}`));
