#!/usr/bin/env node
// Headless smoke test: load the Shatyrkul .glb through portal/static/js/glb_loader.js with the
// vendored three.js r149 (no browser, no WebGL needed) and check the contract §5.2 result shape.
// Also checks that compressed / incomplete files are rejected.
//
// Usage: node examples/kazakhmys/scripts/smoke_glb_loader.mjs [path/to/model.glb]
// Prints one JSON line with metrics; exits non-zero on failure.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const staticDir = resolve(here, '../portal/static');
const require = createRequire(import.meta.url);
const THREE = require(resolve(staticDir, 'vendor/three.min.js'));
const { loadGlb, REQUIRED_NODE_NAMES, disposeGlb } = await import(pathToFileURL(resolve(staticDir, 'js/glb_loader.js')).href);

const glbPath = process.argv[2] ? resolve(process.argv[2]) : resolve(staticDir, 'models/shatyrkul-plant.glb');
const bytes = readFileSync(glbPath);
const failures = [];
const check = (cond, message) => { if (!cond) failures.push(message); };

check(THREE.REVISION === '149', `expected three r149, got ${THREE.REVISION}`);
check(REQUIRED_NODE_NAMES.length === 23 && new Set(REQUIRED_NODE_NAMES).size === 23, 'REQUIRED_NODE_NAMES must hold 23 unique names');

const result = await loadGlb(new Uint8Array(bytes), THREE);
check(result.root && result.root.isGroup, 'root must be a THREE.Group');
check(result.missing.length === 0, `missing: ${result.missing}`);
check(result.duplicates.length === 0, `duplicates: ${result.duplicates}`);
check(result.bytes === bytes.byteLength, 'bytes must equal the file size');
check(result.triangles > 0 && result.triangles <= 150000, `triangles ${result.triangles}`);
for (const name of REQUIRED_NODE_NAMES) {
  const node = result.nodes.get(name);
  check(node && node.name === name, `node ${name} not bound`);
}

const drum = result.nodes.get('Mill_01_Drum');
const rake = result.nodes.get('Thickener_01_Rake');
check(drum.parent === result.nodes.get('Mill_01'), 'Mill_01_Drum must be a child of Mill_01');
check(rake.parent === result.nodes.get('Thickener_01'), 'Thickener_01_Rake must be a child of Thickener_01');

// Pivot behaviour: spinning the drum about local X / rake about local Y keeps their world AABB centre fixed.
const centreOf = (obj) => {
  obj.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
};
for (const [obj, axis] of [[drum, 'x'], [rake, 'y']]) {
  const before = centreOf(obj);
  obj.rotation[axis] = Math.PI / 3;
  const after = centreOf(obj);
  obj.rotation[axis] = 0;
  check(before.distanceTo(after) < 0.25, `${obj.name} does not rotate in place (moved ${before.distanceTo(after).toFixed(3)} m)`);
}

// Materials are per canonical subtree: tinting the pump must not touch the mill.
const materialsOf = (obj) => {
  const set = new Set();
  obj.traverse((o) => { if (o.isMesh) set.add(o.material); });
  return set;
};
const pumpMats = materialsOf(result.nodes.get('SlurryPump_01'));
const millMats = materialsOf(result.nodes.get('Mill_01'));
check([...pumpMats].every((m) => !millMats.has(m)), 'pump and mill share a material instance');

const box = new THREE.Box3().setFromObject(result.root);
check(box.max.y <= 18 && box.min.x >= -42 && box.max.x <= 42 && Math.abs(box.min.z) <= 16 && Math.abs(box.max.z) <= 16,
  `world AABB outside the footprint: ${JSON.stringify(box)}`);

// Rejections: extensionsRequired and missing canonical names.
const mutate = (edit) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  edit(json);
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const jsonBytes = new TextEncoder().encode(text);
  const rest = bytes.subarray(20 + jsonLen);
  const out = new Uint8Array(20 + jsonBytes.length + rest.length);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, 0x46546c67, true);
  ov.setUint32(4, 2, true);
  ov.setUint32(8, out.length, true);
  ov.setUint32(12, jsonBytes.length, true);
  ov.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.set(rest, 20 + jsonBytes.length);
  return out;
};
const rejects = async (label, data, pattern) => {
  try {
    await loadGlb(data, THREE);
    failures.push(`${label}: expected rejection`);
  } catch (error) {
    check(pattern.test(String(error.message)), `${label}: unexpected error ${error.message}`);
  }
};
await rejects('draco', mutate((j) => { j.extensionsRequired = ['KHR_draco_mesh_compression']; j.extensionsUsed = j.extensionsRequired; }), /required extensions/);
await rejects('meshopt', mutate((j) => { j.extensionsUsed = ['EXT_meshopt_compression']; }), /compressed/);
await rejects('missing', mutate((j) => { j.nodes.find((n) => n.name === 'SlurryPump_01').name = 'slurrypump_01'; }), /missing canonical nodes: SlurryPump_01/);
await rejects('duplicate', mutate((j) => { j.nodes.find((n) => n.name === 'Plant_Slab').name = 'Mill_01'; }), /duplicated canonical nodes: Mill_01/);
const ac = new AbortController();
ac.abort();
try {
  await loadGlb(new Uint8Array(bytes), THREE, { signal: ac.signal });
  failures.push('abort: expected rejection');
} catch (error) {
  check(error.name === 'AbortError', `abort: unexpected ${error.name}`);
}

disposeGlb(result.root);
const summary = { ok: failures.length === 0, triangles: result.triangles, bytes: result.bytes, bound: REQUIRED_NODE_NAMES.filter((n) => result.nodes.has(n)).length, failures };
console.log(JSON.stringify(summary));
process.exit(failures.length ? 1 : 0);
