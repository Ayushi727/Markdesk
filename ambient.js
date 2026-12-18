import * as THREE from './vendor/three.module.js';

const canvas = document.querySelector('#welcomeScene');
const host = document.querySelector('#welcome');
if (!canvas || !host) throw new Error('The MarkDesk ambient canvas is missing.');

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const smallScreen = matchMedia('(max-width: 700px)').matches;
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !smallScreen, powerPreference: 'low-power' });
} catch (error) {
  console.info('3D ambience unavailable; using the static background.', error);
  host.classList.add('ambient-fallback-only');
}
if (renderer) {
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, smallScreen ? 1.15 : 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-6, 6, 3, -3, 0.1, 60);
  camera.position.set(0, 0, 20);
  camera.lookAt(0, 0, 0);
  const world = new THREE.Group();
  const artwork = new THREE.Group();
  scene.add(world, artwork);

  const palette = { violet: new THREE.Color(), lilac: new THREE.Color(), coral: new THREE.Color(), teal: new THREE.Color() };
  const readPalette = () => {
    const css = getComputedStyle(document.documentElement);
    palette.violet.set(css.getPropertyValue('--accent').trim() || '#7357dc');
    palette.lilac.set(css.getPropertyValue('--accent-hover').trim() || '#a897ff');
    palette.coral.set(document.documentElement.dataset.theme === 'dark' ? '#ffbd82' : '#df8769');
    palette.teal.set(document.documentElement.dataset.theme === 'dark' ? '#79d5cd' : '#42a9a1');
  };
  readPalette();

  scene.add(new THREE.AmbientLight(0xffffff, 1.45));
  const keyLight = new THREE.PointLight(0xffffff, 18, 12);
  keyLight.position.set(1.3, 2.4, 4);
  artwork.add(keyLight);
  const colorLight = new THREE.PointLight(0x9876ff, 9, 10);
  colorLight.position.set(-2.4, -1.2, 1.6);
  artwork.add(colorLight);

  const mat = (color, opacity = 1, extra = {}) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false, ...extra });
  const lineMat = (color, opacity = 0.5) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });

  // A small editorial constellation: orbit lines, floating note-cards, glassy geometry, and drifting points.
  const orbitGroup = new THREE.Group();
  artwork.add(orbitGroup);
  const orbitSpecs = [
    { radius: 1.05, tube: 0.008, color: palette.violet, rotation: [0.14, 0.15, 0.24] },
    { radius: 1.48, tube: 0.006, color: palette.coral, rotation: [0.95, 0.12, -0.58] },
    { radius: 1.88, tube: 0.005, color: palette.teal, rotation: [1.25, 0.3, 0.65] },
    { radius: 2.28, tube: 0.004, color: palette.lilac, rotation: [0.4, 0.6, -0.14] },
  ];
  const orbitMeshes = orbitSpecs.map((spec, index) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(spec.radius, spec.tube, 5, 180), mat(spec.color, index === 1 ? 0.62 : 0.48));
    ring.rotation.set(...spec.rotation);
    ring.userData.spin = (index % 2 ? -1 : 1) * (0.012 + index * 0.004);
    orbitGroup.add(ring);
    return ring;
  });

  const center = new THREE.Group();
  artwork.add(center);
  const core = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.48, 1),
    new THREE.MeshBasicMaterial({ color: palette.violet, wireframe: true, transparent: true, opacity: 0.88 })
  );
  center.add(core);
  const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 1), mat(palette.lilac, 0.2));
  inner.rotation.set(0.32, 0.6, 0.2);
  center.add(inner);
  const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(0.34, 0.015, 120, 8, 2, 3), lineMat(palette.coral, 0.68));
  knot.rotation.set(0.4, 0.3, -0.2);
  center.add(knot);

  function makeCard(x, y, z, width, height, color, tilt) {
    const card = new THREE.Group();
    card.position.set(x, y, z);
    card.rotation.set(tilt * 0.4, tilt * 0.7, tilt);
    const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, 0.035), mat(color, 0.16));
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, 0.035)), lineMat(color, 0.78));
    card.add(body, outline);
    const ink = mat(color, 0.82);
    const rules = [
      [0.58, 0.035, 0.035], [0.75, 0.018, -0.13], [0.49, 0.018, -0.22],
      [0.69, 0.018, -0.36], [0.43, 0.018, -0.45],
    ];
    rules.forEach(([length, thickness, yOffset], index) => {
      const line = new THREE.Mesh(new THREE.BoxGeometry(width * length, thickness, 0.02), ink);
      line.position.set(-width * (1 - length) * 0.42, height * yOffset, 0.035 + index * 0.001);
      card.add(line);
    });
    artwork.add(card);
    return card;
  }
  const cards = [
    makeCard(-1.48, 0.56, 0.22, 0.62, 0.78, palette.lilac, -0.2),
    makeCard(1.34, 0.78, -0.26, 0.64, 0.82, palette.teal, 0.16),
    makeCard(1.47, -0.82, 0.18, 0.52, 0.66, palette.coral, -0.13),
    makeCard(-0.88, -1.26, -0.3, 0.5, 0.62, palette.violet, 0.18),
  ];

  const beadGeometry = new THREE.SphereGeometry(0.045, 16, 12);
  const beadSpecs = Array.from({ length: 9 }, (_, i) => ({
    phase: i * Math.PI * 2 / 9,
    radius: 1.05 + (i % 3) * 0.38,
    speed: (i % 2 ? -1 : 1) * (0.09 + (i % 4) * 0.012),
    yScale: 0.55 + (i % 3) * 0.09,
    mesh: new THREE.Mesh(beadGeometry, mat([palette.coral, palette.teal, palette.lilac][i % 3], 0.92)),
  }));
  beadSpecs.forEach(spec => artwork.add(spec.mesh));

  const satellites = Array.from({ length: 15 }, (_, i) => {
    const color = [palette.coral, palette.teal, palette.lilac, palette.violet][i % 4];
    const size = i % 5 === 0 ? 0.072 : 0.038;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(size, 12, 10), mat(color, 0.88));
    dot.userData = { phase: Math.random() * Math.PI * 2, radius: 2.35 + Math.random() * 1.55, speed: 0.025 + Math.random() * 0.035, size };
    artwork.add(dot);
    return dot;
  });

  const dustCount = smallScreen ? 90 : 190;
  const dustPositions = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPositions[i * 3] = (Math.random() - 0.5) * 11.5;
    dustPositions[i * 3 + 1] = (Math.random() - 0.5) * 6.5;
    dustPositions[i * 3 + 2] = -1.2 - Math.random() * 1.6;
  }
  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dust = new THREE.Points(dustGeometry, new THREE.PointsMaterial({ color: palette.lilac, size: smallScreen ? 0.022 : 0.026, transparent: true, opacity: 0.52, depthWrite: false, sizeAttenuation: true }));
  world.add(dust);

  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = glowCanvas.height = 128;
  const ctx = glowCanvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(145,120,255,.34)');
  gradient.addColorStop(0.4, 'rgba(145,120,255,.10)');
  gradient.addColorStop(1, 'rgba(145,120,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const glowTexture = new THREE.CanvasTexture(glowCanvas);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, color: palette.violet, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.position.set(0, 0, -0.6);
  glow.scale.set(5.2, 5.2, 1);
  artwork.add(glow);

  const route = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-2.55, -0.34, -0.2), new THREE.Vector3(-1.8, -0.1, -0.15),
    new THREE.Vector3(-0.7, -0.5, -0.1), new THREE.Vector3(0.15, -0.02, -0.12),
    new THREE.Vector3(1.0, 0.13, -0.2), new THREE.Vector3(2.35, 0.48, -0.2),
  ]);
  const pathway = new THREE.Mesh(new THREE.TubeGeometry(route, 100, 0.008, 5, false), mat(palette.lilac, 0.42));
  artwork.add(pathway);

  let worldWidth = 12;
  let worldHeight = 6;
  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const aspect = rect.width / rect.height;
    worldHeight = Math.max(4.5, Math.min(8.4, rect.height / 95));
    worldWidth = worldHeight * aspect;
    camera.left = -worldWidth / 2;
    camera.right = worldWidth / 2;
    camera.top = worldHeight / 2;
    camera.bottom = -worldHeight / 2;
    camera.updateProjectionMatrix();
    artwork.position.set(0, 0.12, 0);
    world.position.x = 0;
    renderer.setSize(rect.width, rect.height, false);
    renderer.render(scene, camera);
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  const themeObserver = new MutationObserver(() => {
    readPalette();
    core.material.color.copy(palette.violet);
    inner.material.color.copy(palette.lilac);
    knot.material.color.copy(palette.coral);
    orbitMeshes.forEach((ring, i) => ring.material.color.copy(orbitSpecs[i].color));
    cards.forEach((card, i) => card.children.forEach(child => child.material.color.copy([palette.lilac, palette.teal, palette.coral, palette.violet][i])));
    beadSpecs.forEach((spec, i) => spec.mesh.material.color.copy([palette.coral, palette.teal, palette.lilac][i % 3]));
    satellites.forEach((dot, i) => dot.material.color.copy([palette.coral, palette.teal, palette.lilac, palette.violet][i % 4]));
    dust.material.color.copy(palette.lilac);
    glow.material.color.copy(palette.violet);
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  host.addEventListener('pointermove', event => {
    const rect = host.getBoundingClientRect();
    pointer.tx = ((event.clientX - rect.left) / rect.width - 0.5) * 0.16;
    pointer.ty = ((event.clientY - rect.top) / rect.height - 0.5) * 0.1;
  }, { passive: true });
  host.addEventListener('pointerleave', () => { pointer.tx = 0; pointer.ty = 0; }, { passive: true });

  let visible = true;
  const visibilityObserver = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; });
  visibilityObserver.observe(host);
  let frame = 0;
  let last = 0;
  const render = now => {
    frame = 0;
    if (document.hidden || !visible) return;
    if (now - last < 32) { frame = requestAnimationFrame(render); return; }
    last = now;
    const t = now * 0.001;
    if (!reducedMotion) {
      pointer.x += (pointer.tx - pointer.x) * 0.025;
      pointer.y += (pointer.ty - pointer.y) * 0.025;
      artwork.rotation.y = Math.sin(t * 0.17) * 0.09 + pointer.x;
      artwork.rotation.x = Math.cos(t * 0.13) * 0.045 - pointer.y;
      artwork.position.y = 0.12 + Math.sin(t * 0.32) * 0.08;
      center.rotation.set(t * 0.12, t * 0.18, t * 0.1);
      knot.rotation.set(0.4 + Math.sin(t * 0.22) * 0.18, 0.3 + t * 0.13, -0.2 + t * 0.08);
      orbitMeshes.forEach(ring => { ring.rotation.z += ring.userData.spin * 0.032; });
      cards.forEach((card, i) => {
        card.position.y = [0.56, 0.78, -0.82, -1.26][i] + Math.sin(t * (0.24 + i * 0.025) + i * 1.7) * 0.035;
        card.rotation.y += Math.sin(t * 0.16 + i) * 0.0008;
        card.position.z = [0.22, -0.26, 0.18, -0.3][i] + Math.sin(t * 0.3 + i * 2) * 0.04;
      });
      beadSpecs.forEach(spec => {
        const angle = t * spec.speed + spec.phase;
        spec.mesh.position.set(Math.cos(angle) * spec.radius, Math.sin(angle) * spec.radius * spec.yScale, 0.28 + Math.sin(angle * 2) * 0.16);
      });
      satellites.forEach(dot => {
        const { phase, radius, speed, size } = dot.userData;
        const angle = t * speed + phase;
        dot.position.set(Math.cos(angle) * radius, Math.sin(angle * 1.27) * radius * 0.52, -0.72 + Math.sin(angle * 1.4) * 0.26);
        dot.scale.setScalar(0.88 + (Math.sin(angle * 2.1) + 1) * 0.12 + size);
      });
      dust.rotation.z = t * 0.003;
      dust.position.y = Math.sin(t * 0.08) * 0.08;
    }
    renderer.render(scene, camera);
    if (!reducedMotion) frame = requestAnimationFrame(render);
  };
  const start = () => { if (!frame && visible && !document.hidden && !reducedMotion) frame = requestAnimationFrame(render); else if (reducedMotion) renderer.render(scene, camera); };
  const stop = () => { cancelAnimationFrame(frame); frame = 0; };
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());
  const viewObserver = new MutationObserver(start);
  viewObserver.observe(host, { attributes: true, attributeFilter: ['class'] });
  start();
}
