import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { TeleTrack } from "../../show/tele.ts";
import { Transport } from "../../show/transport.ts";
import { wordAt, type SungWords } from "../../show/words.ts";
import { VoiceModel } from "../analysis.ts";
import { getModel } from "../useModel.ts";
import { Rig } from "../../rig/rig.ts";
import { pose } from "../../rig/pose.ts";
import { wearHead, type RigHead } from "../../rig/head.ts";
import { RigView } from "../../rig/view.ts";
import rigUrl from "../../rig/body.rig.bin?url";

export interface ChoirVoice {
  name: string;
  track: TeleTrack;
  words: SungWords | null;
}

interface Props {
  title: string;
  bpm?: number;
  downbeat?: number;
  voices: ChoirVoice[];
  transport: Transport;
}

interface Singer {
  group: THREE.Group;
  rig: Rig;
  head: RigHead;
  view: RigView;
  skinned: Float32Array;
  baseX: number;
  baseY: number;
  baseZ: number;
  phase: number;
  track: TeleTrack;
  words: SungWords | null;
  name: string;
}

interface StageLights {
  beams: THREE.Mesh[];
  stars: THREE.Points;
}

/** Build just the bow tie and sheet music folder (the tuxedo itself is painted onto the RigView skin) */
function makeAccessories(rig: Rig): { group: THREE.Group; folder: THREE.Mesh } {
  const g = new THREE.Group();
  const tieMat = new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.3, metalness: 0.4 });
  const paperMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.85, side: THREE.DoubleSide });
  const rc = rig.header.rimShape.centre;

  // Bow tie right at the collar in rig (+X facing) space
  const tie = new THREE.Group();
  tie.position.set(rc[0] + 7.2, rc[1] - 5.2, 0);
  tie.rotation.y = Math.PI / 2;
  const knot = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.8, 1.8), tieMat);
  tie.add(knot);
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.ConeGeometry(2.2, 4.4, 3), tieMat);
    wing.rotation.z = side * (Math.PI / 2);
    wing.position.set(side * 2.5, 0, 0);
    tie.add(wing);
  }
  g.add(tie);

  const folder = new THREE.Mesh(new THREE.BoxGeometry(28, 19, 1.2), paperMat);
  folder.rotation.y = Math.PI / 2;
  folder.rotation.order = "YXZ";
  folder.rotation.x = -0.55;
  g.add(folder);

  return { group: g, folder };
}

function makeGlowTexture(inner: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.45, outer);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/** Build the curved choir stage, riser, spotlights, and atmospheric backdrop */
function makeStage(): { group: THREE.Group; lights: StageLights } {
  const g = new THREE.Group();
  const stageMat = new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.55, metalness: 0.2 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xd4a44a, emissive: 0x3b2a0a, roughness: 0.35, metalness: 0.6 });

  const floor = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 0.16, 48), stageMat);
  floor.position.set(0, -0.08, -0.2);
  g.add(floor);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.018, 8, 64), trimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0, 0.005, -0.2);
  g.add(rim);

  // Back riser for the rear choir row
  const riser = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.26, 1.15), stageMat);
  riser.position.set(0, 0.13, -0.78);
  g.add(riser);

  const riserTrim = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.02, 0.03), trimMat);
  riserTrim.position.set(0, 0.26, -0.21);
  g.add(riserTrim);

  // Warm concert-hall backdrop glow & soft radial stage lights (no hard polygon edges)
  const backdropMat = new THREE.MeshBasicMaterial({ color: 0x0d111d, side: THREE.DoubleSide });
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), backdropMat);
  backdrop.position.set(0, 2.8, -3.6);
  g.add(backdrop);

  const horizonTex = makeGlowTexture("rgba(235, 145, 68, 0.42)", "rgba(110, 65, 130, 0.14)");
  const horizon = new THREE.Mesh(
    new THREE.PlaneGeometry(7.2, 4.4),
    new THREE.MeshBasicMaterial({ map: horizonTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  horizon.position.set(0, 1.55, -3.3);
  g.add(horizon);

  // Soft radial stage halo beams
  const beams: THREE.Mesh[] = [];
  const beamTexAmber = makeGlowTexture("rgba(255, 200, 110, 0.28)", "rgba(255, 180, 80, 0.06)");
  const beamTexBlue = makeGlowTexture("rgba(75, 163, 255, 0.24)", "rgba(50, 120, 220, 0.05)");
  const beamConfigs = [
    { x: -1.4, y: 2.0, tex: beamTexBlue },
    { x:  0.0, y: 2.1, tex: beamTexAmber },
    { x:  1.4, y: 2.0, tex: beamTexBlue },
  ];
  for (const cfg of beamConfigs) {
    const beam = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 3.8),
      new THREE.MeshBasicMaterial({ map: cfg.tex, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    beam.position.set(cfg.x, cfg.y, -2.5);
    g.add(beam);
    beams.push(beam);
  }

  // Footlights along front stage edge
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffd27d });
  for (let i = -3; i <= 3; i++) {
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), bulbMat);
    bulb.position.set(i * 0.42, 0.03, 1.05);
    g.add(bulb);
  }

  // Subtle starry background particles
  const starCount = 120;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    starPos[3 * i] = (Math.sin(i * 12.9898) * 0.5) * 11;
    starPos[3 * i + 1] = 1.0 + ((Math.cos(i * 78.233) * 0.5 + 0.5) * 3.8);
    starPos[3 * i + 2] = -3.2 + (i % 5) * 0.12;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffe4b5, size: 0.035, transparent: true, opacity: 0.65 }));
  g.add(stars);

  return { group: g, lights: { beams, stars } };
}

