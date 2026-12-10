// Minimal self-hosted binary glTF 2.0 loader for the Shatyrkul stage (STAGE2B_CONTRACT.md §5.2, §8.2).
//
// Works with the vendored three.js r149 passed in as `THREE` (no window globals, no CDN,
// no GLTFLoader). Supported: GLB container with embedded buffer views, node TRS/matrix and
// hierarchy, indexed and non-indexed triangle primitives (TRIANGLES, plus STRIP/FAN converted
// to lists), POSITION / NORMAL / TEXCOORD_0 / COLOR_0, PBR metallic-roughness materials with
// base color, metallic-roughness, normal and emissive textures from PNG/JPEG buffer views.
// Rejects any `extensionsRequired` (DRACO and meshopt included), external URIs, sparse
// accessors, and files where a canonical node is missing or duplicated.
//
// Colour: glTF factors are linear. Render with `renderer.outputEncoding = THREE.sRGBEncoding`
// (the r149 convention, as in GLTFLoader). A stage that instead feeds sRGB hex straight into
// `THREE.Color` under r149 legacy colour management can pass `{legacyColors: true}` so the GLB
// tones match its procedural materials.
//
// Materials are instanced per canonical node subtree, so tinting one bound node never bleeds
// into another; helper nodes share materials.

export const REQUIRED_NODE_NAMES = Object.freeze([
  'Crusher_01',
  'FeedConveyor_01',
  'Mill_01',
  'Mill_01_Drum',
  'Mill_01_Drive',
  'Sump_01',
  'SlurryPump_01',
  'CyclonePack_01',
  'ReagentDoser_01',
  'FlotationBank_01',
  'FlotationFroth_01',
  'Thickener_01',
  'Thickener_01_Rake',
  'Aspiration_01',
  'PowerBus_01',
  'SlurryPipe_Feed',
  'SlurryPipe_Underflow',
  'SlurryPipe_Overflow',
  'SlurryPipe_Concentrate',
  'SlurryPipe_Tailings',
  'WaterPipe_Makeup',
  'AirHeader_Flotation',
  'FeedbackConduit_01',
]);

const REQUIRED = new Set(REQUIRED_NODE_NAMES);
const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMPONENT = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const MODE_TRIANGLES = 4;
const MODE_STRIP = 5;
const MODE_FAN = 6;

function fail(message) {
  return new Error(`glb: ${message}`);
}

function checkAbort(signal) {
  if (signal && signal.aborted) {
    throw new DOMException('GLB load aborted', 'AbortError');
  }
}

async function readBytes(source, signal) {
  if (source instanceof ArrayBuffer) {
    return source;
  }
  if (ArrayBuffer.isView(source)) {
    return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
  }
  const response = await fetch(String(source), { signal, credentials: 'same-origin' });
  if (!response.ok) {
    throw fail(`HTTP ${response.status} for ${String(source)}`);
  }
  return response.arrayBuffer();
}

function parseContainer(buffer) {
  if (buffer.byteLength < 20) {
    throw fail('file is shorter than a GLB header');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw fail('not a binary glTF file (bad magic)');
  }
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw fail(`unsupported GLB version ${version}`);
  }
  const length = Math.min(view.getUint32(8, true), buffer.byteLength);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= length) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + chunkLength > length) {
      throw fail('truncated chunk');
    }
    if (chunkType === CHUNK_JSON && json === null) {
      json = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buffer, start, chunkLength)));
    } else if (chunkType === CHUNK_BIN && bin === null) {
      bin = new Uint8Array(buffer, start, chunkLength);
    }
    offset = start + chunkLength;
  }
  if (!json) {
    throw fail('missing JSON chunk');
  }
  return { json, bin: bin || new Uint8Array(0) };
}

