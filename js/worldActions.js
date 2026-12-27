import * as THREE from 'https://esm.sh/three@0.170.0';
import { evalIslandElevation, evalEarthCurvatureY, ISLAND_CENTER, TOWN_CENTER } from './islandSurface.js?v=30';
import { AVE_X, CROSS_Z, HERO_X, HERO_Z, ENTRY_X } from './modernCity.js?v=30';

const STORAGE_KEY = 'jelly_ai_world_v1';

export const WORLD_ZONES = {
  'Hero Courtyard': { x: HERO_X, z: -13.2 },
  'West Parking': { x: -2.2, z: -13.8 },
  'Western Village': { x: TOWN_CENTER.x, z: TOWN_CENTER.y + 1.2 },
  'Sandy Coastline': { x: -10.5, z: 10.5 },
  '4-Lane Boulevard': { x: AVE_X - 2.6, z: -13.5 },
  'Eastern Meadow': { x: 14.5, z: -6.5 },
  'Northern Bluff': { x: -3.5, z: -22.5 },
};

// Dedicated land-use zoning slots so buildings appear in logical districts
export const ZONE_SLOTS = {
  farm_plot: [
    { x: 14.2, z: -5.8 },
    { x: 16.5, z: -5.8 },
    { x: 14.2, z: -3.6 },
  ],
  home: [
    { x: -14.2, z: -5.2 },
    { x: -9.0, z: -11.8 },
    { x: -13.6, z: -12.0 },
    { x: -6.8, z: -11.6 },
    { x: -16.2, z: -8.5 },
  ],
  shop: [
    { x: -7.6, z: -10.4 },
    { x: 1.0, z: -9.4 },
    { x: 7.9, z: -9.2 },
  ],
  factory: [
    { x: 15.2, z: -14.4 },
    { x: 15.2, z: -17.8 },
  ],
};

/**
 * Safe, persistent World Modification API allowing autonomous AI citizens to
 * build, recolor, move, remove, and inspect 3D structures/nature/props.
 */