export function ChoirStage3D({ bpm = 92, downbeat = 0, voices, transport }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [caption, setCaption] = useState<{ active: string; full: string }>({ active: "", full: "" });

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !voices.length) return;
    let alive = true;
    let raf = 0;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a12);
    scene.fog = new THREE.FogExp2(0x060a12, 0.0011);

    const w = host.clientWidth || 800;
    const h = host.clientHeight || 500;
    const camera = new THREE.PerspectiveCamera(34, w / h, 5, 4000);
    camera.position.set(0, 146, 245);
    camera.lookAt(0, 134, -20);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    host.replaceChildren(renderer.domElement);

    // Stage lighting: cool sky + warm amber rim + front fill (in cm rig space)
    scene.add(new THREE.AmbientLight(0x3a4f7a, 1.1));
    const keyLight = new THREE.DirectionalLight(0xffdca8, 2.0);
    keyLight.position.set(220, 400, 320);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x4ba3ff, 1.5);
    rimLight.position.set(-250, 300, -250);
    scene.add(rimLight);

    const stage = makeStage();
    stage.group.scale.setScalar(100);
    scene.add(stage.group);

    const singers: Singer[] = [];

    (async () => {
      const rigs = await Promise.all(voices.map(() => Rig.load(rigUrl)));
      if (!alive) return;

      const choirPose = pose({
        bothArms: { raise: 32, plane: 55, elbow: 85, rotate: -25 },
      });

      // Arrange N singers in a staggered curved choir arc (e.g. 8 = 3 back + 5 front, just like a real choir!)
      // Staggering ensures back-row heads always sit cleanly in the gaps between front-row heads.
      const n = voices.length;
      const backCount = n <= 3 ? 0 : n === 8 ? 3 : Math.floor(n / 2);
      const frontCount = n - backCount;
      const maxRow = Math.max(backCount, frontCount);
      const spacing = maxRow >= 5 ? 62 : 70;

      voices.forEach((v, i) => {
        const isBack = i < backCount;
        const idxInRow = isBack ? i : i - backCount;
        const rowLen = isBack ? backCount : frontCount;
        const x = (idxInRow - (rowLen - 1) / 2) * spacing;
        // Subtle semicircular arc: outer singers curve slightly forward
        const arcZ = (x * x) * 0.0014;
        const y = isBack ? 38 : 0;
        const z = (isBack ? -64 : 10) + arcZ;

        const rig = rigs[i];
        rig.pose(choirPose);
        const floor = Math.min(...rig.rest.filter((_, k) => k % 3 === 1));

        const model = getModel(v.track.body, v.track.sampleRate);

        const head = wearHead(rig, model);
        const view = new RigView(rig);
        view.applyTuxedo();
        const skinned = new Float32Array(3 * rig.n);

        const group = new THREE.Group();
        const scale = v.track.body.female > 0.5 ? 0.94 : 1.0;
        group.scale.setScalar(scale);
        group.position.set(x, y - floor * scale, z);
        // Angle outer singers gently inward toward the camera
        group.rotation.y = -x * 0.0016;

        // Rotate rig (+X facing) by -90 deg so head & body face the camera (+Z)
        const rigRoot = new THREE.Group();
        rigRoot.rotation.y = -Math.PI / 2;
        rigRoot.add(view.group);
        rigRoot.add(head.mount);
        const acc = makeAccessories(rig);
        const hl = rig.P[rig.bone("hand.L")];
        const hr = rig.P[rig.bone("hand.R")];
        acc.folder.position.set((hl.x + hr.x) * 0.5 + 4, (hl.y + hr.y) * 0.5 - 2, (hl.z + hr.z) * 0.5);
        rigRoot.add(acc.group);
        group.add(rigRoot);
        scene.add(group);

        head.resize(w, h);
        singers.push({
          group, rig, head, view, skinned,
          baseX: x, baseY: y, baseZ: z,
          phase: i * 1.15,
          track: v.track, words: v.words, name: v.name,
        });
      });

      const onResize = () => {
        if (!host) return;
        const nw = host.clientWidth || 800;
        const nh = host.clientHeight || 500;
        camera.aspect = nw / nh;
        camera.updateProjectionMatrix();
        renderer.setSize(nw, nh);
        for (const s of singers) s.head.resize(nw, nh);
      };
      const ro = new ResizeObserver(onResize);
      ro.observe(host);

      const baseCamZ = Math.max(245, 190 + maxRow * 24);
      let last = performance.now();
      let camTargetX = 0;
      let camTargetZ = baseCamZ;
      let lastCaption = "";

      const renderAt = (t: number, playing: boolean, dt: number) => {
        const beatPhase = playing ? Math.sin(((t - downbeat) * bpm * Math.PI) / 30) : 0;

        let activeSumX = 0;
        let activeCount = 0;
        let activeWord = "";

        for (const s of singers) {
          const idx = s.track.indexAt(t);
          const msg = s.track.message(idx);
          const artic = VoiceModel.articFromArray(msg.t.artic);
          const voiced = playing && msg.t.voicing && msg.t.pLung > 1.0;

          if (voiced) {
            activeSumX += s.baseX;
            activeCount++;
          }

          const nod = playing ? Math.max(0, beatPhase) * (voiced ? 4.5 : 1.5) : 0;
          const sway = playing ? Math.sin(t * 1.6 + s.phase) * 2.5 : 0;
          s.rig.pose(pose({
            bothArms: { raise: 32, plane: 55, elbow: 85, rotate: -25 },
            neck: { flex: nod, twist: sway },
          }));
          s.rig.skin(s.skinned);
          s.head.update(camera, artic, playing ? msg : null, dt);
          s.head.face(s.skinned, s.view.posed);
          s.view.update();

          if (s.words && s.name === "Lead Bariton") {
            const wHit = wordAt(s.words, t);
            if (wHit) activeWord = wHit.text;
          }
        }

        stage.lights.beams.forEach((b, idx) => {
          const mat = b.material as THREE.MeshBasicMaterial;
          mat.opacity = 0.65 + (playing ? Math.max(0, beatPhase) * 0.25 : 0);
          b.position.x = (idx - 1) * 1.4 + Math.sin(t * 0.6 + idx) * 0.18;
        });

        const aspectBoost = camera.aspect < 1.1 ? (1.1 - camera.aspect) * 140 : 0;
        const wideZ = baseCamZ + aspectBoost;
        const desiredX = activeCount > 0 && activeCount <= 2 ? (activeSumX / activeCount) * 0.45 : 0;
        const desiredZ = activeCount > 0 && activeCount <= 2 ? Math.max(210, wideZ - 45) : wideZ;
        camTargetX += (desiredX - camTargetX) * Math.min(1, dt * 2.5);
        camTargetZ += (desiredZ - camTargetZ) * Math.min(1, dt * 2.0);
        camera.position.set(camTargetX, 152, camTargetZ);
        camera.lookAt(camTargetX * 0.45, 138, -20);

        if (activeWord !== lastCaption) {
          lastCaption = activeWord;
          setCaption({ active: activeWord, full: "" });
        }

        renderer.render(scene, camera);
      };

      const manual = new URLSearchParams(window.location.search).has("record");
      (window as unknown as Record<string, unknown>).__chimeraRenderAt = (t: number) => renderAt(t, true, 1 / 30);

      const tick = (now: number) => {
        if (!alive) {
          ro.disconnect();
          return;
        }
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        if (!manual) renderAt(transport.time(), transport.isPlaying, dt);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    })();

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      for (const s of singers) {
        s.head.dispose();
        s.view.dispose();
      }
      renderer.dispose();
    };
  }, [bpm, downbeat, transport, voices]);

  return (
    <div className="choir-stage-wrap">
      <div className="choir-stage-canvas" ref={hostRef} />
      {caption.active && (
        <div className="choir-karaoke">
          <span className="choir-karaoke-word">{caption.active}</span>
        </div>
      )}
    </div>
  );
}
