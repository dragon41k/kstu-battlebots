import * as THREE from 'three';
import { ArenaId, SignalLightState } from '../types';

export interface SignalColumnController {
  setState: (state: SignalLightState) => void;
}

export interface ArenaPillarSpec {
  x: number;
  z: number;
  radius: number;
  height: number;
}

export interface ArenaSawSpec {
  x: number;
  z: number;
  radius: number;
}

export interface ArenaDeflectorSpec {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
}

export interface ArenaRampSpec {
  halfBottom: number;
  halfTop: number;
  height: number;
}

export interface ArenaConfig {
  id: ArenaId;
  halfSize: number;
  height: number;
  cornerOffset: number;
  boothZ: number;
  overheadY: number;
  hasObstacles: boolean;
  ramp?: ArenaRampSpec;
  pillars: ArenaPillarSpec[];
  deflectors: ArenaDeflectorSpec[];
  floorSaws: ArenaSawSpec[];
}

export interface ArenaBuildResult {
  group: THREE.Group;
  signalColumn: SignalColumnController;
  config: ArenaConfig;
  update: (dt: number) => void;
}

export function getArenaConfig(id: ArenaId): ArenaConfig {
  if (id === 'kstu_official') {
    return {
      id: 'kstu_official',
      halfSize: 4.0,
      height: 4.0,
      cornerOffset: 2.85,
      boothZ: 5.85,
      overheadY: 7.6,
      hasObstacles: false,
      pillars: [],
      deflectors: [],
      floorSaws: [],
    };
  }

  if (id === 'mega_18x18') {
    return {
      id: 'mega_18x18',
      halfSize: 9.0, // 18 x 18 m
      height: 5.0,
      cornerOffset: 6.8,
      boothZ: 11.4,
      overheadY: 16.8,
      hasObstacles: true,
      ramp: { halfBottom: 2.3, halfTop: 1.0, height: 0.24 },
      pillars: [
        { x: -4.4, z: -4.4, radius: 0.45, height: 0.85 },
        { x: 4.4, z: -4.4, radius: 0.45, height: 0.85 },
        { x: 4.4, z: 4.4, radius: 0.45, height: 0.85 },
        { x: -4.4, z: 4.4, radius: 0.45, height: 0.85 },
        { x: 0, z: -5.6, radius: 0.45, height: 0.85 },
        { x: 0, z: 5.6, radius: 0.45, height: 0.85 },
      ],
      deflectors: [
        { x: -3.2, z: -8.55, w: 1.8, h: 0.55, d: 0.9 },
        { x: 3.2, z: 8.55, w: 1.8, h: 0.55, d: 0.9 },
        { x: -8.55, z: 3.4, w: 0.9, h: 0.55, d: 1.8 },
        { x: 8.55, z: -3.4, w: 0.9, h: 0.55, d: 1.8 },
      ],
      floorSaws: [
        { x: 0, z: -3.3, radius: 0.52 },
        { x: 0, z: 3.3, radius: 0.52 },
        { x: -3.8, z: 0, radius: 0.52 },
        { x: 3.8, z: 0, radius: 0.52 },
      ],
    };
  }

  return {
    id: 'expanded_obstacles',
    halfSize: 6.0, // 12 x 12 m
    height: 4.8,
    cornerOffset: 4.65,
    boothZ: 7.85,
    overheadY: 11.2,
    hasObstacles: true,
    ramp: { halfBottom: 0.95, halfTop: 0.36, height: 0.19 },
    pillars: [
      { x: -2.45, z: -2.45, radius: 0.42, height: 0.65 },
      { x: 2.45, z: -2.45, radius: 0.42, height: 0.65 },
      { x: -2.45, z: 2.45, radius: 0.42, height: 0.65 },
      { x: 2.45, z: 2.45, radius: 0.42, height: 0.65 },
    ],
    deflectors: [
      { x: -5.55, z: 0, w: 0.85, h: 0.55, d: 1.75 },
      { x: 5.55, z: 0, w: 0.85, h: 0.55, d: 1.75 },
    ],
    floorSaws: [
      { x: 0, z: -3.35, radius: 0.50 },
      { x: 0, z: 3.35, radius: 0.50 },
    ],
  };
}

