// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-11-23 for Flashnack. Shows the ONE35 V2 model: turn it, press
// the shutter, switch the flash on, roll the winder to advance the frame.
// Loaded on demand (import()), so three.js stays out of the main bundle.
// 2026-12-20: path traced (three-gpu-pathtracer) whenever nothing moves, so a
// still view settles into a photo-like image; while you drag or something
// animates it is drawn the ordinary way. Slow or unsupported GPUs stay on that.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { WebGLPathTracer, PhysicalCamera } from 'three-gpu-pathtracer';
import { buildCamera, studio } from './model.js';
import { COLOURWAYS } from './colourways.js';
import { sounds } from './sounds.js';

export { COLOURWAYS };

const ROLL = 27;
const FLOOR_Y = -26.5;
const BACKDROP = '#5a5a5a', FLOOR = '#6a6a6a';
// The hero pose: three-quarter from the front left, a little above, like a product shot.
const HERO = { position: new THREE.Vector3(-118, 84, 186), target: new THREE.Vector3(2, -4, 0) };
const SETTLE_MS = 140, SLOW_MS = 2500, MAX_MS = 15000;

/**
 * Put the camera in a container element.
 * opts: { colourway, interactive (shutter/flash/winder work), zoom, dormant (draw nothing until touched: a poster shows the hero),
 *         onClick (non-interactive click), onStatus(text), onShot, onFlash }
 * Returns { setColourway, dispose, state, shoot, toggleFlash, wind, renderer, pathTracing() }.
 */
