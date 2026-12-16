import * as THREE from 'three';
import { SignalLightState } from '../types';

export interface SignalColumnController {
  setState: (state: SignalLightState) => void;
}

export interface ArenaBuildResult {
  group: THREE.Group;
  signalColumn: SignalColumnController;
}

export const ARENA_HALF_SIZE = 4.0; // 8m x 8m inside (Appendix A)
export const ARENA_HEIGHT = 4.0;    // 4m ceiling

function createSafetyStripeTexture(): THREE.CanvasTexture {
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
  tex.repeat.set(16, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSteelFloorTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#333942';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle welded 2m steel sheet seams & brushed grain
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
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildKstuArena(): ArenaBuildResult {
  const group = new THREE.Group();
  group.name = 'KSTU_Arena_8x8x4';

  // Hall outer floor
  const hallFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(32, 32),
    new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.9, metalness: 0.1 }),
  );
  hallFloor.rotation.x = -Math.PI / 2;
  hallFloor.position.y = -0.02;
  hallFloor.receiveShadow = true;
  group.add(hallFloor);

  // 8x8m 10mm Steel Arena Floor (Y = 0)
  const floorTex = createSteelFloorTexture();
  const arenaFloor = new THREE.Mesh(
    new THREE.BoxGeometry(8.0, 0.04, 8.0),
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
  const stripeTex = createSafetyStripeTexture();
  const stripeMat = new THREE.MeshStandardMaterial({
    map: stripeTex,
    roughness: 0.55,
    metalness: 0.15,
  });
  const stripeThickness = 0.14;
  const stripeGeoNS = new THREE.PlaneGeometry(8.0, stripeThickness);
  const stripeN = new THREE.Mesh(stripeGeoNS, stripeMat);
  stripeN.rotation.x = -Math.PI / 2;
  stripeN.position.set(0, 0.002, -4.0 + stripeThickness / 2);
  group.add(stripeN);

  const stripeS = stripeN.clone();
  stripeS.position.set(0, 0.002, 4.0 - stripeThickness / 2);
  group.add(stripeS);

  const stripeGeoEW = new THREE.PlaneGeometry(stripeThickness, 8.0 - stripeThickness * 2);
  const stripeW = new THREE.Mesh(stripeGeoEW, stripeMat);
  stripeW.rotation.x = -Math.PI / 2;
  stripeW.position.set(-4.0 + stripeThickness / 2, 0.002, 0);
  group.add(stripeW);

  const stripeE = stripeW.clone();
  stripeE.position.set(4.0 - stripeThickness / 2, 0.002, 0);
  group.add(stripeE);

  // Opposite corner 1.5x1.5m Start Zones (Rule 4.3 & Appendix A)
  const makeStartZone = (x: number, z: number, color: number) => {
    const pad = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshStandardMaterial({
        color,
        transparent: true,
        opacity: 0.22,
        roughness: 0.6,
      }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.003, z);
    group.add(pad);

    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.5, 0.004, 1.5));
    const line = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color }),
    );
    line.position.set(x, 0.004, z);
    group.add(line);
  };

  makeStartZone(-3.0, -3.0, 0xef4444); // Red corner
  makeStartZone(3.0, 3.0, 0x3b82f6);   // Blue corner
  makeStartZone(-3.0, 3.0, 0x22c55e);  // Green corner (Rumble slot 3)
  makeStartZone(3.0, -3.0, 0xeab308);  // Yellow corner (Rumble slot 4)

  // 0.5m Steel Kickplates (6mm steel bumper around 8x8m perimeter)
  const kickMat = new THREE.MeshStandardMaterial({
    color: 0x262b33,
    metalness: 0.8,
    roughness: 0.35,
  });
  const kickHeight = 0.5;
  const kickThick = 0.06;
  const kickSpecs: Array<[number, number, number, number]> = [
    [0, -4.0 - kickThick / 2, 8.12, kickThick],
    [0, 4.0 + kickThick / 2, 8.12, kickThick],
    [-4.0 - kickThick / 2, 0, kickThick, 8.0],
    [4.0 + kickThick / 2, 0, kickThick, 8.0],
  ];
  for (const [x, z, w, d] of kickSpecs) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, kickHeight, d), kickMat);
    m.position.set(x, kickHeight / 2, z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  }

  // Steel Frame Columns (100x100mm every 2m, up to 4m ceiling)
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x1b1f26,
    metalness: 0.82,
    roughness: 0.38,
  });
  const colGeo = new THREE.BoxGeometry(0.1, ARENA_HEIGHT, 0.1);
  const positions = [-4.05, -2.0, 0, 2.0, 4.05];
  for (const px of positions) {
    for (const pz of positions) {
      if (Math.abs(px) < 4.0 && Math.abs(pz) < 4.0) continue;
      const col = new THREE.Mesh(colGeo, frameMat);
      col.position.set(px, ARENA_HEIGHT / 2, pz);
      col.castShadow = true;
      group.add(col);
    }
  }

  // Top perimeter & roof beams
  for (const pos of [-4.05, 4.05]) {
    const beamX = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.12, 0.12), frameMat);
    beamX.position.set(0, ARENA_HEIGHT, pos);
    group.add(beamX);
    const beamZ = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 8.2), frameMat);
    beamZ.position.set(pos, ARENA_HEIGHT, 0);
    group.add(beamZ);
  }
  for (const inner of [-2.0, 0, 2.0]) {
    const roofBeam = new THREE.Mesh(new THREE.BoxGeometry(8.1, 0.08, 0.08), frameMat);
    roofBeam.position.set(0, ARENA_HEIGHT, inner);
    group.add(roofBeam);
  }

  // Double-layer 12mm Polycarbonate Walls (from Y=0.5m to Y=4.0m)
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
  const wallH = ARENA_HEIGHT - kickHeight;
  const wallY = kickHeight + wallH / 2;
  const wallSides: Array<[number, number, number]> = [
    [0, -4.02, 0],
    [0, 4.02, 0],
    [-4.02, 0, Math.PI / 2],
    [4.02, 0, Math.PI / 2],
  ];
  for (const [x, z, ry] of wallSides) {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(8.0, wallH), polyMat);
    panel.position.set(x, wallY, z);
    panel.rotation.y = ry;
    group.add(panel);
  }

  // Closed Roof Polycarbonate + Mesh tint
  const roof = new THREE.Mesh(
    new THREE.PlaneGeometry(8.0, 8.0),
    new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.18,
      wireframe: true,
    }),
  );
  roof.rotation.x = Math.PI / 2;
  roof.position.y = ARENA_HEIGHT + 0.02;
  group.add(roof);

  // Airlock Vestibule 2x2m on West wall (-X)
  const airlock = new THREE.Mesh(
    new THREE.BoxGeometry(2.0, 2.4, 2.0),
    new THREE.MeshStandardMaterial({
      color: 0x202630,
      metalness: 0.7,
      roughness: 0.45,
      transparent: true,
      opacity: 0.65,
    }),
  );
  airlock.position.set(-5.1, 1.2, 0);
  group.add(airlock);

  // Two Operator Booths outside North & South walls (behind polycarbonate screens)
  const boothMat = new THREE.MeshStandardMaterial({
    color: 0x1e2430,
    metalness: 0.5,
    roughness: 0.5,
  });
  const makeBooth = (zSign: number, accent: number) => {
    const booth = new THREE.Group();
    const desk = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.05, 0.8), boothMat);
    desk.position.set(0, 0.525, zSign * 5.6);
    booth.add(desk);

    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 1.6, 0.04),
      polyMat,
    );
    screen.position.set(0, 1.85, zSign * 5.2);
    booth.add(screen);

    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.08, 0.1),
      new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 0.35 }),
    );
    trim.position.set(0, 1.06, zSign * 5.2);
    booth.add(trim);

    group.add(booth);
  };
  makeBooth(-1, 0xef4444); // Red operator booth (North, -Z)
  makeBooth(1, 0x3b82f6);  // Blue operator booth (South, +Z)

  // Signal Light Column near Airlock/Marshal station
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 3.2, 12), frameMat);
  pole.position.set(-4.45, 1.6, -2.5);
  group.add(pole);

  const redLampMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0xef4444,
    emissiveIntensity: 1.4,
  });
  const yellowLampMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.08,
  });
  const greenLampMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x22c55e,
    emissiveIntensity: 0.08,
  });

  const makeLamp = (y: number, mat: THREE.MeshStandardMaterial) => {
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.18, 16), mat);
    lamp.position.set(-4.45, y, -2.5);
    group.add(lamp);
  };
  makeLamp(3.35, redLampMat);
  makeLamp(3.13, yellowLampMat);
  makeLamp(2.91, greenLampMat);

  // Corner overhead cameras (visual fixtures)
  const camMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.6, roughness: 0.4 });
  for (const [cx, cz] of [[-3.7, -3.7], [3.7, -3.7], [3.7, 3.7], [-3.7, 3.7]]) {
    const camBox = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.24), camMat);
    camBox.position.set(cx, 3.75, cz);
    camBox.lookAt(0, 0.3, 0);
    group.add(camBox);
  }

  return {
    group,
    signalColumn: {
      setState(state: SignalLightState) {
        redLampMat.emissiveIntensity = state === 'red' ? 2.2 : 0.08;
        yellowLampMat.emissiveIntensity = state === 'yellow' ? 2.2 : 0.08;
        greenLampMat.emissiveIntensity = state === 'green' ? 2.2 : 0.08;
      },
    },
  };
}