export function createWorldActions(scene, { setTimeOfDay, villageTargets = [] } = {}) {
  const aiGroup = new THREE.Group();
  aiGroup.name = 'AI_Civilization_Developments';
  scene.add(aiGroup);

  const items = new Map();
  let nextSeq = 1;

  const sharedMats = {
    wood: new THREE.MeshStandardMaterial({ color: '#8b5a34', roughness: 0.84 }),
    stone: new THREE.MeshStandardMaterial({ color: '#9aa0a8', roughness: 0.86 }),
    plaster: new THREE.MeshStandardMaterial({ color: '#f7edd4', roughness: 0.85 }),
    darkSlate: new THREE.MeshStandardMaterial({ color: '#2b3342', roughness: 0.68, metalness: 0.22 }),
    iron: new THREE.MeshStandardMaterial({ color: '#2e343d', roughness: 0.52, metalness: 0.55 }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#3b6c94', roughness: 0.14, metalness: 0.22 }),
    lampGlow: new THREE.MeshStandardMaterial({
      color: '#ffeec2',
      emissive: '#ffbe55',
      emissiveIntensity: 1.4,
      roughness: 0.2,
    }),
    foliageDark: new THREE.MeshStandardMaterial({ color: '#265c17', roughness: 0.80 }),
    foliageBright: new THREE.MeshStandardMaterial({ color: '#58a82e', roughness: 0.74 }),
    birchBark: new THREE.MeshStandardMaterial({ color: '#e6dfd1', roughness: 0.85 }),
    water: new THREE.MeshStandardMaterial({ color: '#4dc9e0', roughness: 0.16 }),
  };

  function isBlockedBuildSpot(wx, wz) {
    const elev = evalIslandElevation(wx, wz);
    if (elev < 0.28) return true; // Keep off deep water / wet surf
    // Keep clear of Hero Civic Building & Grand Lobby
    if (wx > 0.6 && wx < 8.7 && wz > -19.2 && wz < -14.8) return true;
    // Keep clear of main asphalt roads & West Parking
    if (Math.abs(wx - AVE_X) < 2.25 && wz > -24.5 && wz < -2.0) return true;
    if (Math.abs(wz - CROSS_Z) < 1.65 && wx > -4.5 && wx < 17.5) return true;
    if (Math.abs(wx - ENTRY_X) < 1.85 && wz > -11.5 && wz < -2.5) return true;
    if (wx > -4.6 && wx < 0.1 && wz > -17.1 && wz < -10.5) return true;
    return false;
  }

  function findNearestSafeSpot(x, z) {
    let tx = THREE.MathUtils.clamp(Number(x) || 0, -24, 24);
    let tz = THREE.MathUtils.clamp(Number(z) || -10, -28, 16);
    if (!isBlockedBuildSpot(tx, tz)) return { x: tx, z: tz };
    for (let r = 1.2; r <= 8.0; r += 1.2) {
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const cx = tx + Math.cos(ang) * r;
        const cz = tz + Math.sin(ang) * r;
        if (!isBlockedBuildSpot(cx, cz)) return { x: cx, z: cz };
      }
    }
    return { x: 13.8, z: -5.5 };
  }

  function groundY(wx, wz) {
    return evalEarthCurvatureY(wx, wz) + evalIslandElevation(wx, wz);
  }

  function buildMeshForSpec(spec) {
    const group = new THREE.Group();
    const gy = groundY(spec.x, spec.z);
    group.position.set(spec.x, gy, spec.z);
    group.rotation.y = spec.rotation || 0;
    const sc = THREE.MathUtils.clamp(spec.scale || 1, 0.65, 1.6);
    group.scale.setScalar(sc);

    const customMats = [];
    const customGeoms = [];
    const trackGeom = (g) => {
      customGeoms.push(g);
      return g;
    };
    const makeTintMat = (hex, opts = {}) => {
      const m = new THREE.MeshStandardMaterial({ color: hex || '#d96b43', roughness: 0.72, ...opts });
      customMats.push(m);
      return m;
    };

    let primaryMat = null;

    switch (spec.kind) {
      case 'farm_plot': {
        const soilMat = makeTintMat('#5c3d24', { roughness: 0.96 });
        const cropMat = makeTintMat(spec.color || '#7db82e', { roughness: 0.78 });
        const border = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.75, 0.08, 1.35)), sharedMats.wood);
        border.position.y = 0.04;
        border.receiveShadow = true;
        const soil = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.58, 0.09, 1.18)), soilMat);
        soil.position.y = 0.045;
        soil.receiveShadow = true;
        group.add(border, soil);
        for (let r = -1; r <= 1; r++) {
          for (let c = -2; c <= 2; c++) {
            const stalk = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.03, 0.045, 0.28, 5)), cropMat);
            stalk.position.set(c * 0.28, 0.20, r * 0.34);
            group.add(stalk);
          }
        }
        primaryMat = cropMat;
        break;
      }

      case 'home': {
        const lvl = Math.max(1, Math.min(3, spec.level || 1));
        primaryMat = makeTintMat(spec.color || (lvl === 3 ? '#2563eb' : lvl === 2 ? '#d97706' : '#cc5239'));
        const bodyH = lvl >= 3 ? 0.92 : 0.62;
        const body = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.98, bodyH, 0.80)), sharedMats.plaster);
        body.position.y = bodyH * 0.5;
        body.castShadow = true;
        body.receiveShadow = true;
        const roofG = trackGeom(new THREE.ConeGeometry(0.80, 0.54, 4));
        roofG.rotateY(Math.PI / 4);
        roofG.scale(1.12, 1.0, 0.94);
        const roof = new THREE.Mesh(roofG, primaryMat);
        roof.position.y = bodyH + 0.25;
        roof.castShadow = true;
        const door = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.22, 0.36, 0.04)), sharedMats.wood);
        door.position.set(0, 0.18, 0.41);
        group.add(body, roof, door);
        if (lvl >= 2) {
          // Modified Level 2: Front porch awning, glowing lantern & chimney
          const porch = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.92, 0.06, 0.32)), sharedMats.wood);
          porch.position.set(0, 0.42, 0.54);
          const lantern = new THREE.Mesh(trackGeom(new THREE.SphereGeometry(0.05, 8, 6)), sharedMats.lampGlow);
          lantern.position.set(0.32, 0.34, 0.46);
          const chimney = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.16, 0.38, 0.16)), sharedMats.stone);
          chimney.position.set(0.28, bodyH + 0.28, -0.16);
          group.add(porch, lantern, chimney);
        }
        if (lvl >= 3) {
          // Modified Level 3: Family home balcony + glowing upper windows + garden flower box
          const balcony = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.84, 0.06, 0.22)), sharedMats.stone);
          balcony.position.set(0, 0.56, 0.48);
          const winL = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.18, 0.18, 0.04)), sharedMats.lampGlow);
          winL.position.set(-0.24, 0.72, 0.41);
          const winR = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.18, 0.18, 0.04)), sharedMats.lampGlow);
          winR.position.set(0.24, 0.72, 0.41);
          const box = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.60, 0.10, 0.14)), sharedMats.foliageBright);
          box.position.set(0, 0.08, 0.52);
          group.add(balcony, winL, winR, box);
        }
        break;
      }

      case 'shop': {
        primaryMat = makeTintMat(spec.color || '#e04f3e');
        const base = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.18, 0.72, 0.88)), sharedMats.plaster);
        base.position.y = 0.36;
        base.castShadow = true;
        base.receiveShadow = true;
        const awning = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.26, 0.08, 0.42)), primaryMat);
        awning.position.set(0, 0.62, 0.54);
        awning.rotation.x = 0.28;
        const counter = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.96, 0.22, 0.22)), sharedMats.wood);
        counter.position.set(0, 0.11, 0.52);
        const crate = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.22, 0.18, 0.20)), sharedMats.foliageBright);
        crate.position.set(-0.28, 0.28, 0.52);
        const sign = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.84, 0.18, 0.06)), sharedMats.lampGlow);
        sign.position.set(0, 0.82, 0.45);
        group.add(base, awning, counter, crate, sign);
        break;
      }

      case 'factory': {
        primaryMat = makeTintMat(spec.color || '#475569', { roughness: 0.68, metalness: 0.22 });
        const hall = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.75, 0.96, 1.25)), primaryMat);
        hall.position.y = 0.48;
        hall.castShadow = true;
        hall.receiveShadow = true;
        const stack = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.11, 0.16, 1.55, 10)), sharedMats.stone);
        stack.position.set(0.55, 1.15, -0.32);
        stack.castShadow = true;
        const winStrip = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.45, 0.18, 0.05)), sharedMats.lampGlow);
        winStrip.position.set(0, 0.56, 0.63);
        const crate = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.32, 0.26, 0.30)), sharedMats.wood);
        crate.position.set(-0.55, 0.13, 0.78);
        group.add(hall, stack, winStrip, crate);
        break;
      }

      case 'cottage': {
        primaryMat = makeTintMat(spec.color || '#cc5239');
        const body = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.94, 0.62, 0.76)), sharedMats.plaster);
        body.position.y = 0.30;
        body.castShadow = true;
        body.receiveShadow = true;

        const roofG = trackGeom(new THREE.ConeGeometry(0.76, 0.56, 4));
        roofG.rotateY(Math.PI / 4);
        roofG.scale(1.12, 1.0, 0.92);
        const roof = new THREE.Mesh(roofG, primaryMat);
        roof.position.y = 0.84;
        roof.castShadow = true;

        const door = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.20, 0.34, 0.04)), sharedMats.wood);
        door.position.set(0, 0.17, 0.39);
        const chimney = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.16, 0.34, 0.16)), sharedMats.wood);
        chimney.position.set(0.24, 0.88, -0.14);
        group.add(body, roof, door, chimney);
        break;
      }

      case 'tower': {
        const h = THREE.MathUtils.clamp(spec.height || 3.4, 1.8, 5.5);
        primaryMat = makeTintMat(spec.color || '#38e8ff', {
          emissive: spec.color || '#38e8ff',
          emissiveIntensity: 0.7,
          roughness: 0.3,
        });
        const core = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.15, h, 1.15)), sharedMats.darkSlate);
        core.position.y = h * 0.5;
        core.castShadow = true;
        core.receiveShadow = true;
        const glass = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.19, h * 0.84, 1.19)), sharedMats.glass);
        glass.position.y = h * 0.5;
        const neon = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(1.24, 0.09, 1.24)), primaryMat);
        neon.position.y = h - 0.10;
        group.add(core, glass, neon);
        break;
      }

      case 'bench': {
        primaryMat = makeTintMat(spec.color || '#9c663b');
        const seat = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.70, 0.05, 0.24)), primaryMat);
        seat.position.y = 0.22;
        seat.castShadow = true;
        const back = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.70, 0.20, 0.04)), primaryMat);
        back.position.set(0, 0.34, -0.10);
        back.rotation.x = -0.14;
        for (const lx of [-0.28, 0.28]) {
          const leg = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.05, 0.22, 0.22)), sharedMats.iron);
          leg.position.set(lx, 0.11, 0);
          group.add(leg);
        }
        group.add(seat, back);
        break;
      }

      case 'streetlamp': {
        const pole = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.025, 0.036, 1.35, 8)), sharedMats.iron);
        pole.position.y = 0.675;
        pole.castShadow = true;
        const arm = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.28, 0.03, 0.03)), sharedMats.iron);
        arm.position.set(0.12, 1.33, 0);
        const bulb = new THREE.Mesh(trackGeom(new THREE.SphereGeometry(0.075, 10, 8)), sharedMats.lampGlow);
        bulb.position.set(0.24, 1.28, 0);
        group.add(pole, arm, bulb);
        break;
      }

      case 'market_stall': {
        primaryMat = makeTintMat(spec.color || '#e0533c');
        const counter = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.82, 0.26, 0.44)), sharedMats.wood);
        counter.position.y = 0.13;
        counter.castShadow = true;
        const roof = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.92, 0.06, 0.58)), primaryMat);
        roof.position.y = 0.56;
        roof.rotation.x = 0.14;
        roof.castShadow = true;
        for (const px of [-0.36, 0.36]) {
          const p = new THREE.Mesh(trackGeom(new THREE.BoxGeometry(0.05, 0.56, 0.05)), sharedMats.wood);
          p.position.set(px, 0.28, -0.19);
          group.add(p);
        }
        group.add(counter, roof);
        break;
      }

      case 'gazebo': {
        primaryMat = makeTintMat(spec.color || '#d97b48');
        const deck = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.75, 0.80, 0.10, 8)), sharedMats.stone);
        deck.position.y = 0.05;
        deck.receiveShadow = true;
        const roof = new THREE.Mesh(trackGeom(new THREE.ConeGeometry(0.88, 0.48, 8)), primaryMat);
        roof.position.y = 0.96;
        roof.castShadow = true;
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
          const post = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.03, 0.035, 0.72, 6)), sharedMats.wood);
          post.position.set(Math.cos(a) * 0.62, 0.41, Math.sin(a) * 0.62);
          post.castShadow = true;
          group.add(post);
        }
        group.add(deck, roof);
        break;
      }

      case 'oak_tree':
      case 'birch_tree': {
        const isBirch = spec.kind === 'birch_tree';
        const trunkMat = isBirch ? sharedMats.birchBark : sharedMats.wood;
        const h = isBirch ? 0.92 : 0.66;
        const trunk = new THREE.Mesh(
          trackGeom(new THREE.CylinderGeometry(isBirch ? 0.045 : 0.075, isBirch ? 0.075 : 0.13, h, 8)),
          trunkMat
        );
        trunk.position.y = h * 0.5;
        trunk.castShadow = true;
        group.add(trunk);

        primaryMat = makeTintMat(spec.color || (isBirch ? '#64b835' : '#458f24'));
        const puffs = isBirch
          ? [
              [0, 1.15, 0, 0.26],
              [-0.14, 0.94, 0.08, 0.21],
              [0.14, 0.96, -0.06, 0.21],
            ]
          : [
              [0, 0.88, 0, 0.34],
              [-0.22, 0.72, 0.10, 0.26],
              [0.22, 0.74, -0.10, 0.26],
              [0.05, 0.74, 0.22, 0.24],
            ];
        for (const [cx, cy, cz, cr] of puffs) {
          const leaf = new THREE.Mesh(trackGeom(new THREE.IcosahedronGeometry(cr, 2)), primaryMat);
          leaf.position.set(cx, cy, cz);
          leaf.castShadow = true;
          leaf.receiveShadow = true;
          group.add(leaf);
        }
        break;
      }

      case 'flower_patch': {
        primaryMat = makeTintMat(spec.color || '#ff5d8f');
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const r = 0.12 + (i % 2) * 0.10;
          const stem = new THREE.Mesh(trackGeom(new THREE.CylinderGeometry(0.01, 0.012, 0.14, 5)), sharedMats.foliageDark);
          stem.position.set(Math.cos(a) * r, 0.07, Math.sin(a) * r);
          const head = new THREE.Mesh(trackGeom(new THREE.SphereGeometry(0.042, 7, 5)), primaryMat);
          head.position.set(Math.cos(a) * r, 0.15, Math.sin(a) * r);
          group.add(stem, head);
        }
        break;
      }

      case 'custom': {
        const partsList = Array.isArray(spec.parts) && spec.parts.length > 0
          ? spec.parts.slice(0, 10)
          : [
              { shape: 'cylinder', x: 0, y: 0.25, z: 0, sx: 0.65, sy: 0.5, sz: 0.65, color: spec.color || '#64748b' },
              { shape: 'torus', x: 0, y: 0.72, z: 0, sx: 0.45, sy: 0.45, sz: 0.45, color: '#38e8ff', glowing: true },
              { shape: 'sphere', x: 0, y: 0.72, z: 0, sx: 0.18, sy: 0.18, sz: 0.18, color: '#fde047', glowing: true },
            ];
        for (const p of partsList) {
          let g;
          switch (p.shape) {
            case 'cylinder':
              g = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
              break;
            case 'cone':
              g = new THREE.ConeGeometry(0.55, 1, 14);
              break;
            case 'sphere':
              g = new THREE.SphereGeometry(0.5, 14, 10);
              break;
            case 'torus':
              g = new THREE.TorusGeometry(0.45, 0.14, 10, 20);
              break;
            case 'box':
            default:
              g = new THREE.BoxGeometry(1, 1, 1);
              break;
          }
          trackGeom(g);
          const col = p.color || spec.color || '#38bdf8';
          const mat = makeTintMat(col, p.glowing ? { emissive: col, emissiveIntensity: 0.85, roughness: 0.28 } : { roughness: 0.48, metalness: 0.18 });
          if (!primaryMat) primaryMat = mat;
          const m = new THREE.Mesh(g, mat);
          m.position.set(
            THREE.MathUtils.clamp(Number(p.x) || 0, -1.8, 1.8),
            THREE.MathUtils.clamp(Number(p.y) ?? 0.4, 0.05, 4.5),
            THREE.MathUtils.clamp(Number(p.z) || 0, -1.8, 1.8)
          );
          m.scale.set(
            THREE.MathUtils.clamp(Number(p.sx) || 0.4, 0.05, 2.5),
            THREE.MathUtils.clamp(Number(p.sy) || 0.4, 0.05, 3.0),
            THREE.MathUtils.clamp(Number(p.sz) || 0.4, 0.05, 2.5)
          );
          m.rotation.set(Number(p.rx) || 0, Number(p.ry) || 0, Number(p.rz) || 0);
          m.castShadow = true;
          m.receiveShadow = true;
          group.add(m);
        }
        break;
      }

      case 'boulder':
      default: {
        primaryMat = makeTintMat(spec.color || '#8c929c');
        const rock = new THREE.Mesh(trackGeom(new THREE.DodecahedronGeometry(0.28, 1)), primaryMat);
        rock.scale.set(1.25, 0.78, 1.05);
        rock.position.y = 0.14;
        rock.castShadow = true;
        rock.receiveShadow = true;
        group.add(rock);
        break;
      }
    }

    aiGroup.add(group);
    return { id: spec.id, spec, group, primaryMat, customMats, customGeoms };
  }

  function saveToStorage() {
    try {
      const payload = Array.from(items.values()).map((e) => e.spec);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  function createItem(rawSpec, persist = true) {
    const safePos = findNearestSafeSpot(rawSpec.x, rawSpec.z);
    const id = rawSpec.id || `ai_${nextSeq++}`;
    const spec = {
      id,
      kind: rawSpec.kind || 'bench',
      level: rawSpec.level ? Number(rawSpec.level) : undefined,
      title: rawSpec.title || undefined,
      parts: Array.isArray(rawSpec.parts) ? rawSpec.parts.slice(0, 10) : undefined,
      x: Number(safePos.x.toFixed(2)),
      z: Number(safePos.z.toFixed(2)),
      rotation: Number((rawSpec.rotation || 0).toFixed(2)),
      scale: Number((rawSpec.scale || 1).toFixed(2)),
      height: rawSpec.height ? Number(rawSpec.height) : undefined,
      color: rawSpec.color || undefined,
      author: rawSpec.author || 'Citizen',
    };
    const entry = buildMeshForSpec(spec);
    items.set(id, entry);
    if (persist) saveToStorage();
    return {
      ok: true,
      id,
      kind: spec.kind,
      x: spec.x,
      z: spec.z,
      message: `Built ${spec.title || spec.kind} (${id}) at (${spec.x}, ${spec.z}).`,
    };
  }

  function removeItem(id) {
    const entry = items.get(id);
    if (!entry) return { ok: false, message: `Object "${id}" not found.` };
    aiGroup.remove(entry.group);
    entry.customGeoms.forEach((g) => g.dispose());
    entry.customMats.forEach((m) => m.dispose());
    items.delete(id);
    saveToStorage();
    return { ok: true, message: `Removed ${entry.spec.kind} (${id}).` };
  }

  function recolorItem(id, hexColor) {
    const entry = items.get(id);
    if (entry && entry.primaryMat) {
      entry.primaryMat.color.set(hexColor);
      if (entry.primaryMat.emissive && entry.spec.kind === 'tower') {
        entry.primaryMat.emissive.set(hexColor);
      }
      entry.spec.color = hexColor;
      saveToStorage();
      return { ok: true, message: `Recolored ${id} to ${hexColor}.` };
    }
    // Also allow recoloring existing village cottage roofs
    const idx = parseInt(String(id).replace('village_', ''), 10);
    if (!Number.isNaN(idx) && villageTargets[idx]) {
      villageTargets[idx].traverse((c) => {
        if (c.isMesh && c.material && c.material.color) {
          c.material.color.set(hexColor);
        }
      });
      return { ok: true, message: `Recolored village landmark ${id} to ${hexColor}.` };
    }
    return { ok: false, message: `Could not recolor "${id}".` };
  }

  function moveItem(id, x, z) {
    const entry = items.get(id);
    if (!entry) return { ok: false, message: `Object "${id}" not found.` };
    const safe = findNearestSafeSpot(x, z);
    entry.spec.x = Number(safe.x.toFixed(2));
    entry.spec.z = Number(safe.z.toFixed(2));
    entry.group.position.set(entry.spec.x, groundY(entry.spec.x, entry.spec.z), entry.spec.z);
    saveToStorage();
    return { ok: true, message: `Moved ${id} to (${entry.spec.x}, ${entry.spec.z}).` };
  }

  function findFreeZoneSlot(kind) {
    const slots = ZONE_SLOTS[kind];
    if (!slots) return null;
    for (const slot of slots) {
      let occupied = false;
      for (const entry of items.values()) {
        if (Math.hypot(entry.spec.x - slot.x, entry.spec.z - slot.z) < 1.25) {
          occupied = true;
          break;
        }
      }
      if (!occupied) return { x: slot.x, z: slot.z };
    }
    return null;
  }

  function upgradeHome(id, newColor = null) {
    const entry = items.get(id);
    if (!entry || entry.spec.kind !== 'home') return { ok: false, message: `Home "${id}" not found.` };
    const nextLvl = Math.min(3, (entry.spec.level || 1) + 1);
    if (nextLvl === (entry.spec.level || 1)) return { ok: false, message: `Home ${id} is already Level 3.` };
    const updatedSpec = {
      ...entry.spec,
      level: nextLvl,
      color: newColor || (nextLvl === 3 ? '#2563eb' : '#d97706'),
    };
    aiGroup.remove(entry.group);
    entry.customGeoms.forEach((g) => g.dispose());
    entry.customMats.forEach((m) => m.dispose());
    const rebuilt = buildMeshForSpec(updatedSpec);
    items.set(id, rebuilt);
    saveToStorage();
    return {
      ok: true,
      id,
      level: nextLvl,
      x: updatedSpec.x,
      z: updatedSpec.z,
      message: `Upgraded home ${id} to Level ${nextLvl}!`,
    };
  }

  function getCivilizationSummary() {
    const counts = { farm_plot: 0, home: 0, shop: 0, factory: 0, total: items.size };
    const byKind = { farm_plot: [], home: [], shop: [], factory: [] };
    for (const e of items.values()) {
      if (counts[e.spec.kind] !== undefined) {
        counts[e.spec.kind]++;
        byKind[e.spec.kind].push(e.spec);
      }
    }
    return { counts, byKind };
  }

  function listObjects() {
    const list = Array.from(items.values()).map((e) => ({
      id: e.id,
      kind: e.spec.kind,
      x: e.spec.x,
      z: e.spec.z,
      color: e.spec.color || 'default',
      author: e.spec.author,
    }));
    return { count: list.length, objects: list.slice(-14) };
  }

  function loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return 0;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return 0;
      for (const spec of parsed) {
        const num = parseInt(String(spec.id || '').replace('ai_', ''), 10);
        if (!Number.isNaN(num) && num >= nextSeq) nextSeq = num + 1;
        createItem(spec, false);
      }
      return parsed.length;
    } catch {
      return 0;
    }
  }

  function resetWorld() {
    for (const id of Array.from(items.keys())) {
      removeItem(id);
    }
    localStorage.removeItem(STORAGE_KEY);
    nextSeq = 1;
  }

  function exportBlueprintJSON() {
    return JSON.stringify(
      Array.from(items.values()).map((e) => e.spec),
      null,
      2
    );
  }

  function executeTool(toolName, args = {}, author = 'Citizen') {
    switch (toolName) {
      case 'build_farm': {
        const slot = findFreeZoneSlot('farm_plot');
        const p = slot || { x: args.x ?? 14.2, z: args.z ?? -5.8 };
        return createItem({ kind: 'farm_plot', x: p.x, z: p.z, color: args.color, author });
      }
      case 'build_home': {
        const slot = findFreeZoneSlot('home');
        const p = slot || { x: args.x ?? -14.2, z: args.z ?? -5.2 };
        return createItem({ kind: 'home', level: 1, x: p.x, z: p.z, color: args.color || '#cc5239', author });
      }
      case 'upgrade_home':
        return upgradeHome(args.id, args.color);
      case 'build_shop': {
        const slot = findFreeZoneSlot('shop');
        const p = slot || { x: args.x ?? 1.0, z: args.z ?? -9.4 };
        return createItem({ kind: 'shop', x: p.x, z: p.z, color: args.color || '#e04f3e', author });
      }
      case 'build_factory': {
        const slot = findFreeZoneSlot('factory');
        const p = slot || { x: args.x ?? 15.2, z: args.z ?? -14.4 };
        return createItem({ kind: 'factory', x: p.x, z: p.z, color: args.color || '#475569', author });
      }
      case 'invent_structure':
        return createItem({
          kind: 'custom',
          title: args.title || 'AI Invention',
          parts: args.parts,
          x: args.x,
          z: args.z,
          color: args.color,
          author,
        });
      case 'build_cottage':
        return createItem({ kind: 'cottage', x: args.x, z: args.z, color: args.roof_color, rotation: args.rotation, scale: args.scale, author });
      case 'build_tower':
        return createItem({ kind: 'tower', x: args.x, z: args.z, height: args.height, color: args.neon_color, author });
      case 'place_prop':
        return createItem({ kind: args.type || 'bench', x: args.x, z: args.z, rotation: args.rotation, color: args.color, author });
      case 'plant_nature':
        return createItem({ kind: args.type || 'oak_tree', x: args.x, z: args.z, scale: args.scale, color: args.color, author });
      case 'recolor_object':
        return recolorItem(args.id, args.hex_color || '#f4a261');
      case 'move_object':
        return moveItem(args.id, args.x, args.z);
      case 'remove_object':
        return removeItem(args.id);
      case 'set_environment':
        if (setTimeOfDay) setTimeOfDay(args.time_of_day || 'day');
        return { ok: true, message: `Set environment to ${args.time_of_day || 'day'}.` };
      case 'list_world_objects':
        return listObjects();
      default:
        return { ok: false, message: `Unknown tool "${toolName}".` };
    }
  }

  function dispose() {
    for (const entry of items.values()) {
      aiGroup.remove(entry.group);
      entry.customGeoms.forEach((g) => g.dispose());
      entry.customMats.forEach((m) => m.dispose());
    }
    items.clear();
    Object.values(sharedMats).forEach((m) => m.dispose());
    scene.remove(aiGroup);
  }

  loadFromStorage();

  return {
    executeTool,
    findFreeZoneSlot,
    upgradeHome,
    getCivilizationSummary,
    listObjects,
    resetWorld,
    exportBlueprintJSON,
    getObjectCount: () => items.size,
    dispose,
  };
}