export function mountCamera3D(container, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!opts.preserve });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.5;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  container.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKDROP);
  scene.environment = studio;
  scene.environmentIntensity = 1;
  scene.environmentRotation.y = 0;

  // A key light for shadows in the ordinary renderer only; the path tracer lights from the HDRI.
  const key = new THREE.DirectionalLight('#ffffff', 0.9);
  key.position.set(90, 220, 120);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 50, far: 600 });
  key.shadow.radius = 14;
  key.shadow.blurSamples = 16;
  key.shadow.bias = -0.0004;
  scene.add(key);
  const flashLight = new THREE.PointLight('#fff4dd', 0, 600, 1.2);
  flashLight.position.set(36, 18, 60);
  scene.add(flashLight);

  const floor = new THREE.Mesh(new THREE.CircleGeometry(2400, 96), new THREE.MeshStandardMaterial({ color: FLOOR, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = FLOOR_Y;
  floor.receiveShadow = true;
  scene.add(floor);

  const cam = buildCamera(opts.colourway);
  scene.add(cam.group);

  const view = new PhysicalCamera(30, 1, 5, 6000);
  view.position.copy(HERO.position);
  view.fStop = 7;
  view.apertureBlades = 6;
  const controls = new OrbitControls(view, renderer.domElement);
  controls.target.copy(HERO.target);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.enableZoom = opts.zoom !== false;
  controls.minDistance = 120;
  controls.maxDistance = 520;
  controls.maxPolarAngle = 1.42; // stay above the floor's horizon
  const focus = () => { view.focusDistance = view.position.distanceTo(new THREE.Vector3(-5, 0, 14)); };

  // ---- path tracer ----------------------------------------------------------------------
  let pt = null;
  const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
  const software = /swiftshader|llvmpipe|software/i.test(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '');
  if (!software && renderer.extensions.has('EXT_color_buffer_float')) {
    try {
      pt = new WebGLPathTracer(renderer);
      pt.minSamples = 3;
      pt.fadeDuration = 350;
      pt.renderDelay = 0;
      pt.bounces = 5;
      pt.transmissiveBounces = 8;
      pt.filterGlossyFactor = 0.35;
      pt.tiles.set(2, 2);
      pt.rasterizeSceneCallback = (s, c) => renderer.render(s, c);
    } catch (e) { console.warn('[flashnack] no path tracing:', e); pt = null; }
  }
  // shortcut: the crystal bodies are drawn the ordinary way. In Chromium on Metal (ANGLE) the first compile
  // of the path tracing shader in a session renders hollow clear plastic almost black (2026-12-20,
  // three-gpu-pathtracer 0.0.28); retry path tracing them on a newer path tracer.
  const isCrystal = (id) => !!COLOURWAYS.find((c) => c.id === id)?.crystal;
  let crystal = isCrystal(opts.colourway);
  const maxSamples = opts.interactive ? 320 : 220;
  let sceneDirty = true, camDirty = false, matDirty = false, ptStart = 0, lastChange = 0, converged = false;
  const changed = (kind = 'camera') => {
    lastChange = performance.now();
    converged = false;
    if (kind === 'scene') sceneDirty = true; else if (kind === 'material') matDirty = true; else camDirty = true;
  };
  controls.addEventListener('change', () => changed('camera'));

  // ---- state: frames left, wound or not, flash on, flash charged ------------------------
  const state = { left: ROLL, wound: true, flash: false, charged: false, windAngle: 0 };
  const status = (t) => opts.onStatus?.(t);
  cam.showCount(state.left);
  cam.setFlashSwitch(false);
  const shutterY = cam.parts.shutter.position.y;

  let raf = 0, running = false, dormant = !!opts.dormant, flashUntil = 0, shutterAnim = 0, chargeTimer = 0, blinkUntil = 0, ledLevel = -1;
  let dragging = false;
  controls.addEventListener('start', () => { dragging = true; });
  controls.addEventListener('end', () => { dragging = false; changed('camera'); });
  renderer.domElement.style.opacity = dormant ? '0' : '1';

  function animate(t) {
    let busy = false;
    if (shutterAnim) {
      const k = Math.min(1, (t - shutterAnim) / 160);
      cam.parts.shutter.position.y = shutterY - Math.sin(k * Math.PI) * 1.3;
      if (k >= 1) { shutterAnim = 0; changed('scene'); } else busy = true;
    }
    const glow = Math.max(0, (flashUntil - t) / 220);
    cam.setFlashGlow(glow * 6);
    flashLight.intensity = glow * 9e4;
    if (glow > 0) busy = true;
    let led = 0;
    if (state.flash) {
      const blinking = blinkUntil > t;
      led = state.charged ? 2.2 : (blinking && Math.floor(t / 160) % 2 ? 2.2 : 0.15);
      if (blinking) busy = true;
    }
    if (led !== ledLevel) { ledLevel = led; cam.setLed(led); changed('material'); }
    return busy;
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    controls.update();
    const busy = animate(t) || dragging || t - lastChange < SETTLE_MS;
    const raster = !pt || crystal;
    if (raster || busy) {
      if (!converged) renderer.render(scene, view);
      if (raster && !busy) converged = true; // the ordinary render needs drawing only once when still
      return;
    }
    if (converged) return; // nothing to do: the canvas keeps the finished image
    focus();
    if (sceneDirty) {
      key.visible = flashLight.visible = false;
      pt.setScene(scene, view);
      key.visible = flashLight.visible = true;
      sceneDirty = camDirty = matDirty = false;
      ptStart = t;
    }
    if (matDirty) { pt.updateMaterials(); matDirty = false; ptStart = t; }
    if (camDirty) { pt.updateCamera(); camDirty = false; ptStart = t; }
    pt.renderSample();
    if (t - ptStart > SLOW_MS && pt.samples < 4) {
      console.info('[flashnack] path tracing is too slow here; drawing the ordinary way');
      pt.dispose(); pt = null;
      renderer.render(scene, view);
      converged = true;
      return;
    }
    if (pt.samples >= maxSamples || t - ptStart > MAX_MS) converged = true;
  }
  function setRunning(on) {
    if (on === running) return;
    running = on;
    if (on) { ptStart = performance.now(); raf = requestAnimationFrame(frame); } else cancelAnimationFrame(raf);
  }
  function wake() {
    if (!dormant) return;
    dormant = false;
    renderer.domElement.style.opacity = '1';
    setRunning(onScreen && !document.hidden);
  }

  function resize() {
    const w = container.clientWidth || 300, h = container.clientHeight || 200;
    renderer.setSize(w, h, false);
    view.aspect = w / h;
    // Fit the camera body to narrow views.
    const d = HERO.position.distanceTo(HERO.target);
    const dir = view.position.clone().sub(controls.target).normalize();
    view.position.copy(controls.target).addScaledVector(dir, Math.max(d, d * 1.45 / view.aspect));
    view.updateProjectionMatrix();
    if (pt) pt.renderScale = Math.min(1, Math.sqrt(1.4e6 / (w * h * renderer.getPixelRatio() ** 2)));
    changed('camera');
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  // Only draw while it is on screen and the tab is visible.
  let onScreen = true;
  const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; setRunning(!dormant && onScreen && !document.hidden); });
  io.observe(container);
  const onVis = () => setRunning(!dormant && onScreen && !document.hidden);
  document.addEventListener('visibilitychange', onVis);
  resize();
  setRunning(!dormant);

  // ---- actions --------------------------------------------------------------------------
  function shoot() {
    shutterAnim = performance.now();
    changed('scene');
    if (!state.left) { sounds.tick(); status('The roll is full. Roll the winder to load a new one.'); return; }
    if (!state.wound) { sounds.tick(); status('Roll the winder (top right at the back) to advance the film first.'); return; }
    sounds.shutter();
    if (state.flash && state.charged) {
      flashUntil = performance.now() + 220;
      state.charged = false;
      opts.onFlash?.();
      charge();
    }
    state.left -= 1;
    state.wound = false;
    cam.showCount(state.left, false);
    changed('material');
    status(state.left ? `${state.left} left. Roll the winder for the next frame.` : 'That was the last frame of the roll.');
    opts.onShot?.(state);
  }
  function charge() {
    clearTimeout(chargeTimer);
    blinkUntil = performance.now() + 1400;
    sounds.whine(1400);
    chargeTimer = setTimeout(() => { if (state.flash) { state.charged = true; status('Flash ready.'); } }, 1400);
  }
  function toggleFlash() {
    state.flash = !state.flash;
    cam.setFlashSwitch(state.flash);
    changed('scene');
    sounds.tick();
    if (state.flash) { state.charged = false; charge(); status('Flash on: charging…'); } else { clearTimeout(chargeTimer); state.charged = false; status('Flash off.'); }
  }
  function wind(deltaRad) {
    cam.parts.winder.rotation.y += deltaRad;
    changed('scene');
    const before = Math.floor(state.windAngle / 0.5);
    state.windAngle += Math.abs(deltaRad);
    if (Math.floor(state.windAngle / 0.5) !== before) sounds.tick();
    const needed = state.left ? Math.PI * 1.2 : Math.PI * 4;
    if (state.windAngle >= needed) {
      state.windAngle = 0;
      if (!state.left) { state.left = ROLL; state.wound = true; cam.showCount(state.left); changed('material'); status(`New roll loaded: ${ROLL} frames.`); }
      else if (!state.wound) { state.wound = true; status('Ready.'); }
    }
  }

  // ---- picking --------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const pickables = [cam.parts.shutter, cam.parts.knob, cam.parts.winder];
  function pick(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, view);
    const hit = ray.intersectObject(cam.group, true).find((h) => h.object.visible);
    return hit && pickables.includes(hit.object) ? hit.object.userData.action : null;
  }
  const el = renderer.domElement;
  let down = null, winding = null;
  el.addEventListener('pointerdown', (e) => {
    wake();
    down = { x: e.clientX, y: e.clientY };
    if (opts.interactive && pick(e) === 'winder') {
      winding = { x: e.clientX };
      controls.enabled = false;
      el.setPointerCapture(e.pointerId);
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (winding) { wind((e.clientX - winding.x) * 0.03); winding.x = e.clientX; return; }
    if (opts.interactive) el.style.cursor = pick(e) ? 'pointer' : 'grab';
  });
  el.addEventListener('pointerup', (e) => {
    const moved = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    if (winding) { winding = null; controls.enabled = true; if (!moved) wind(Math.PI * 0.6); down = null; return; }
    down = null;
    if (moved) return;
    if (!opts.interactive) { opts.onClick?.(); return; }
    const a = pick(e);
    if (a === 'shutter') shoot();
    else if (a === 'flash') toggleFlash();
  });

  return {
    state,
    shoot, toggleFlash, wind,
    setColourway: (id) => { const cw = cam.setColourway(id); crystal = isCrystal(id); changed('scene'); wake(); return cw; },
    renderer,
    pathTracing: () => !!pt && !crystal,
    samples: () => pt?.samples ?? 0,
    converged: () => converged,
    dispose() {
      setRunning(false);
      clearTimeout(chargeTimer);
      ro.disconnect(); io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      controls.dispose();
      cam.dispose();
      pt?.dispose();
      floor.geometry.dispose(); floor.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
