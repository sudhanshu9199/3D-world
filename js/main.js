import * as THREE from 'https://esm.sh/three@0.170.0';
import { createStudioScene, frameWordForViewport } from './sceneSetup.js?v=30';
import { buildJellyWordGeometries } from './jellyGeometry.js?v=30';
import { createJellyLetterMaterial } from './jellyMaterial.js?v=30';
import { JellyPhysicsSystem } from './jellyPhysics.js?v=30';
import { evalIslandElevation, evalEarthCurvatureY, ISLAND_CENTER, TOWN_CENTER } from './islandSurface.js?v=30';
import { HERO_X, HERO_Z, ENTRY_X, AVE_X, CROSS_Z, HERO_BOUNDS } from './modernCity.js?v=30';
import { createWorldActions } from './worldActions.js?v=30';
import { A2ARegistry } from './a2aRegistry.js?v=30';
import { AIBrainManager } from './aiBrain.js?v=30';
import { createAICitizensSystem } from './aiAgents.js?v=30';

async function init() {
  const container = document.getElementById('canvas-container');
  const loadingOverlay = document.getElementById('loading-overlay');
  const returnSkyBtn = document.getElementById('return-sky-btn');
  const exitBuildingBtn = document.getElementById('exit-building-btn');
  const dayNightBtn = document.getElementById('day-night-btn');
  const worldDirBtn = document.getElementById('world-dir-btn');
  const worldDirMenu = document.getElementById('world-dir-menu');
  const autoCycleBtn = document.getElementById('auto-cycle-btn');
  const proximityPrompt = document.getElementById('proximity-prompt');

  const {
    renderer,
    scene,
    camera,
    controls,
    islandMesh,
    cityGroup,
    trafficSystem,
    villageTargets,
    toggleVillageDetails,
    updateSky,
    dispose: disposeScene,
  } = createStudioScene(container);

  const wordGroup = new THREE.Group();
  scene.add(wordGroup);

  const { letters, totalWidth, maxHeight } = await buildJellyWordGeometries('SUDHANSHU');

  const letterMeshes = letters.map((item) => {
    const material = createJellyLetterMaterial(item.height * 0.5);
    const mesh = new THREE.Mesh(item.geometry, material);
    mesh.position.set(item.x, 0, 0);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.userData.letterIndex = item.index;
    wordGroup.add(mesh);
    return mesh;
  });

  const physics = new JellyPhysicsSystem(letterMeshes);

  // Initial responsive camera framing
  camera.position.set(0, 1.15, 13.5);
  frameWordForViewport(camera, controls, totalWidth, maxHeight);

  // Hide loading overlay smoothly once geometry & shaders are ready
  loadingOverlay.classList.add('hidden');

  // Camera landing / sky-return / building-entry / first-person ground-look state
  camera.rotation.order = 'YXZ';
  let isLanded = false;
  let isInsideBuilding = false;
  let isOnRooftop = false;
  const savedSkyPose = {
    position: new THREE.Vector3(),
    target: new THREE.Vector3(),
  };
  const groundLook = {
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
    active: false,
    pointerId: null,
    lastX: 0,
    lastY: 0,
  };
  const lookDirScratch = new THREE.Vector3();
  const syncControlsTargetFromLook = () => {
    camera.getWorldDirection(lookDirScratch);
    controls.target.copy(camera.position).addScaledVector(lookDirScratch, 4.0);
  };
  const camTransition = {
    active: false,
    elapsed: 0,
    duration: 1.85,
    mode: 'land', // 'land' | 'sky' | 'enter' | 'exit'
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
    startTarget: new THREE.Vector3(),
    endTarget: new THREE.Vector3(),
    arcHeight: 0,
  };

  function setLandedUI(landed) {
    isLanded = landed;
    if (returnSkyBtn) {
      returnSkyBtn.classList.toggle('visible', landed);
    }
  }

  function setInsideUI(inside) {
    isInsideBuilding = inside;
    if (exitBuildingBtn) {
      exitBuildingBtn.innerHTML = isOnRooftop ? '&#x2193; Lobby (Elevator)' : '&#x2190; Exit Building';
      exitBuildingBtn.classList.toggle('visible', inside || isOnRooftop);
    }
  }

  function setRooftopUI(onRooftop) {
    isOnRooftop = onRooftop;
    if (exitBuildingBtn) {
      exitBuildingBtn.innerHTML = onRooftop ? '&#x2193; Lobby (Elevator)' : '&#x2190; Exit Building';
      exitBuildingBtn.classList.toggle('visible', onRooftop || isInsideBuilding);
    }
  }

  function startElevatorToRooftopTransition() {
    if (!isLanded && !camTransition.active) {
      savedSkyPose.position.copy(camera.position);
      savedSkyPose.target.copy(controls.target);
    } else if (isLanded) {
      syncControlsTargetFromLook();
    }

    const terraceBaseY = evalEarthCurvatureY(HERO_X, -12.6) + evalIslandElevation(HERO_X, -12.6) + 0.40;
    const roofPos = new THREE.Vector3(HERO_X, terraceBaseY + 5.18, HERO_Z + 0.72);
    const roofTarget = new THREE.Vector3(HERO_X - 1.5, terraceBaseY + 3.65, HERO_Z + 8.5);

    camTransition.active = true;
    camTransition.elapsed = 0;
    camTransition.duration = 1.65;
    camTransition.mode = 'rooftop';
    camTransition.startPos.copy(camera.position);
    camTransition.endPos.copy(roofPos);
    camTransition.startTarget.copy(controls.target);
    camTransition.endTarget.copy(roofTarget);
    camTransition.arcHeight = 0.45;

    setInsideUI(false);
    controls.enabled = false;
  }

  function startLandingTransition(hitPoint) {
    if (!isLanded && !camTransition.active) {
      savedSkyPose.position.copy(camera.position);
      savedSkyPose.target.copy(controls.target);
    } else if (isLanded) {
      syncControlsTargetFromLook();
    }

    // Orient landing view along the coastline toward the bay & sunlit ocean horizon
    const outward = new THREE.Vector3(
      hitPoint.x - ISLAND_CENTER.x,
      0,
      hitPoint.z - ISLAND_CENTER.y
    );
    if (outward.lengthSq() < 0.01) {
      outward.set(0.6, 0, 0.8);
    } else {
      outward.normalize();
    }
    const tangent = new THREE.Vector3(-outward.z, 0, outward.x);
    const camForward = new THREE.Vector3(
      hitPoint.x - camera.position.x,
      0,
      hitPoint.z - camera.position.z
    ).normalize();
    if (tangent.dot(camForward) < 0) tangent.negate();

    const viewDir = tangent.multiplyScalar(0.72).addScaledVector(outward, 0.36).normalize();
    let landTarget;
    let landPos;

    if (hitPoint.x > -4.6 && hitPoint.x < 9.8 && hitPoint.z > -22.5 && hitPoint.z < -2.4) {
      // Dedicated elevated 3/4 Hero Building, Entry Path & West Parking Area framing
      const focusY = evalEarthCurvatureY(HERO_X, -13.5) + evalIslandElevation(HERO_X, -13.5);
      const vantageY = evalEarthCurvatureY(HERO_X + 2.95, -2.25) + evalIslandElevation(HERO_X + 2.95, -2.25);
      landTarget = new THREE.Vector3(HERO_X - 0.35, focusY + 1.45, -13.4);
      landPos = new THREE.Vector3(HERO_X + 2.95, vantageY + 3.35, -2.15);
    } else {
      if (hitPoint.x >= 9.8 && hitPoint.z > -24 && hitPoint.z < -2) {
        // Frame the Main Avenue perspective cleanly when landing along the East Boulevard
        viewDir.set(-0.20, 0, -0.98).normalize();
      }
      landTarget = new THREE.Vector3(
        hitPoint.x + viewDir.x * 2.2,
        hitPoint.y + 0.85,
        hitPoint.z + viewDir.z * 2.2
      );
      landPos = new THREE.Vector3(
        hitPoint.x - viewDir.x * 3.6,
        hitPoint.y + 2.05,
        hitPoint.z - viewDir.z * 3.6
      );
    }

    camTransition.active = true;
    camTransition.elapsed = 0;
    camTransition.duration = isLanded ? 1.15 : 1.85;
    camTransition.mode = 'land';
    camTransition.startPos.copy(camera.position);
    camTransition.endPos.copy(landPos);
    camTransition.startTarget.copy(controls.target);
    camTransition.endTarget.copy(landTarget);
    camTransition.arcHeight = isLanded ? 1.2 : 2.8;

    setInsideUI(false);
    controls.enabled = false;
  }

  function startEnterBuildingTransition() {
    if (!isLanded && !camTransition.active) {
      savedSkyPose.position.copy(camera.position);
      savedSkyPose.target.copy(controls.target);
    } else if (isLanded) {
      syncControlsTargetFromLook();
    }

    const lobbyFloorY = evalEarthCurvatureY(HERO_X, -12.6) + evalIslandElevation(HERO_X, -12.6) + 0.40;
    const insidePos = new THREE.Vector3(HERO_X + 0.20, lobbyFloorY + 0.46, HERO_Z + 1.18);
    const insideTarget = new THREE.Vector3(HERO_X - 0.48, lobbyFloorY + 0.44, HERO_Z - 0.45);

    camTransition.active = true;
    camTransition.elapsed = 0;
    camTransition.duration = isLanded ? 1.45 : 2.15;
    camTransition.mode = 'enter';
    camTransition.startPos.copy(camera.position);
    camTransition.endPos.copy(insidePos);
    camTransition.startTarget.copy(controls.target);
    camTransition.endTarget.copy(insideTarget);
    camTransition.arcHeight = isLanded ? 0.18 : 2.2;

    controls.enabled = false;
  }

  function startExitBuildingTransition() {
    if (!isInsideBuilding && !camTransition.active) return;
    if (isLanded) syncControlsTargetFromLook();

    const focusY = evalEarthCurvatureY(HERO_X, -13.5) + evalIslandElevation(HERO_X, -13.5);
    const vantageY = evalEarthCurvatureY(HERO_X + 2.95, -2.25) + evalIslandElevation(HERO_X + 2.95, -2.25);

    camTransition.active = true;
    camTransition.elapsed = 0;
    camTransition.duration = 1.45;
    camTransition.mode = 'exit';
    camTransition.startPos.copy(camera.position);
    camTransition.endPos.set(HERO_X + 2.95, vantageY + 3.25, -2.25);
    camTransition.startTarget.copy(controls.target);
    camTransition.endTarget.set(HERO_X + 0.05, focusY + 1.50, -13.5);
    camTransition.arcHeight = 0.22;

    setInsideUI(false);
    controls.enabled = false;
  }

  function startReturnToSky() {
    if (!isLanded && !camTransition.active) return;
    if (isLanded) syncControlsTargetFromLook();

    camTransition.active = true;
    camTransition.elapsed = 0;
    camTransition.duration = 1.65;
    camTransition.mode = 'sky';
    camTransition.startPos.copy(camera.position);
    camTransition.endPos.copy(savedSkyPose.position);
    camTransition.startTarget.copy(controls.target);
    camTransition.endTarget.copy(savedSkyPose.target);
    camTransition.arcHeight = 2.4;

    controls.enabled = false;
    setInsideUI(false);
    setLandedUI(false);
  }

  // Raycaster for double-click / double-tap jelly & island landing interaction
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function triggerFromClientCoords(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointer, camera);
    const letterHits = raycaster.intersectObjects(letterMeshes, false);

    if (letterHits.length > 0) {
      const hit = letterHits[0];
      const hitIndex = hit.object.userData.letterIndex;
      const localPoint = hit.object.worldToLocal(hit.point.clone());
      const localNormal = hit.face ? hit.face.normal.clone().normalize() : null;
      physics.triggerCapillaryWave(hitIndex, localPoint, localNormal);
      return;
    }

    const targets = [];
    if (islandMesh) targets.push(islandMesh);
    if (cityGroup) targets.push(cityGroup);
    if (villageTargets) targets.push(...villageTargets);
    if (targets.length > 0) {
      const landHits = raycaster.intersectObjects(targets, true);
      if (landHits.length > 0) {
        const hit = landHits[0];
        if (hit.object.userData && hit.object.userData.isElevator) {
          startElevatorToRooftopTransition();
          return;
        }
        if (hit.object.userData && hit.object.userData.isReceptionDesk) {
          if (worldDirMenu) {
            const next = !worldDirMenu.classList.contains('visible');
            worldDirMenu.classList.toggle('visible', next);
            if (worldDirBtn) worldDirBtn.setAttribute('aria-expanded', String(next));
          }
          return;
        }
        if (hit.object.userData && hit.object.userData.isEntryGate) {
          startEnterBuildingTransition();
          return;
        }
        if (hit.object.userData && hit.object.userData.villageInteract) {
          const info = hit.object.userData.villageInteract;
          if (toggleVillageDetails) toggleVillageDetails(info);
          if (!isLanded && !camTransition.active) {
            savedSkyPose.position.copy(camera.position);
            savedSkyPose.target.copy(controls.target);
          } else if (isLanded) {
            syncControlsTargetFromLook();
          }
          const vTarget = new THREE.Vector3(info.x, info.y + 0.55, info.z);
          const vPos = new THREE.Vector3(info.x + 2.6, info.y + 1.65, info.z + 3.2);
          camTransition.active = true;
          camTransition.elapsed = 0;
          camTransition.duration = isLanded ? 1.15 : 1.75;
          camTransition.mode = 'land';
          camTransition.startPos.copy(camera.position);
          camTransition.endPos.copy(vPos);
          camTransition.startTarget.copy(controls.target);
          camTransition.endTarget.copy(vTarget);
          camTransition.arcHeight = isLanded ? 0.65 : 2.2;
          setInsideUI(false);
          setRooftopUI(false);
          controls.enabled = false;
          return;
        }
        const elev = evalIslandElevation(hit.point.x, hit.point.z);
        // Only land on dry land / beach / hills / city buildings above sea level
        if (elev > 0.06) {
          startLandingTransition(hit.point);
        }
      }
    }
  }

  // Desktop double-click
  const onDoubleClick = (event) => {
    triggerFromClientCoords(event.clientX, event.clientY);
  };
  renderer.domElement.addEventListener('dblclick', onDoubleClick);

  // First-person ground look-around (drag/touch rotates viewing angle in place without moving camera)
  const onLookPointerDown = (event) => {
    if (!isLanded || camTransition.active) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    groundLook.active = true;
    groundLook.pointerId = event.pointerId;
    groundLook.lastX = event.clientX;
    groundLook.lastY = event.clientY;
  };
  const onLookPointerMove = (event) => {
    if (!groundLook.active || event.pointerId !== groundLook.pointerId || !isLanded || camTransition.active) return;
    const dx = event.clientX - groundLook.lastX;
    const dy = event.clientY - groundLook.lastY;
    groundLook.lastX = event.clientX;
    groundLook.lastY = event.clientY;
    const sens = event.pointerType === 'touch' ? 0.0052 : 0.0040;
    groundLook.targetYaw += dx * sens;
    groundLook.targetPitch = THREE.MathUtils.clamp(groundLook.targetPitch + dy * (sens * 0.85), -1.15, 1.25);
  };
  const onLookPointerEnd = (event) => {
    if (event.pointerId === groundLook.pointerId) {
      groundLook.active = false;
      groundLook.pointerId = null;
    }
  };
  renderer.domElement.addEventListener('pointerdown', onLookPointerDown);
  window.addEventListener('pointermove', onLookPointerMove);
  window.addEventListener('pointerup', onLookPointerEnd);
  window.addEventListener('pointercancel', onLookPointerEnd);

  // Mobile / touch double-tap support
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  const onPointerUp = (event) => {
    if (event.pointerType !== 'touch') return;
    const now = performance.now();
    const dx = event.clientX - lastTapX;
    const dy = event.clientY - lastTapY;
    if (now - lastTapTime < 320 && dx * dx + dy * dy < 900) {
      triggerFromClientCoords(event.clientX, event.clientY);
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = event.clientX;
      lastTapY = event.clientY;
    }
  };
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  // Day <-> Night cycle & optional continuous Time-of-Day orbit state
  let isNight = false;
  let nightMix = 0;
  let targetNightMix = 0;
  let isAutoCycle = false;
  let solarAngle = 0.48;

  function setAutoCycleUI(active) {
    isAutoCycle = active;
    if (autoCycleBtn) {
      autoCycleBtn.classList.toggle('active', active);
      autoCycleBtn.setAttribute('aria-pressed', String(active));
    }
  }

  function toggleDayNight() {
    setAutoCycleUI(false);
    isNight = !isNight;
    targetNightMix = isNight ? 1 : 0;
    if (dayNightBtn) {
      dayNightBtn.innerHTML = isNight ? '&#x2600;&#xFE0F; Day' : '&#x1F319; Night';
    }
  }

  const onAutoCycleClick = () => {
    const next = !isAutoCycle;
    if (next) {
      solarAngle = isNight ? 4.4 : 0.48;
    }
    setAutoCycleUI(next);
  };
  if (autoCycleBtn) {
    autoCycleBtn.addEventListener('click', onAutoCycleClick);
  }

  // Return-to-sky button, Exit-building button, Day/Night toggle & keyboard/walking controls
  const keysDown = new Set();
  let nearEntryTrigger = false;
  let nearGateTrigger = false;
  const walkFwd = new THREE.Vector3();
  const walkRight = new THREE.Vector3();
  const walkMove = new THREE.Vector3();

  const getWalkableGroundY = (x, z) => {
    const patioBaseY = evalEarthCurvatureY(HERO_X, -12.6) + evalIslandElevation(HERO_X, -12.6) + 0.04;
    const terraceY = patioBaseY + 0.36;

    if (isOnRooftop) {
      return terraceY + 4.82;
    }

    // Inside Grand Lobby or on Raised Lobby Terrace
    if (
      x >= HERO_BOUNDS.lobbyFloor.minX &&
      x <= HERO_BOUNDS.lobbyFloor.maxX &&
      z >= HERO_BOUNDS.lobbyFloor.minZ &&
      z <= HERO_BOUNDS.lobbyFloor.maxZ
    ) {
      return terraceY;
    }
    // Concrete Front Staircase (HERO_X + 0.52, width 1.72, z in [-15.65, -14.60])
    if (x >= HERO_X - 0.35 && x <= HERO_X + 1.40 && z >= -15.65 && z <= -14.55) {
      const t = Math.max(0, Math.min(1, (-14.55 - z) / 1.10));
      return patioBaseY + t * 0.36;
    }
    // Parallel ADA Wheelchair Ramp (x in [HERO_X - 1.90, HERO_X - 0.35], z in [-15.20, -14.42])
    if (x >= HERO_X - 1.90 && x <= HERO_X - 0.35 && z >= -15.22 && z <= -14.40) {
      const t = Math.max(0, Math.min(1, (x - (HERO_X - 1.90)) / 1.55));
      return patioBaseY + t * 0.36;
    }
    // Flagstone Entry Courtyard
    if (
      x >= HERO_BOUNDS.courtyard.minX &&
      x <= HERO_BOUNDS.courtyard.maxX &&
      z >= HERO_BOUNDS.courtyard.minZ &&
      z <= HERO_BOUNDS.courtyard.maxZ
    ) {
      return patioBaseY;
    }
    return evalEarthCurvatureY(x, z) + evalIslandElevation(x, z);
  };

  const isBlockedPosition = (x, z, inside) => {
    if (isOnRooftop) {
      return (
        x < HERO_BOUNDS.rooftop.minX ||
        x > HERO_BOUNDS.rooftop.maxX ||
        z < HERO_BOUNDS.rooftop.minZ ||
        z > HERO_BOUNDS.rooftop.maxZ
      );
    }
    if (inside) {
      // Keep inside Grand Lobby bounds & outside reception desk
      if (x < HERO_BOUNDS.lobbyWalk.minX || x > HERO_BOUNDS.lobbyWalk.maxX || z < HERO_BOUNDS.lobbyWalk.minZ) return true;
      if (z > HERO_BOUNDS.lobbyWalk.frontZ && (x < HERO_X - 0.65 || x > HERO_X + 0.65)) return true;
      if (x > HERO_X - 0.72 && x < HERO_X + 0.72 && z > -17.98 && z < -17.32) return true;
      return false;
    }
    // Water boundary: keep on dry island/coastline
    if (evalIslandElevation(x, z) < 0.08) return true;

    // Hero Civic Building exterior walls (allow walking straight through revolving doorway!)
    const inDoorway = x >= HERO_X - 0.60 && x <= HERO_X + 0.60;
    if (!inDoorway && x >= 1.05 && x <= 8.25 && z >= -18.95 && z <= -15.72) return true;
    if (x >= 1.05 && x <= 8.25 && z >= -18.95 && z <= -18.45) return true;

    // Left & Right Raised Stone Planters
    if (
      x >= HERO_BOUNDS.leftPlanter.minX &&
      x <= HERO_BOUNDS.leftPlanter.maxX &&
      z >= HERO_BOUNDS.leftPlanter.minZ &&
      z <= HERO_BOUNDS.leftPlanter.maxZ
    )
      return true;
    if (
      x >= HERO_BOUNDS.rightPlanter.minX &&
      x <= HERO_BOUNDS.rightPlanter.maxX &&
      z >= HERO_BOUNDS.rightPlanter.minZ &&
      z <= HERO_BOUNDS.rightPlanter.maxZ
    )
      return true;

    // Security Guard Booth & Center Median Island
    if (Math.abs(x - ENTRY_X) < 0.56 && Math.abs(z - (HERO_Z + 8.65)) < 1.15) return true;

    // Stone-Pier Wrought-Iron Fences
    if (z >= -8.55 && z <= -8.02) {
      if ((x >= 0.10 && x <= 2.90) || (x >= 6.40 && x <= 9.05)) return true;
    }
    return false;
  };

  // --- Living AI Civilization (3 Citizens + Ollama qwen2.5:3b + Persistent World Actions) ---
  const aiLogEl = document.getElementById('ai-log');
  const aiStatusPill = document.getElementById('ai-status-pill');
  const aiCitizenList = document.getElementById('ai-citizen-list');
  const aiWorldBtn = document.getElementById('ai-world-btn');
  const aiWorldPanel = document.getElementById('ai-world-panel');
  const aiDirectiveForm = document.getElementById('ai-directive-form');
  const aiTargetSelect = document.getElementById('ai-target-select');
  const aiDirectiveInput = document.getElementById('ai-directive-input');
  const aiPauseBtn = document.getElementById('ai-pause-btn');
  const aiResetBtn = document.getElementById('ai-reset-btn');
  const aiBubblesLayer = document.getElementById('ai-bubbles-layer');

  const logAIEvent = (msg) => {
    if (!aiLogEl) return;
    const row = document.createElement('div');
    row.textContent = msg;
    aiLogEl.appendChild(row);
    while (aiLogEl.children.length > 12) aiLogEl.removeChild(aiLogEl.firstChild);
    aiLogEl.scrollTop = aiLogEl.scrollHeight;
  };

  const setTimeOfDayFromAI = (mode) => {
    if (mode === 'cycle') {
      setAutoCycleUI(true);
    } else if (mode === 'night') {
      setAutoCycleUI(false);
      isNight = true;
      targetNightMix = 1;
      if (dayNightBtn) dayNightBtn.innerHTML = '&#x2600;&#xFE0F; Day';
    } else {
      setAutoCycleUI(false);
      isNight = false;
      targetNightMix = 0;
      if (dayNightBtn) dayNightBtn.innerHTML = '&#x1F319; Night';
    }
  };

  const worldActions = createWorldActions(scene, {
    setTimeOfDay: setTimeOfDayFromAI,
    villageTargets,
  });
  const a2aRegistry = new A2ARegistry({ onEvent: logAIEvent });
  const aiBrain = new AIBrainManager({ defaultModel: 'qwen2.5:3b' });

  const aiRegistryList = document.getElementById('ai-registry-list');
  const renderRegistryCards = () => {
    if (!aiRegistryList) return;
    aiRegistryList.innerHTML = '';
    for (const card of a2aRegistry.getAllCards()) {
      const el = document.createElement('div');
      el.className = 'ai-card-entry';
      el.innerHTML = `<strong>${card.name}</strong> · <span>${card.role}</span><small>Provider: ${card.provider} | Verified: ${card.verified ? 'Yes' : 'No'}</small><small>Skills: ${card.skills.map((s) => s.id).join(', ')}</small>`;
      aiRegistryList.appendChild(el);
    }
  };

  let aiCitizens = null;

  const renderCitizenRows = () => {
    if (!aiCitizenList || !aiCitizens) return;
    aiCitizenList.innerHTML = '';
    if (aiTargetSelect) aiTargetSelect.innerHTML = '';
    for (const c of aiCitizens.citizens) {
      if (aiTargetSelect) {
        const opt = document.createElement('option');
        opt.value = c.name;
        opt.textContent = c.name;
        aiTargetSelect.appendChild(opt);
      }
      const row = document.createElement('div');
      row.className = 'ai-citizen-row';
      row.innerHTML = `<div class="ai-citizen-meta"><strong>${c.name}</strong><small>${c.role}</small></div><button type="button">Follow</button>`;
      row.querySelector('button').addEventListener('click', () => {
        if (!isLanded && !camTransition.active) {
          savedSkyPose.position.copy(camera.position);
          savedSkyPose.target.copy(controls.target);
        }
        setInsideUI(false);
        setRooftopUI(false);
        camTransition.active = true;
        camTransition.elapsed = 0;
        camTransition.duration = 1.4;
        camTransition.mode = 'land';
        camTransition.startPos.copy(camera.position);
        camTransition.endPos.set(c.pos.x + 2.2, c.pos.y + 1.35, c.pos.z + 2.8);
        camTransition.startTarget.copy(controls.target);
        camTransition.endTarget.set(c.pos.x, c.pos.y + 0.55, c.pos.z);
        camTransition.arcHeight = isLanded ? 0.5 : 2.6;
        controls.enabled = false;
      });
      aiCitizenList.appendChild(row);
    }
  };

  aiCitizens = createAICitizensSystem({
    scene,
    brain: aiBrain,
    registry: a2aRegistry,
    worldActions,
    getGroundY: getWalkableGroundY,
    isBlockedPosition,
    bubblesContainer: aiBubblesLayer,
    onLogEvent: logAIEvent,
    onRegistryUpdated: () => {
      renderCitizenRows();
      renderRegistryCards();
    },
  });

  renderCitizenRows();
  renderRegistryCards();

  document.querySelectorAll('.ai-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ai-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.ai-tab-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const pane = document.getElementById(`ai-pane-${btn.dataset.tab}`);
      if (pane) pane.classList.add('active');
    });
  });

  const aiAdmitForm = document.getElementById('ai-admit-form');
  const a2aNameInput = document.getElementById('a2a-name-input');
  const a2aSkillInput = document.getElementById('a2a-skill-input');
  if (aiAdmitForm && a2aNameInput && a2aSkillInput) {
    aiAdmitForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = a2aNameInput.value.trim();
      const rawSkills = a2aSkillInput.value.split(',').map((s) => s.trim()).filter(Boolean);
      if (!name || rawSkills.length === 0) return;
      a2aRegistry.requestAdmission({
        id: `agent-${name.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString().slice(-4)}`,
        name,
        role: `${rawSkills[0]} Specialist`,
        provider: 'Ollama (qwen2.5:3b)',
        skills: rawSkills.map((s) => ({ id: s, name: s, tags: [s] })),
        security: { authType: 'verified-local', tokenRequired: false },
        shirtColor: '#a855f7',
      });
      a2aNameInput.value = '';
      a2aSkillInput.value = '';
    });
  }

  aiBrain.checkConnection().then((ok) => {
    if (aiStatusPill) {
      aiStatusPill.textContent = ok ? 'Ollama qwen2.5:3b' : 'Fallback Mode';
      aiStatusPill.classList.toggle('online', ok);
      aiStatusPill.classList.toggle('offline', !ok);
    }
    logAIEvent(ok ? 'Connected to Ollama (qwen2.5:3b).' : 'Ollama offline — using autonomous fallback.');
  });

  if (aiWorldBtn && aiWorldPanel) {
    aiWorldBtn.addEventListener('click', () => {
      const open = !aiWorldPanel.classList.contains('visible');
      aiWorldPanel.classList.toggle('visible', open);
      aiWorldBtn.classList.toggle('active', open);
      aiWorldBtn.setAttribute('aria-expanded', String(open));
    });
  }
  if (aiDirectiveForm && aiDirectiveInput && aiTargetSelect) {
    aiDirectiveForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = aiDirectiveInput.value.trim();
      if (!text) return;
      aiCitizens.giveDirective(aiTargetSelect.value, text);
      aiDirectiveInput.value = '';
    });
  }
  if (aiPauseBtn) {
    aiPauseBtn.addEventListener('click', () => {
      const next = !aiCitizens.isPaused();
      aiCitizens.setPaused(next);
      aiPauseBtn.textContent = next ? 'Resume AI' : 'Pause AI';
    });
  }
  if (aiResetBtn) {
    aiResetBtn.addEventListener('click', () => {
      worldActions.resetWorld();
      logAIEvent('Reset all AI-built objects.');
    });
  }

  const updateGroundWalking = (rawDt) => {
    if (!isLanded || camTransition.active) return;
    const dt = Math.min(rawDt, 0.05);

    const fInput = (keysDown.has('KeyW') || keysDown.has('ArrowUp') ? 1 : 0) -
      (keysDown.has('KeyS') || keysDown.has('ArrowDown') ? 1 : 0);
    const rInput = (keysDown.has('KeyD') || keysDown.has('ArrowRight') ? 1 : 0) -
      (keysDown.has('KeyA') || keysDown.has('ArrowLeft') ? 1 : 0);
    if (fInput === 0 && rInput === 0) return;

    camera.getWorldDirection(walkFwd);
    walkFwd.y = 0;
    if (walkFwd.lengthSq() < 1e-5) walkFwd.set(0, 0, -1);
    walkFwd.normalize();
    walkRight.set(-walkFwd.z, 0, walkFwd.x);

    walkMove.set(0, 0, 0)
      .addScaledVector(walkFwd, fInput)
      .addScaledVector(walkRight, rInput);
    if (walkMove.lengthSq() < 1e-5) return;
    walkMove.normalize();

    const sprint = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 1.55 : 1.0;
    const speed = (isInsideBuilding ? 2.1 : isOnRooftop ? 2.6 : 4.0) * sprint;
    const stepX = walkMove.x * speed * dt;
    const stepZ = walkMove.z * speed * dt;

    // Axis-separated collision slide
    let curX = camera.position.x;
    let curZ = camera.position.z;
    let dx = 0;
    let dz = 0;
    if (!isBlockedPosition(curX + stepX, curZ, isInsideBuilding)) {
      curX += stepX;
      dx = stepX;
    }
    if (!isBlockedPosition(curX, curZ + stepZ, isInsideBuilding)) {
      curZ += stepZ;
      dz = stepZ;
    }

    // Seamless transition when walking directly through the revolving glass door
    if (!isInsideBuilding && curZ < -15.88 && curX >= HERO_X - 0.60 && curX <= HERO_X + 0.60) {
      setInsideUI(true);
      controls.minDistance = 0.22;
      controls.maxDistance = 1.85;
    } else if (isInsideBuilding && curZ > -15.80 && curX >= HERO_X - 0.65 && curX <= HERO_X + 0.65) {
      setInsideUI(false);
      controls.minDistance = 2.0;
      controls.maxDistance = 42.0;
    }

    const groundY = getWalkableGroundY(curX, curZ);
    const eyeH = isInsideBuilding ? 0.46 : isOnRooftop ? 0.42 : 1.15;
    const targetEyeY = groundY + eyeH;
    const dy = (targetEyeY - camera.position.y) * Math.min(1, dt * 10.0);

    camera.position.set(curX, camera.position.y + dy, curZ);
    controls.target.x += dx;
    controls.target.z += dz;
    controls.target.y += dy;
  };

  let nearElevatorTrigger = false;
  let nearDeskTrigger = false;

  const updateProximityTriggers = () => {
    if (!isLanded || camTransition.active) {
      if (proximityPrompt) proximityPrompt.classList.remove('visible');
      if (trafficSystem) trafficSystem.gateController.setPedestrianNear(false);
      nearEntryTrigger = false;
      nearGateTrigger = false;
      nearElevatorTrigger = false;
      nearDeskTrigger = false;
      return;
    }

    const distDoor = Math.hypot(camera.position.x - HERO_X, camera.position.z - (HERO_Z + 1.46));
    const distGate = Math.hypot(camera.position.x - ENTRY_X, camera.position.z - (HERO_Z + 8.65));
    const distElevator = Math.hypot(camera.position.x - (HERO_X - 2.3), camera.position.z - (HERO_Z - 1.15));
    const distDesk = Math.hypot(camera.position.x - HERO_X, camera.position.z - (HERO_Z - 0.38));

    nearEntryTrigger = !isOnRooftop && distDoor < 2.25;
    nearGateTrigger = !isInsideBuilding && !isOnRooftop && distGate < 2.35;
    nearElevatorTrigger = isInsideBuilding && distElevator < 1.55;
    nearDeskTrigger = isInsideBuilding && distDesk < 1.35;

    if (trafficSystem) {
      trafficSystem.gateController.setPedestrianNear(nearGateTrigger);
    }

    if (proximityPrompt) {
      if (isOnRooftop) {
        proximityPrompt.textContent = 'Rooftop Terrace  •  Press E or ↓ Lobby to Return';
        proximityPrompt.classList.add('visible');
      } else if (nearElevatorTrigger) {
        proximityPrompt.textContent = 'Press E or Double-Click Elevator for Rooftop Terrace';
        proximityPrompt.classList.add('visible');
      } else if (nearDeskTrigger) {
        proximityPrompt.textContent = 'Click Reception Desk or Press E for World Directory';
        proximityPrompt.classList.add('visible');
      } else if (isInsideBuilding && nearEntryTrigger) {
        proximityPrompt.textContent = 'Press E to Exit Building  •  WASD / Arrows to Walk';
        proximityPrompt.classList.add('visible');
      } else if (!isInsideBuilding && (nearEntryTrigger || nearGateTrigger)) {
        proximityPrompt.textContent = 'Press E or Double-Click Gate to Enter Building';
        proximityPrompt.classList.add('visible');
      } else {
        proximityPrompt.classList.remove('visible');
      }
    }
  };

  const closeWorldDir = () => {
    if (worldDirMenu) worldDirMenu.classList.remove('visible');
    if (worldDirBtn) worldDirBtn.setAttribute('aria-expanded', 'false');
  };

  const jumpToLandmark = (dest) => {
    closeWorldDir();
    if (dest === 'sky') {
      if (isLanded) startReturnToSky();
      return;
    }
    if (dest === 'lobby') {
      setRooftopUI(false);
      startEnterBuildingTransition();
      return;
    }
    if (dest === 'rooftop') {
      startElevatorToRooftopTransition();
      return;
    }
    if (dest === 'hero') {
      startLandingTransition(new THREE.Vector3(HERO_X, 0, HERO_Z + 4.0));
      return;
    }
    if (dest === 'boulevard') {
      const by = evalEarthCurvatureY(AVE_X, -5.0) + evalIslandElevation(AVE_X, -5.0);
      startLandingTransition(new THREE.Vector3(AVE_X, by, -5.0));
      return;
    }
    if (dest === 'village') {
      if (!isLanded && !camTransition.active) {
        savedSkyPose.position.copy(camera.position);
        savedSkyPose.target.copy(controls.target);
      } else if (isLanded) {
        syncControlsTargetFromLook();
      }
      const wy = evalEarthCurvatureY(TOWN_CENTER.x, TOWN_CENTER.y) + evalIslandElevation(TOWN_CENTER.x, TOWN_CENTER.y);
      camTransition.active = true;
      camTransition.elapsed = 0;
      camTransition.duration = isLanded ? 1.25 : 1.85;
      camTransition.mode = 'land';
      camTransition.startPos.copy(camera.position);
      camTransition.endPos.set(TOWN_CENTER.x + 3.4, wy + 1.85, TOWN_CENTER.y + 3.8);
      camTransition.startTarget.copy(controls.target);
      camTransition.endTarget.set(TOWN_CENTER.x - 0.5, wy + 0.55, TOWN_CENTER.y - 0.6);
      camTransition.arcHeight = isLanded ? 1.1 : 2.6;
      setInsideUI(false);
      setRooftopUI(false);
      controls.enabled = false;
      return;
    }
    if (dest === 'coast') {
      const cx = -18.0;
      const cz = 8.0;
      const cy = evalEarthCurvatureY(cx, cz) + Math.max(0.25, evalIslandElevation(cx, cz));
      startLandingTransition(new THREE.Vector3(cx, cy, cz));
    }
  };

  const onWorldDirToggle = (e) => {
    e.stopPropagation();
    if (!worldDirMenu) return;
    const next = !worldDirMenu.classList.contains('visible');
    worldDirMenu.classList.toggle('visible', next);
    if (worldDirBtn) worldDirBtn.setAttribute('aria-expanded', String(next));
  };
  const onWorldDirMenuClick = (e) => {
    const btn = e.target.closest('button[data-dest]');
    if (btn) jumpToLandmark(btn.dataset.dest);
  };
  const onDocClickCloseDir = (e) => {
    if (worldDirMenu && worldDirMenu.classList.contains('visible')) {
      if (!worldDirMenu.contains(e.target) && e.target !== worldDirBtn) {
        closeWorldDir();
      }
    }
  };
  if (worldDirBtn) worldDirBtn.addEventListener('click', onWorldDirToggle);
  if (worldDirMenu) worldDirMenu.addEventListener('click', onWorldDirMenuClick);
  document.addEventListener('click', onDocClickCloseDir);

  const onReturnClick = () => startReturnToSky();
  const onExitBuildingClick = () => {
    if (isOnRooftop) {
      setRooftopUI(false);
      startEnterBuildingTransition();
    } else {
      startExitBuildingTransition();
    }
  };
  const onDayNightClick = () => toggleDayNight();
  const onKeyDown = (event) => {
    if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'SELECT')) return;
    keysDown.add(event.code);
    if (event.key === 'Escape') {
      if (isOnRooftop) {
        setRooftopUI(false);
        startEnterBuildingTransition();
      } else if (isInsideBuilding) {
        startExitBuildingTransition();
      } else if (isLanded) {
        startReturnToSky();
      }
    } else if (event.key === 'n' || event.key === 'N') {
      toggleDayNight();
    } else if ((event.key === 'e' || event.key === 'E') && isLanded && !camTransition.active) {
      if (isOnRooftop) {
        setRooftopUI(false);
        startEnterBuildingTransition();
      } else if (nearElevatorTrigger) {
        startElevatorToRooftopTransition();
      } else if (nearDeskTrigger && worldDirMenu) {
        const next = !worldDirMenu.classList.contains('visible');
        worldDirMenu.classList.toggle('visible', next);
        if (worldDirBtn) worldDirBtn.setAttribute('aria-expanded', String(next));
      } else if (isInsideBuilding && nearEntryTrigger) {
        startExitBuildingTransition();
      } else if (!isInsideBuilding && (nearEntryTrigger || nearGateTrigger)) {
        startEnterBuildingTransition();
      }
    }
  };
  const onKeyUp = (event) => {
    keysDown.delete(event.code);
  };
  const onBlur = () => {
    keysDown.clear();
  };
  if (returnSkyBtn) {
    returnSkyBtn.addEventListener('click', onReturnClick);
  }
  if (exitBuildingBtn) {
    exitBuildingBtn.addEventListener('click', onExitBuildingClick);
  }
  if (dayNightBtn) {
    dayNightBtn.addEventListener('click', onDayNightClick);
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // Responsive resize
  const onResize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(w, h);
    if (!isLanded && !camTransition.active) {
      frameWordForViewport(camera, controls, totalWidth, maxHeight);
    }
  };
  window.addEventListener('resize', onResize);

  // Animation loop
  let rafId = 0;
  let lastTime = performance.now();

  const animate = (now) => {
    rafId = requestAnimationFrame(animate);
    const dt = (now - lastTime) * 0.001;
    lastTime = now;

    if (camTransition.active) {
      camTransition.elapsed += Math.min(dt, 0.05);
      const rawT = Math.min(camTransition.elapsed / camTransition.duration, 1);
      // Quintic smootherstep for buttery acceleration & deceleration
      const s = rawT * rawT * rawT * (rawT * (6 * rawT - 15) + 10);
      const arc = Math.sin(rawT * Math.PI) * camTransition.arcHeight;

      camera.position.lerpVectors(camTransition.startPos, camTransition.endPos, s);
      camera.position.y += arc;
      controls.target.lerpVectors(camTransition.startTarget, camTransition.endTarget, s);

      if (rawT >= 1) {
        camTransition.active = false;
        if (
          camTransition.mode === 'enter' ||
          camTransition.mode === 'land' ||
          camTransition.mode === 'exit' ||
          camTransition.mode === 'rooftop'
        ) {
          controls.enabled = false;
          lookDirScratch.subVectors(camTransition.endTarget, camTransition.endPos).normalize();
          groundLook.yaw = groundLook.targetYaw = Math.atan2(-lookDirScratch.x, -lookDirScratch.z);
          groundLook.pitch = groundLook.targetPitch = Math.asin(THREE.MathUtils.clamp(lookDirScratch.y, -0.95, 0.95));
          camera.rotation.set(groundLook.pitch, groundLook.yaw, 0, 'YXZ');
          setLandedUI(true);
          setInsideUI(camTransition.mode === 'enter');
          setRooftopUI(camTransition.mode === 'rooftop');
        } else {
          controls.enabled = true;
          controls.minDistance = 6.5;
          controls.maxDistance = 28.0;
          controls.minPolarAngle = Math.PI * 0.16;
          controls.maxPolarAngle = Math.PI * 0.60;
          setInsideUI(false);
          setRooftopUI(false);
          frameWordForViewport(camera, controls, totalWidth, maxHeight);
        }
      }
    }

    // Optional continuous Dawn -> Day -> Sunset -> Night solar/lunar orbit
    if (isAutoCycle) {
      solarAngle = (solarAngle + Math.min(dt, 0.05) * ((Math.PI * 2) / 48)) % (Math.PI * 2);
      const sunElev = Math.sin(solarAngle) * 0.56;
      targetNightMix = THREE.MathUtils.smoothstep(-sunElev, -0.10, 0.16);
      const nowNight = targetNightMix > 0.5;
      if (nowNight !== isNight) {
        isNight = nowNight;
        if (dayNightBtn) {
          dayNightBtn.innerHTML = isNight ? '&#x2600;&#xFE0F; Day' : '&#x1F319; Night';
        }
      }
    }

    // Smoothly transition Day <-> Night atmosphere
    if (Math.abs(nightMix - targetNightMix) > 0.0005) {
      const alpha = 1 - Math.exp(-Math.min(dt, 0.05) * 2.1);
      nightMix = THREE.MathUtils.lerp(nightMix, targetNightMix, alpha);
    } else {
      nightMix = targetNightMix;
    }

    if (isLanded && !camTransition.active) {
      const lookAlpha = 1 - Math.exp(-Math.min(dt, 0.05) * 14.0);
      groundLook.yaw += (groundLook.targetYaw - groundLook.yaw) * lookAlpha;
      groundLook.pitch += (groundLook.targetPitch - groundLook.pitch) * lookAlpha;
      camera.rotation.set(groundLook.pitch, groundLook.yaw, 0, 'YXZ');
      updateGroundWalking(dt);
    } else {
      controls.update();
    }
    updateProximityTriggers();
    physics.update(dt);
    aiCitizens.update(dt, now * 0.001, camera, nightMix);
    updateSky(now * 0.001, camera, nightMix, Math.min(dt, 0.05), isAutoCycle ? solarAngle : null);
    renderer.render(scene, camera);
  };
  rafId = requestAnimationFrame(animate);

  // Clean resource disposal
  const cleanup = () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    if (returnSkyBtn) {
      returnSkyBtn.removeEventListener('click', onReturnClick);
    }
    if (exitBuildingBtn) {
      exitBuildingBtn.removeEventListener('click', onExitBuildingClick);
    }
    if (dayNightBtn) {
      dayNightBtn.removeEventListener('click', onDayNightClick);
    }
    if (autoCycleBtn) {
      autoCycleBtn.removeEventListener('click', onAutoCycleClick);
    }
    if (worldDirBtn) worldDirBtn.removeEventListener('click', onWorldDirToggle);
    if (worldDirMenu) worldDirMenu.removeEventListener('click', onWorldDirMenuClick);
    document.removeEventListener('click', onDocClickCloseDir);
    renderer.domElement.removeEventListener('dblclick', onDoubleClick);
    renderer.domElement.removeEventListener('pointerdown', onLookPointerDown);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointermove', onLookPointerMove);
    window.removeEventListener('pointerup', onLookPointerEnd);
    window.removeEventListener('pointercancel', onLookPointerEnd);
    for (const mesh of letterMeshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    aiCitizens.dispose();
    worldActions.dispose();
    disposeScene();
  };
  window.addEventListener('beforeunload', cleanup, { once: true });
}

init().catch((err) => {
  console.error('Failed to initialize 3D Jelly Typography:', err);
  const overlay = document.getElementById('loading-overlay');
  if (overlay) {
    overlay.innerHTML = '<span>Unable to load 3D scene. Please refresh.</span>';
  }
});