function checkExtensions(json) {
  const required = json.extensionsRequired || [];
  if (required.length) {
    throw fail(`unsupported required extensions: ${required.join(', ')} (export without DRACO/meshopt)`);
  }
  const compressed = (json.extensionsUsed || []).filter((e) => /draco|meshopt/i.test(e));
  if (compressed.length) {
    throw fail(`compressed geometry is not supported: ${compressed.join(', ')}`);
  }
  for (const buffer of json.buffers || []) {
    if (buffer.uri !== undefined) {
      throw fail('external buffer URIs are not supported (embed everything in the .glb)');
    }
  }
  for (const image of json.images || []) {
    if (image.uri !== undefined) {
      throw fail('external image URIs are not supported (embed textures as buffer views)');
    }
  }
}

function viewBytes(json, bin, index) {
  const bv = json.bufferViews[index];
  if (!bv || (bv.buffer || 0) !== 0) {
    throw fail(`bad bufferView ${index}`);
  }
  const start = bv.byteOffset || 0;
  if (start + bv.byteLength > bin.byteLength) {
    throw fail(`bufferView ${index} lies outside the BIN chunk`);
  }
  return { bytes: bin.subarray(start, start + bv.byteLength), stride: bv.byteStride || 0 };
}

// Returns a tightly packed typed array (copied, so alignment never matters).
function readAccessor(json, bin, index) {
  const acc = json.accessors[index];
  if (!acc) {
    throw fail(`missing accessor ${index}`);
  }
  if (acc.sparse) {
    throw fail('sparse accessors are not supported');
  }
  const Type = COMPONENT[acc.componentType];
  const size = TYPE_SIZE[acc.type];
  if (!Type || !size) {
    throw fail(`accessor ${index} has an unsupported type`);
  }
  const out = new Type(acc.count * size);
  if (acc.bufferView === undefined) {
    return { array: out, size, normalized: !!acc.normalized };
  }
  const { bytes, stride } = viewBytes(json, bin, acc.bufferView);
  const elemBytes = Type.BYTES_PER_ELEMENT;
  const itemBytes = elemBytes * size;
  const step = stride || itemBytes;
  const base = acc.byteOffset || 0;
  if (base + step * (acc.count - 1) + itemBytes > bytes.byteLength) {
    throw fail(`accessor ${index} overruns its bufferView`);
  }
  const scratch = new Uint8Array(out.buffer);
  if (step === itemBytes) {
    scratch.set(bytes.subarray(base, base + itemBytes * acc.count));
  } else {
    for (let i = 0; i < acc.count; i++) {
      scratch.set(bytes.subarray(base + i * step, base + i * step + itemBytes), i * itemBytes);
    }
  }
  return { array: out, size, normalized: !!acc.normalized };
}

function toTriangleList(mode, index, count) {
  const at = (i) => (index ? index[i] : i);
  const tris = [];
  if (mode === MODE_STRIP) {
    for (let i = 0; i + 2 < count; i++) {
      if (i % 2 === 0) tris.push(at(i), at(i + 1), at(i + 2));
      else tris.push(at(i + 1), at(i), at(i + 2));
    }
  } else if (mode === MODE_FAN) {
    for (let i = 1; i + 1 < count; i++) {
      tris.push(at(0), at(i), at(i + 1));
    }
  }
  return tris;
}