function createSafetyStripeTexture(repeatCount: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#eab308';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#111827';
  for (let x = -64; x < 320; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 64);
    ctx.lineTo(x + 24, 64);
    ctx.lineTo(x + 56, 0);
    ctx.lineTo(x + 32, 0);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatCount, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSteelFloorTexture(halfSize: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#333942';
  ctx.fillRect(0, 0, 512, 512);

  ctx.strokeStyle = 'rgba(20, 24, 30, 0.55)';
  ctx.lineWidth = 3;
  for (let i = 0; i <= 512; i += 128) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  for (let i = 0; i < 600; i++) {
    const x = (i * 73) % 512;
    const y = (i * 137) % 512;
    ctx.fillRect(x, y, 18, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  const rep = halfSize / 2;
  tex.repeat.set(rep, rep);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildKstuArena(arenaId: ArenaId = 'expanded_obstacles'): ArenaBuildResult {
  const config = getArenaConfig(arenaId);
  const HS = config.halfSize;
  const H = config.height;
  const fullSpan = HS * 2;

  const group = new THREE.Group();
  group.name = `KSTU_Arena_${arenaId}`;

  // Hall outer floor
  const hallFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(56, 56),
    new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.9, metalness: 0.1 }),
  );
  hallFloor.rotation.x = -Math.PI / 2;
  hallFloor.position.y = -0.02;
  hallFloor.receiveShadow = true;
  group.add(hallFloor);

  // Steel Arena Floor (Y = 0)
  const floorTex = createSteelFloorTexture(HS);
  const arenaFloor = new THREE.Mesh(
    new THREE.BoxGeometry(fullSpan, 0.04, fullSpan),
    new THREE.MeshStandardMaterial({
      map: floorTex,
      metalness: 0.65,
      roughness: 0.42,
    }),
  );
  arenaFloor.position.set(0, -0.02, 0);
  arenaFloor.receiveShadow = true;
  group.add(arenaFloor);

  // Perimeter safety stripe
  const stripeTex = createSafetyStripeTexture(Math.round(fullSpan * 2));
  const stripeMat = new THREE.MeshStandardMaterial({
    map: stripeTex,
    roughness: 0.55,
    metalness: 0.15,
  });
  const stripeThick = 0.14;
  const stripeN = new THREE.Mesh(new THREE.PlaneGeometry(fullSpan, stripeThick), stripeMat);
  stripeN.rotation.x = -Math.PI / 2;
  stripeN.position.set(0, 0.002, -HS + stripeThick / 2);
  group.add(stripeN);

  const stripeS = stripeN.clone();
  stripeS.position.set(0, 0.002, HS - stripeThick / 2);
  group.add(stripeS);

  const stripeW = new THREE.Mesh(new THREE.PlaneGeometry(stripeThick, fullSpan - stripeThick * 2), stripeMat);
  stripeW.rotation.x = -Math.PI / 2;
  stripeW.position.set(-HS + stripeThick / 2, 0.002, 0);
  group.add(stripeW);

  const stripeE = stripeW.clone();
  stripeE.position.set(HS - stripeThick / 2, 0.002, 0);
  group.add(stripeE);

  // 4 Corner 1.5x1.5m Start Zones
  const zoneOffset = HS - 1.0;
  const makeStartZone = (x: number, z: number, color: number) => {
    const pad = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.22, roughness: 0.6 }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.003, z);
    group.add(pad);

    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.5, 0.004, 1.5));
    const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color }));
    line.position.set(x, 0.004, z);
    group.add(line);
  };

  makeStartZone(-zoneOffset, -zoneOffset, 0xef4444); // Red
  makeStartZone(zoneOffset, zoneOffset, 0x3b82f6);   // Blue
  makeStartZone(-zoneOffset, zoneOffset, 0x22c55e);  // Green
  makeStartZone(zoneOffset, -zoneOffset, 0xeab308);  // Yellow
  makeStartZone(-zoneOffset, 0, 0xa855f7);           // Purple (Team A center-west)
  makeStartZone(zoneOffset, 0, 0x06b6d4);            // Cyan (Team B center-east)

  // 0.5m Steel Kickplates
  const kickMat = new THREE.MeshStandardMaterial({ color: 0x262b33, metalness: 0.8, roughness: 0.35 });
  const kickHeight = 0.5;
  const kickThick = 0.06;
  const kickSpecs: Array<[number, number, number, number]> = [
    [0, -HS - kickThick / 2, fullSpan + 0.12, kickThick],
    [0, HS + kickThick / 2, fullSpan + 0.12, kickThick],
    [-HS - kickThick / 2, 0, kickThick, fullSpan],
    [HS + kickThick / 2, 0, kickThick, fullSpan],
  ];
  for (const [x, z, w, d] of kickSpecs) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, kickHeight, d), kickMat);
    m.position.set(x, kickHeight / 2, z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  }

  // Steel Frame Columns (every 2m)
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1b1f26, metalness: 0.82, roughness: 0.38 });
  const colGeo = new THREE.BoxGeometry(0.1, H, 0.1);
  const colCoords: number[] = [-HS - 0.05];
  for (let c = -HS + 2; c <= HS - 2; c += 2) colCoords.push(c);
  colCoords.push(HS + 0.05);

  for (const px of colCoords) {
    for (const pz of colCoords) {
      if (Math.abs(px) < HS && Math.abs(pz) < HS) continue;
      const col = new THREE.Mesh(colGeo, frameMat);
      col.position.set(px, H / 2, pz);
      col.castShadow = true;
      group.add(col);
    }
  }

  // Top beams
  for (const pos of [-HS - 0.05, HS + 0.05]) {
    const beamX = new THREE.Mesh(new THREE.BoxGeometry(fullSpan + 0.2, 0.12, 0.12), frameMat);
    beamX.position.set(0, H, pos);
    group.add(beamX);
    const beamZ = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, fullSpan + 0.2), frameMat);
    beamZ.position.set(pos, H, 0);
    group.add(beamZ);
  }
  for (let inner = -HS + 2; inner <= HS - 2; inner += 2) {
    const roofBeam = new THREE.Mesh(new THREE.BoxGeometry(fullSpan + 0.1, 0.08, 0.08), frameMat);
    roofBeam.position.set(0, H, inner);
    group.add(roofBeam);
  }

  // Polycarbonate walls
  const polyMat = new THREE.MeshPhysicalMaterial({
    color: 0xbfe3ff,
    transparent: true,
    opacity: 0.14,
    roughness: 0.12,
    metalness: 0.05,
    reflectivity: 0.65,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const wallH = H - kickHeight;
  const wallY = kickHeight + wallH / 2;
  const wallSides: Array<[number, number, number]> = [
    [0, -HS - 0.02, 0],
    [0, HS + 0.02, 0],
    [-HS - 0.02, 0, Math.PI / 2],
    [HS + 0.02, 0, Math.PI / 2],
  ];
  for (const [x, z, ry] of wallSides) {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(fullSpan, wallH), polyMat);
    panel.position.set(x, wallY, z);
    panel.rotation.y = ry;
    group.add(panel);
  }

  // Closed Roof mesh
  const roof = new THREE.Mesh(
    new THREE.PlaneGeometry(fullSpan, fullSpan),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.18, wireframe: true }),
  );
  roof.rotation.x = Math.PI / 2;
  roof.position.y = H + 0.02;
  group.add(roof);

  // Airlock Vestibule 2x2m on West wall (-X)
  const airlock = new THREE.Mesh(
    new THREE.BoxGeometry(2.0, 2.4, 2.0),
    new THREE.MeshStandardMaterial({ color: 0x202630, metalness: 0.7, roughness: 0.45, transparent: true, opacity: 0.65 }),
  );
  airlock.position.set(-HS - 1.1, 1.2, 0);
  group.add(airlock);

  // Two Operator Booths outside North & South walls
  const boothMat = new THREE.MeshStandardMaterial({ color: 0x1e2430, metalness: 0.5, roughness: 0.5 });
  const makeBooth = (zSign: number, accent: number) => {
    const booth = new THREE.Group();
    const desk = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.05, 0.8), boothMat);
    desk.position.set(0, 0.525, zSign * (HS + 1.6));
    booth.add(desk);

    const screen = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.6, 0.04), polyMat);
    screen.position.set(0, 1.85, zSign * (HS + 1.2));
    booth.add(screen);

    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.08, 0.1),
      new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 0.35 }),
    );
    trim.position.set(0, 1.06, zSign * (HS + 1.2));
    booth.add(trim);
    group.add(booth);
  };
  makeBooth(-1, 0xef4444);
  makeBooth(1, 0x3b82f6);

  // Signal Light Column
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 3.2, 12), frameMat);
  pole.position.set(-HS - 0.45, 1.6, -2.5);
  group.add(pole);

  const redLampMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 1.4 });
  const yellowLampMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.08 });
  const greenLampMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.08 });

  const makeLamp = (y: number, mat: THREE.MeshStandardMaterial) => {
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.18, 16), mat);
    lamp.position.set(-HS - 0.45, y, -2.5);
    group.add(lamp);
  };
  makeLamp(3.35, redLampMat);
  makeLamp(3.13, yellowLampMat);
  makeLamp(2.91, greenLampMat);

  // Corner overhead cameras
  const camMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.6, roughness: 0.4 });
  for (const [cx, cz] of [
    [-HS + 0.3, -HS + 0.3],
    [HS - 0.3, -HS + 0.3],
    [HS - 0.3, HS - 0.3],
    [-HS + 0.3, HS - 0.3],
  ]) {
    const camBox = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.24), camMat);
    camBox.position.set(cx, H - 0.25, cz);
    camBox.lookAt(0, 0.3, 0);
    group.add(camBox);
  }

  // Obstacles & Floor Hazards (for expanded 12x12m arena)
  const spinningSaws: THREE.Object3D[] = [];

  if (config.hasObstacles && config.ramp) {
    // 1. Center traversable steel pyramid ramp
    const { halfBottom, halfTop, height } = config.ramp;
    const rTop = halfTop * Math.SQRT2;
    const rBot = halfBottom * Math.SQRT2;
    const rampGeo = new THREE.CylinderGeometry(rTop, rBot, height, 4);
    rampGeo.rotateY(Math.PI / 4);
    const rampMesh = new THREE.Mesh(
      rampGeo,
      new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.78, roughness: 0.32 }),
    );
    rampMesh.position.set(0, height / 2, 0);
    rampMesh.castShadow = true;
    rampMesh.receiveShadow = true;
    group.add(rampMesh);

    const topPlate = new THREE.Mesh(
      new THREE.BoxGeometry(halfTop * 1.9, 0.01, halfTop * 1.9),
      stripeMat,
    );
    topPlate.position.set(0, height + 0.002, 0);
    group.add(topPlate);

    // 2. 4 Armored Bumper Pillars
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.72, roughness: 0.35 });
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.35,
      metalness: 0.3,
      roughness: 0.4,
    });
    for (const p of config.pillars) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(p.radius, p.radius, p.height, 8), pillarMat);
      col.position.set(p.x, p.height / 2, p.z);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);

      const band = new THREE.Mesh(new THREE.CylinderGeometry(p.radius + 0.015, p.radius + 0.015, 0.11, 8), ringMat);
      band.position.set(p.x, 0.16, p.z);
      group.add(band);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(p.radius * 0.7, p.radius, 0.06, 8), ringMat);
      cap.position.set(p.x, p.height + 0.03, p.z);
      group.add(cap);
    }

    // 3. Side Wall Deflectors
    const deflMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.75, roughness: 0.3 });
    for (const d of config.deflectors) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(d.w, d.h, d.d), deflMat);
      block.position.set(d.x, d.h / 2, d.z);
      block.castShadow = true;
      block.receiveShadow = true;
      group.add(block);

      const strip = new THREE.Mesh(new THREE.BoxGeometry(d.w + 0.02, 0.08, d.d + 0.02), stripeMat);
      strip.position.set(d.x, 0.14, d.z);
      group.add(strip);
    }

    // 4. Spinning Floor Killsaws
    const slotMat = new THREE.MeshStandardMaterial({ color: 0x090d16, roughness: 0.9 });
    const sawBladeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.92,
      roughness: 0.18,
      emissive: 0xef4444,
      emissiveIntensity: 0.18,
    });
    for (const s of config.floorSaws) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(s.radius, s.radius + 0.08, 24), stripeMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(s.x, 0.004, s.z);
      group.add(ring);

      const recess = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 24), slotMat);
      recess.rotation.x = -Math.PI / 2;
      recess.position.set(s.x, 0.003, s.z);
      group.add(recess);

      const sawGroup = new THREE.Group();
      sawGroup.position.set(s.x, 0.028, s.z);
      const blade = new THREE.Mesh(new THREE.CylinderGeometry(s.radius * 0.88, s.radius * 0.88, 0.018, 20), sawBladeMat);
      sawGroup.add(blade);
      for (let i = 0; i < 6; i++) {
        const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.022, 0.06), sawBladeMat);
        const ang = (i * Math.PI) / 3;
        tooth.position.set(Math.cos(ang) * s.radius * 0.86, 0, Math.sin(ang) * s.radius * 0.86);
        tooth.rotation.y = -ang;
        sawGroup.add(tooth);
      }
      group.add(sawGroup);
      spinningSaws.push(sawGroup);
    }
  }

  return {
    group,
    config,
    signalColumn: {
      setState(state: SignalLightState) {
        redLampMat.emissiveIntensity = state === 'red' ? 2.2 : 0.08;
        yellowLampMat.emissiveIntensity = state === 'yellow' ? 2.2 : 0.08;
        greenLampMat.emissiveIntensity = state === 'green' ? 2.2 : 0.08;
      },
    },
    update(dt: number) {
      for (const saw of spinningSaws) {
        saw.rotation.y += dt * 18;
      }
    },
  };
}