async function decodeImage(json, bin, imageIndex, signal) {
  const image = json.images[imageIndex];
  if (image.bufferView === undefined) {
    throw fail(`image ${imageIndex} has no bufferView`);
  }
  const { bytes } = viewBytes(json, bin, image.bufferView);
  const mime = image.mimeType || (bytes[0] === 0x89 ? 'image/png' : 'image/jpeg');
  if (mime !== 'image/png' && mime !== 'image/jpeg') {
    throw fail(`image ${imageIndex}: unsupported mime type ${mime}`);
  }
  const blob = new Blob([bytes.slice()], { type: mime });
  checkAbort(signal);
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function wrapMode(THREE, mode) {
  if (mode === 33071) return THREE.ClampToEdgeWrapping;
  if (mode === 33648) return THREE.MirroredRepeatWrapping;
  return THREE.RepeatWrapping;
}

function filterMode(THREE, mode, fallback) {
  switch (mode) {
    case 9728: return THREE.NearestFilter;
    case 9729: return THREE.LinearFilter;
    case 9984: return THREE.NearestMipmapNearestFilter;
    case 9985: return THREE.LinearMipmapNearestFilter;
    case 9986: return THREE.NearestMipmapLinearFilter;
    case 9987: return THREE.LinearMipmapLinearFilter;
    default: return fallback;
  }
}

export function disposeGlb(root) {
  if (!root) return;
  const materials = new Set();
  root.traverse((obj) => {
    if (obj.isMesh) {
      obj.geometry && obj.geometry.dispose();
      (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m && materials.add(m));
    }
  });
  const textures = new Set();
  for (const m of materials) {
    for (const key of ['map', 'metalnessMap', 'roughnessMap', 'normalMap', 'emissiveMap']) {
      if (m[key]) textures.add(m[key]);
    }
    m.dispose();
  }
  for (const t of textures) {
    if (typeof ImageBitmap !== 'undefined' && t.image instanceof ImageBitmap) t.image.close();
    t.dispose();
  }
}

export async function loadGlb(url, THREE, { signal, legacyColors = false } = {}) {
  if (!THREE || !THREE.BufferGeometry) {
    throw fail('three.js is not available');
  }
  checkAbort(signal);
  const buffer = await readBytes(url, signal);
  checkAbort(signal);
  const { json, bin } = parseContainer(buffer);
  checkExtensions(json);

  const nodesDef = json.nodes || [];
  const sceneDef = (json.scenes || [])[json.scene || 0];
  if (!sceneDef) {
    throw fail('no default scene');
  }

  // Canonical-name bookkeeping before building anything.
  const nameCount = new Map();
  for (const n of nodesDef) {
    if (typeof n.name === 'string') nameCount.set(n.name, (nameCount.get(n.name) || 0) + 1);
  }
  const missing = REQUIRED_NODE_NAMES.filter((n) => !nameCount.has(n));
  const duplicates = [...nameCount].filter(([, c]) => c > 1).map(([n]) => n);
  if (missing.length) {
    throw fail(`missing canonical nodes: ${missing.join(', ')}`);
  }
  const dupRequired = duplicates.filter((n) => REQUIRED.has(n));
  if (dupRequired.length) {
    throw fail(`duplicated canonical nodes: ${dupRequired.join(', ')}`);
  }

  // Textures (decoded once, shared).
  const textureCache = new Map();
  const getTexture = async (info, srgb) => {
    if (!info || json.textures === undefined) return null;
    const key = `${info.index}:${srgb ? 's' : 'l'}`;
    if (!textureCache.has(key)) {
      const texDef = json.textures[info.index];
      if (!texDef || texDef.source === undefined) {
        throw fail(`texture ${info.index} has no embedded source`);
      }
      textureCache.set(key, (async () => {
        const image = await decodeImage(json, bin, texDef.source, signal);
        const tex = new THREE.Texture(image);
        const sampler = (json.samplers || [])[texDef.sampler] || {};
        tex.flipY = false;
        tex.wrapS = wrapMode(THREE, sampler.wrapS);
        tex.wrapT = wrapMode(THREE, sampler.wrapT);
        tex.magFilter = filterMode(THREE, sampler.magFilter, THREE.LinearFilter);
        tex.minFilter = filterMode(THREE, sampler.minFilter, THREE.LinearMipmapLinearFilter);
        if (srgb && THREE.sRGBEncoding !== undefined) tex.encoding = THREE.sRGBEncoding;
        tex.needsUpdate = true;
        return tex;
      })());
    }
    return textureCache.get(key);
  };

  const factorColor = (rgb) => {
    const c = new THREE.Color(rgb[0], rgb[1], rgb[2]);
    if (legacyColors) c.convertLinearToSRGB();
    return c;
  };

  // One template material per glTF material; cloned per canonical subtree on demand.
  const templates = [];
  for (const def of json.materials || []) {
    const pbr = def.pbrMetallicRoughness || {};
    const base = pbr.baseColorFactor || [1, 1, 1, 1];
    const params = {
      name: def.name || '',
      color: factorColor(base),
      opacity: base[3],
      metalness: pbr.metallicFactor !== undefined ? pbr.metallicFactor : 1,
      roughness: pbr.roughnessFactor !== undefined ? pbr.roughnessFactor : 1,
      side: def.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      emissive: factorColor(def.emissiveFactor || [0, 0, 0]),
    };
    if (def.alphaMode === 'BLEND') {
      params.transparent = true;
      params.depthWrite = false;
    } else if (def.alphaMode === 'MASK') {
      params.alphaTest = def.alphaCutoff !== undefined ? def.alphaCutoff : 0.5;
    }
    const [map, mr, normal, emissive] = await Promise.all([
      getTexture(pbr.baseColorTexture, true),
      getTexture(pbr.metallicRoughnessTexture, false),
      getTexture(def.normalTexture, false),
      getTexture(def.emissiveTexture, true),
    ]);
    checkAbort(signal);
    if (map) params.map = map;
    if (mr) {
      params.metalnessMap = mr;
      params.roughnessMap = mr;
    }
    if (normal) {
      params.normalMap = normal;
      const s = def.normalTexture.scale !== undefined ? def.normalTexture.scale : 1;
      // No TANGENT attribute: three derives tangents in screen space, which flips glTF's green channel.
      params.normalScale = new THREE.Vector2(s, -s);
    }
    if (emissive) params.emissiveMap = emissive;
    templates.push(params);
  }
  const fallbackTemplate = { name: 'glb-default', color: new THREE.Color(0xcccccc), metalness: 0, roughness: 1 };
  const materialCache = new Map();
  const materialFor = (index, owner, vertexColors) => {
    const key = `${index === undefined ? -1 : index}|${owner || ''}|${vertexColors ? 1 : 0}`;
    if (!materialCache.has(key)) {
      const params = index === undefined ? fallbackTemplate : templates[index];
      if (!params) throw fail(`missing material ${index}`);
      const material = new THREE.MeshStandardMaterial({ ...params,
        color: params.color.clone(), emissive: params.emissive ? params.emissive.clone() : undefined });
      if (vertexColors) material.vertexColors = true;
      materialCache.set(key, material);
    }
    return materialCache.get(key);
  };

  // Geometry per (mesh, primitive), shared between instances.
  const geometryCache = new Map();
  const triangleCache = new Map();
  const geometryFor = (meshIndex, primIndex, prim) => {
    const key = `${meshIndex}:${primIndex}`;
    if (geometryCache.has(key)) return geometryCache.get(key);
    const mode = prim.mode === undefined ? MODE_TRIANGLES : prim.mode;
    if (mode !== MODE_TRIANGLES && mode !== MODE_STRIP && mode !== MODE_FAN) {
      geometryCache.set(key, null);
      return null;
    }
    if (prim.extensions && Object.keys(prim.extensions).length) {
      throw fail(`primitive extensions are not supported: ${Object.keys(prim.extensions).join(', ')}`);
    }
    const attrs = prim.attributes || {};
    if (attrs.POSITION === undefined) throw fail(`mesh ${meshIndex} primitive ${primIndex} has no POSITION`);
    const geometry = new THREE.BufferGeometry();
    const pos = readAccessor(json, bin, attrs.POSITION);
    geometry.setAttribute('position', new THREE.BufferAttribute(pos.array, 3));
    if (attrs.NORMAL !== undefined) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(readAccessor(json, bin, attrs.NORMAL).array, 3));
    }
    if (attrs.TEXCOORD_0 !== undefined) {
      const uv = readAccessor(json, bin, attrs.TEXCOORD_0);
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv.array, 2, uv.normalized));
    }
    if (attrs.COLOR_0 !== undefined) {
      const col = readAccessor(json, bin, attrs.COLOR_0);
      geometry.setAttribute('color', new THREE.BufferAttribute(col.array, col.size, col.normalized));
    }
    const vertexCount = pos.array.length / 3;
    let index = prim.indices !== undefined ? readAccessor(json, bin, prim.indices).array : null;
    if (index) {
      for (let i = 0; i < index.length; i++) {
        if (index[i] >= vertexCount) throw fail(`mesh ${meshIndex} primitive ${primIndex}: index out of range`);
      }
    }
    if (mode !== MODE_TRIANGLES) {
      const list = toTriangleList(mode, index, index ? index.length : vertexCount);
      index = vertexCount > 65535 ? new Uint32Array(list) : new Uint16Array(list);
    } else if (index instanceof Uint8Array) {
      index = new Uint16Array(index);
    }
    if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
    if (attrs.NORMAL === undefined) geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const tris = Math.floor((index ? index.length : vertexCount) / 3);
    geometryCache.set(key, geometry);
    triangleCache.set(key, tris);
    return geometry;
  };

  const nodes = new Map();
  let triangles = 0;
  const visiting = new Set();

  const buildNode = (index, owner) => {
    const def = nodesDef[index];
    if (!def) throw fail(`missing node ${index}`);
    if (visiting.has(index)) throw fail(`node ${index} is part of a cycle`);
    visiting.add(index);
    const name = typeof def.name === 'string' ? def.name : '';
    const obj = new THREE.Group();
    obj.name = name;
    const canonical = REQUIRED.has(name);
    const subtreeOwner = canonical ? name : owner;
    obj.userData.glbNode = subtreeOwner || null;
    if (def.extras) obj.userData.extras = def.extras;
    if (def.matrix) {
      new THREE.Matrix4().fromArray(def.matrix).decompose(obj.position, obj.quaternion, obj.scale);
    } else {
      if (def.translation) obj.position.fromArray(def.translation);
      if (def.rotation) obj.quaternion.fromArray(def.rotation);
      if (def.scale) obj.scale.fromArray(def.scale);
    }
    if (name && !nodes.has(name)) nodes.set(name, obj);
    if (def.mesh !== undefined) {
      const meshDef = (json.meshes || [])[def.mesh];
      if (!meshDef) throw fail(`missing mesh ${def.mesh}`);
      meshDef.primitives.forEach((prim, k) => {
        const geometry = geometryFor(def.mesh, k, prim);
        if (!geometry) return;
        triangles += triangleCache.get(`${def.mesh}:${k}`);
        const material = materialFor(prim.material, subtreeOwner, prim.attributes && prim.attributes.COLOR_0 !== undefined);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `${name}:primitive${k}`;
        mesh.userData.glbNode = subtreeOwner || null;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        obj.add(mesh);
      });
    }
    for (const child of def.children || []) {
      obj.add(buildNode(child, subtreeOwner));
    }
    visiting.delete(index);
    return obj;
  };

  const root = new THREE.Group();
  root.name = sceneDef.name || 'glb-scene';
  try {
    for (const index of sceneDef.nodes || []) {
      root.add(buildNode(index, null));
    }
    const unreachable = REQUIRED_NODE_NAMES.filter((n) => !nodes.has(n));
    if (unreachable.length) {
      throw fail(`canonical nodes not in the default scene: ${unreachable.join(', ')}`);
    }
    checkAbort(signal);
  } catch (error) {
    disposeGlb(root);
    throw error;
  }
  root.updateMatrixWorld(true);
  return { root, nodes, missing: [], duplicates, triangles, bytes: buffer.byteLength };
}
