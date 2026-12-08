import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'

/*
 * SpiderScene — lazy Three.js renderer for the live Spider simulation.
 * ---------------------------------------------------------------------------
 * This component owns ONLY rendering. Movement, states, hit-testing and web
 * reactions stay in src/lib/spider.js / SpiderLayer.jsx. SpiderLayer calls
 * `sync(spiders, dtMs)` every animation frame (and once for the static
 * reduced-motion frame); this file turns that list into GLB spider poses.
 *
 * Imperative API (via ref):
 *
 *   const sceneRef = useRef(null)
 *   <SpiderScene ref={sceneRef} />
 *
 *   sceneRef.current.sync(spiders, dtMs)
 *     spiders: array of Spider instances. Read fields are `x`, `y`
 *              (CSS px, origin top-left, y down — the simulation's own
 *              coordinates), `angle` (radians, 0 = +x/screen-right,
 *              positive turns toward +y/screen-down), `size` (host units,
 *              12..35 in SpiderLayer; `vSize/2.5` is accepted as a fallback),
 *              `state` (simulation state string) and, optionally,
 *              `alertLift`, `scalePulseUntil` (used only to recognise a
 *              touch-triggered "look" for the brief threat pose).
 *     dtMs:    milliseconds since the previous sync call. Used for mixer
 *              stepping and for estimating each spider's real screen speed
 *              (px/s) so gait timeScale tracks movement and feet do not
 *              visibly slide. Pass 0 for a static (reduced-motion) frame.
 *     Returns true when a frame was rendered.
 *     Calls made before the GLB has finished loading are remembered and
 *     replayed once loading completes, so a one-shot static sync is not lost.
 *
 *   sceneRef.current.setReducedMotion(bool)
 *     true  -> mixers are paused on a fixed idle pose (no gait, no attack);
 *     false -> normal playback. Safe to call before the model has loaded.
 *
 * Orientation / axes (read this before tweaking):
 *   The loaded GLB's own axes, as measured on the posed model, are treated
 *   as: two planar axes (lateral = leg span, longitudinal = head-to-abdomen)
 *   and one thin vertical axis. The task's measured bbox is
 *   x ~±1.4, y ~±1.5, z -0.62..0.03, i.e. planar XY with the thin axis on Z.
 *   Offline analysis of the bind geometry agrees that the head end is the
 *   end the eye mesh + front-leg bones sit on (eye verts average toward
 *   raw +Z, abdomen toward raw -Z; after the loader/node transforms that is
 *   the loaded +Y end), and the dorsal side is opposite the leg tips.
 *
 *   Rather than hard-coding a possibly-flipped sign, the scene measures the
 *   posed model once at load:
 *     - vertical axis  = the thinnest bbox axis;
 *     - head axis/sign = the planar axis along which the eye-mesh centre is
 *                        offset from the bbox centre (fallback constants);
 *     - dorsal side    = derived right-handedly from head + anatomical-left
 *                        (bones named *_L minus *_R), with fallback constants.
 *   If the runtime detection ever looks wrong on screen, set
 *   MODEL_HEAD_OVERRIDE / MODEL_DORSAL_OVERRIDE (e.g. { axis: 'y', sign: -1 })
 *   or adjust MODEL_YAW_OFFSET below — the overrides trump detection.
 *   `MODEL_YAW_OFFSET`
 *   is the algebraic part: world yaw = MODEL_YAW_OFFSET - spider.angle,
 *   because the aligned model head points along world -Z (screen-north),
 *   spider.angle=0 means screen-east, and positive simulation angles turn
 *   screen-down (world +Z).
 *
 * Camera / screen mapping:
 *   World units are CSS pixels. The spiders walk on the world XZ ground
 *   plane (Y up) viewed by an orthographic camera tilted
 *   CAMERA_TILT_FROM_VERTICAL_DEG from vertical. Each sync, a spider's
 *   simulation pixel (x, y) is unprojected through that camera and
 *   intersected with the Y=0 plane, so the spider appears exactly where the
 *   simulation (and its pointer hit-testing) thinks it is. A ground-aligned
 *   direction therefore foreshortens by up to sin(elevation) on screen;
 *   sizes below are calibrated on the model's full planar span, which is
 *   the largest any projected dimension can get, so spiders can never
 *   exceed the stated pixel sizes.
 *
 * Sizes (projected body length, legs span roughly 2x):
 *   desktop (width >= 768): 22px tiny .. 60px largest (normal range 28-60)
 *   mobile  (width <  768): 22px tiny .. 46px largest (normal range 22-46)
 *   (22px is the floor on both — no spider ever renders below it.)
 *   mapped linearly from spider.size 12..35. Bigger spiders are slower in
 *   the simulation (speedBase) and occasionally bolder (sim-owned); here
 *   bigger spiders use the "large walk" clip and a slower gait timeScale
 *   falls out of the speed-based formula.
 *
 * Clips (crossfade 0.2s; "die" and "walk back" are never used):
 *   stopped / look / nearFreeze / pause / groom / rest .... "idle"
 *   moving, mid-size ....................................... "walk"
 *   moving, large (size >= 30) ............................. "large walk"
 *   moving, small (size <= 17), descend/climb, weave/repair  "walk tight"
 *   flee / retreat / very fast (>= ~62px/s) ................ "run"
 *     (slower fast states fall back to a walk clip at up to ~2.6x)
 *   touch-look (alert) on a larger spider .................. "attack"
 *     for 0.4s, then back — a threat pose, cooldown 2.5s per spider.
 *   timeScale is derived from the spider's measured px/s speed divided by
 *   a per-clip stride reference (see STRIDE_BODIES_PER_SEC), clamped.
 *
 * Theme: the baked texture/materials are kept. Dark theme adds a small
 * emissive lift + cool/amber rim so the spiders stay readable on #0b0d10;
 * light theme removes the emissive, warms the key light and shows a soft
 * blob contact shadow under each spider. `data-theme` is observed live.
 *
 * Performance: DPR capped at 1.5; mixers advance only for visible spiders;
 * nothing renders while the tab is hidden; the whole Three.js/GLB load is
 * dynamic-imported so three stays out of the initial bundle; everything
 * (renderer, geometries, materials, textures, mixers) is disposed on
 * unmount. Safe under React StrictMode double-mounting. Browsers without
 * WebGL2 degrade silently: a probe canvas returns before any renderer,
 * scene or mixer is created, so there is nothing to dispose and no
 * console noise (and no 2D substitute is drawn).
 */

export const MODEL_YAW_OFFSET = -Math.PI / 2
export const CAMERA_TILT_FROM_VERTICAL_DEG = 55
// Documented fallbacks (used only if runtime measurement is inconclusive).
export const MODEL_HEAD_FALLBACK = { axis: 'y', sign: 1 }
export const MODEL_DORSAL_FALLBACK = { axis: 'z', sign: -1 }
export const MODEL_VERTICAL_FALLBACK_AXIS = 'z'
// Manual overrides (null = use runtime detection / fallbacks above).
// Example if the head ends up pointing backwards on screen:
//   export const MODEL_HEAD_OVERRIDE = { axis: 'y', sign: -1 }
// Example if the spider renders belly-up:
//   export const MODEL_DORSAL_OVERRIDE = { axis: 'z', sign: 1 }
export const MODEL_HEAD_OVERRIDE = null
export const MODEL_DORSAL_OVERRIDE = null
export const CROSSFADE_SEC = 0.2
export const ATTACK_HOLD_SEC = 0.4

// import.meta.env.BASE_URL always ends in '/', e.g. '/'.
const MODEL_URL = (import.meta.env.BASE_URL || '/') + 'spider.glb'

const MAX_INSTANCES = 5
const MOBILE_BREAKPOINT = 768
const MAX_INSTANCES_MOBILE = 4
const MAX_DPR = 1.5

// Body-length targets (px) at spider.size = 12 (tiny) and 35 (largest).
// The tiny end is floored at 22px on both form factors.
const BODY_PX = {
  desktop: { tiny: 22, large: 60 },
  mobile: { tiny: 22, large: 46 },
}
const SIZE_MIN = 12
const SIZE_MAX = 35

// Stride reference per clip, in body-lengths per second at timeScale 1.
// timeScale = speedPxPerSec / (bodyPx * strideBodiesPerSec), clamped.
const STRIDE_BODIES_PER_SEC = {
  walk: 0.75,
  largeWalk: 0.65,
  walkTight: 0.8,
  run: 1.7,
}
const RUN_MIN_SPEED_PX_S = 62
const RUN_TIME_SCALE_MAX = 3.5
const WALK_TIME_SCALE_MAX = 2.6
const MOVING_SPEED_EPSILON = 4 // px/s below this a "moving" state reads as stopped

const MOVING_STATES = new Set([
  'wander',
  'alongWeb',
  'retreat',
  'flee',
  'fleeSilk',
  'settle',
  'descend',
  'climb',
])

const CLIP_DEFS = [
  { key: 'idle', names: ['Armature|idle'], loopOnce: false },
  { key: 'walk', names: ['Armature|walk'], loopOnce: false },
  { key: 'walkTight', names: ['Armature|walk tight'], loopOnce: false },
  { key: 'largeWalk', names: ['Armature|large walk'], loopOnce: false },
  { key: 'run', names: ['Armature|run'], loopOnce: false },
  { key: 'attack', names: ['Armature|attack'], loopOnce: true },
]

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(value, min), max)
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

function detectTheme() {
  if (typeof document === 'undefined') return 'dark'
  const holder = document.documentElement
  return holder && holder.dataset ? holder.dataset.theme || 'dark' : 'dark'
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Probe WebGL2 on a throwaway canvas. This must run BEFORE constructing
// THREE.WebGLRenderer: on WebGL-less browsers three logs its own context
// errors, whereas a bare getContext('webgl2') here simply returns null.
// The probe context is released immediately so we never hold two contexts.
function webgl2Available() {
  try {
    if (typeof document === 'undefined') return false
    const probeContext = document.createElement('canvas').getContext('webgl2')
    if (!probeContext) return false
    const loseContext = probeContext.getExtension('WEBGL_lose_context')
    if (loseContext) loseContext.loseContext()
    return true
  } catch {
    return false
  }
}

function spiderSize(spider) {
  if (spider && Number.isFinite(spider.size)) return spider.size
  if (spider && Number.isFinite(spider.vSize)) return spider.vSize / 2.5
  return 23 // mid-colony default
}

function bodyPxFor(spider, isMobile) {
  const range = isMobile ? BODY_PX.mobile : BODY_PX.desktop
  const t = clamp((spiderSize(spider) - SIZE_MIN) / (SIZE_MAX - SIZE_MIN), 0, 1)
  return lerp(range.tiny, range.large, t)
}

export default forwardRef(function SpiderScene(_props, ref) {
  const canvasRef = useRef(null)
  const coreApiRef = useRef(null)
  const reducedMotionRef = useRef(false)
  const lastSyncRef = useRef(null)

  useImperativeHandle(
    ref,
    () => ({
      sync(spiders, dtMs) {
        lastSyncRef.current = { spiders, dtMs }
        const core = coreApiRef.current
        return core ? core.sync(spiders, dtMs) : false
      },
      setReducedMotion(value) {
        reducedMotionRef.current = Boolean(value)
        const core = coreApiRef.current
        if (core) core.setReducedMotion(Boolean(value))
      },
    }),
    [],
  )

  useEffect(() => {
    let cancelled = false
    let disposeCore = null

    const load = async () => {
      let THREE
      let GLTFLoader
      let MeshoptDecoder
      let SkeletonUtils
      try {
        // Dynamic imports only: three must not enter the initial bundle.
        const [threeModule, gltfModule, meshoptModule, skeletonModule] = await Promise.all([
          import('three'),
          import('three/examples/jsm/loaders/GLTFLoader.js'),
          import('three/examples/jsm/libs/meshopt_decoder.module.js'),
          import('three/examples/jsm/utils/SkeletonUtils.js'),
        ])
        THREE = threeModule
        GLTFLoader = gltfModule.GLTFLoader
        MeshoptDecoder = meshoptModule.MeshoptDecoder
        SkeletonUtils = skeletonModule
      } catch (error) {
        if (!cancelled && typeof console !== 'undefined') {
          console.warn('[SpiderScene] three.js failed to load; spiders hidden.', error)
        }
        return
      }

      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas || !THREE || !GLTFLoader || !SkeletonUtils) return

      // Meshopt decoding is required by this GLB (EXT_meshopt_compression).
      try {
        if (MeshoptDecoder && MeshoptDecoder.ready && typeof MeshoptDecoder.ready.then === 'function') {
          await MeshoptDecoder.ready
        }
      } catch {
        // GLTFLoader will surface a real decoding error below if still unusable.
      }
      if (cancelled) return

      // No-WebGL graceful degradation: bail out silently before creating
      // the renderer, scene or any mixer. Nothing exists yet, so there is
      // nothing to dispose; the effect cleanup just flips `cancelled`, and
      // a StrictMode remount probes again from scratch. No 2D substitute.
      if (!webgl2Available()) return

      let renderer = null
      let themeObserver = null
      let disposed = false

      try {
        renderer = new THREE.WebGLRenderer({
          canvas,
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
        })
      } catch {
        // Probe passed but construction still failed: nothing beyond the
        // (failed) renderer was created, so just return silently.
        return
      }
      renderer.setClearColor(0x000000, 0)
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR))
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.12

      const scene = new THREE.Scene()

      // ---- camera: orthographic, tilted down the model's vertical axis ---
      const tiltRad = (CAMERA_TILT_FROM_VERTICAL_DEG * Math.PI) / 180
      // Direction from the ground-plane centre (world origin) to the camera,
      // toward the viewer (+Z = screen-down side). Tilt is measured from the
      // ground-plane normal (vertical), so elevation above the plane is
      // 90° - 55° = 35°.
      const cameraDir = new THREE.Vector3(0, Math.cos(tiltRad), Math.sin(tiltRad))
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000)
      camera.up.set(0, 1, 0)

      // ---- lights ---------------------------------------------------------
      const hemiLight = new THREE.HemisphereLight(0x9db3cc, 0x1a120c, 0.75)
      const keyLight = new THREE.DirectionalLight(0xffe9c9, 1.9)
      keyLight.position.set(-220, 320, 240)
      const rimLight = new THREE.DirectionalLight(0x8fb7ff, 1.8)
      rimLight.position.set(190, 210, -280)
      const amberFill = new THREE.DirectionalLight(0xff9e2c, 0.0)
      amberFill.position.set(140, 90, 260)
      scene.add(hemiLight)
      scene.add(keyLight)
      scene.add(keyLight.target)
      scene.add(rimLight)
      scene.add(rimLight.target)
      scene.add(amberFill)
      scene.add(amberFill.target)

      // ---- shared blob contact shadow ------------------------------------
      const shadowTexture = (() => {
        const size = 128
        const shadowCanvas = document.createElement('canvas')
        shadowCanvas.width = size
        shadowCanvas.height = size
        const ctx2d = shadowCanvas.getContext('2d')
        if (ctx2d) {
          const gradient = ctx2d.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
          gradient.addColorStop(0, 'rgba(0,0,0,0.62)')
          gradient.addColorStop(0.55, 'rgba(0,0,0,0.34)')
          gradient.addColorStop(1, 'rgba(0,0,0,0)')
          ctx2d.fillStyle = gradient
          ctx2d.fillRect(0, 0, size, size)
        }
        const texture = new THREE.CanvasTexture(shadowCanvas)
        return texture
      })()
      const shadowGeometry = new THREE.PlaneGeometry(1, 1)
      const shadowMaterial = new THREE.MeshBasicMaterial({
        map: shadowTexture,
        transparent: true,
        depthWrite: false,
        opacity: 0.18,
      })

      // ---- load the one GLB template -------------------------------------
      const loader = new GLTFLoader()
      if (MeshoptDecoder) loader.setMeshoptDecoder(MeshoptDecoder)
      let gltf
      try {
        gltf = await loader.loadAsync(MODEL_URL)
      } catch (error) {
        if (!cancelled && typeof console !== 'undefined') {
          console.warn('[SpiderScene] spider.glb failed to load; spiders hidden.', error)
        }
        shadowGeometry.dispose()
        shadowMaterial.dispose()
        shadowTexture.dispose()
        renderer.dispose()
        return
      }
      if (cancelled || disposed) {
        // Effect was torn down while loading: free the template promptly.
        const orphans = new Set()
        gltf.scene.traverse((obj) => {
          if (obj.geometry) orphans.add(obj.geometry)
          const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
          mats.forEach((mat) => orphans.add(mat))
        })
        orphans.forEach((res) => res && typeof res.dispose === 'function' && res.dispose())
        shadowGeometry.dispose()
        shadowMaterial.dispose()
        shadowTexture.dispose()
        renderer.dispose()
        return
      }
      const template = gltf.scene

      const clipByKey = {}
      for (const def of CLIP_DEFS) {
        const clip =
          gltf.animations.find((anim) => def.names.includes(anim.name)) ||
          gltf.animations.find((anim) =>
            def.names.some((name) => anim.name && anim.name.toLowerCase().endsWith(name.split('|').pop())),
          )
        if (clip) clipByKey[def.key] = clip
      }

      // Posed-model measurement (bbox, eye centre, L/R bone averages).
      const measured = measureModel(THREE, template, clipByKey.walk || clipByKey.idle)
      const calibration = resolveCalibration(measured)

      // Unique dispose-able resources (clones share geometry/materials).
      const ownedGeometries = new Set()
      const ownedMaterials = new Set()
      const ownedTextures = new Set()
      template.traverse((obj) => {
        if (obj.geometry) ownedGeometries.add(obj.geometry)
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
        mats.forEach((mat) => {
          ownedMaterials.add(mat)
          for (const key of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap']) {
            if (mat && mat[key]) ownedTextures.add(mat[key])
          }
        })
      })
      ownedGeometries.add(shadowGeometry)
      ownedMaterials.add(shadowMaterial)
      ownedTextures.add(shadowTexture)

      // Model-local unit vectors for the detected anatomy axes.
      const axisUnit = (axis, sign) => {
        const vec = new THREE.Vector3()
        vec[axis] = sign
        return vec
      }
      const headLocal = axisUnit(calibration.headAxis, calibration.headSign)
      const leftLocal = axisUnit(calibration.lateralAxis, calibration.leftSign)
      const dorsalLocal = axisUnit(calibration.dorsalAxis, calibration.dorsalSign)
      // Right-handed check: dorsal should equal head x left; if the fallback
      // signs ever disagree, re-derive dorsal from head/left so the basis
      // stays a proper rotation instead of a mirror.
      const expectedDorsal = new THREE.Vector3().crossVectors(headLocal, leftLocal)
      if (expectedDorsal.angleTo(dorsalLocal) > 0.01) {
        dorsalLocal.copy(expectedDorsal)
        calibration.dorsalAxis = ['x', 'y', 'z'][expectedDorsal.toArray().findIndex((v) => Math.abs(v) > 0.5)]
        calibration.dorsalSign = expectedDorsal[calibration.dorsalAxis] >= 0 ? 1 : -1
      }
      // Aligned frame: head -> world -Z (screen-north), dorsal -> +Y, left -> -X.
      const alignedHead = new THREE.Vector3(0, 0, -1)
      const alignedDorsal = new THREE.Vector3(0, 1, 0)
      const alignedLeft = new THREE.Vector3(-1, 0, 0)
      const basisFor = (localBasis) =>
        new THREE.Vector3()
          .addScaledVector(alignedLeft, localBasis.dot(leftLocal))
          .addScaledVector(alignedDorsal, localBasis.dot(dorsalLocal))
          .addScaledVector(alignedHead, localBasis.dot(headLocal))
      const alignMatrix = new THREE.Matrix4().makeBasis(
        basisFor(new THREE.Vector3(1, 0, 0)),
        basisFor(new THREE.Vector3(0, 1, 0)),
        basisFor(new THREE.Vector3(0, 0, 1)),
      )
      const alignQuaternion = new THREE.Quaternion().setFromRotationMatrix(alignMatrix)
      if (import.meta.env.DEV && typeof console !== 'undefined') {
        console.info('[SpiderScene] calibration', {
          boxMin: measured.box ? measured.box.min.toArray() : null,
          boxMax: measured.box ? measured.box.max.toArray() : null,
          head: `${calibration.headAxis}${calibration.headSign > 0 ? '+' : '-'}`,
          dorsal: `${calibration.dorsalAxis}${calibration.dorsalSign > 0 ? '+' : '-'}`,
          verticalAxis: calibration.verticalAxis,
          lateralAxis: calibration.lateralAxis,
        })
      }

      const planarSize = Math.max(
        measured.size[calibration.lateralAxis] || 0,
        measured.size[calibration.headAxis] || 0,
        0.001,
      )
      const verticalSize = measured.size[calibration.verticalAxis] || 0.65
      const lateralSize = measured.size[calibration.lateralAxis] || planarSize
      const longitudinalSize = measured.size[calibration.headAxis] || planarSize

      // Distinct materials get the theme emissive treatment together.
      const themeMaterials = [...ownedMaterials].filter((mat) => mat && ('emissive' in mat))

      const applyTheme = (themeName) => {
        const isLight = themeName === 'light'
        if (isLight) {
          hemiLight.color.setHex(0xffffff)
          hemiLight.groundColor.setHex(0xd8cfc0)
          hemiLight.intensity = 1.15
          keyLight.color.setHex(0xfff6e8)
          keyLight.intensity = 2.3
          rimLight.color.setHex(0xffd9a3)
          rimLight.intensity = 0.85
          amberFill.intensity = 0.0
          renderer.toneMappingExposure = 1.0
          themeMaterials.forEach((mat) => {
            mat.emissive.setHex(0x000000)
            mat.emissiveIntensity = 1
          })
          shadowMaterial.opacity = 0.3
          canvas.style.filter = 'none'
        } else {
          // Dark room (#0b0d10): the baked dark-brown texture nearly matches
          // the background, so lift exposure/hemisphere, outline the model
          // with a warm back rim + cool fill, add a warm-brown emissive
          // lift (texture kept) and a soft amber CSS glow on the canvas.
          hemiLight.color.setHex(0x8fa5c0)
          hemiLight.groundColor.setHex(0x1a120c)
          hemiLight.intensity = 1.28
          keyLight.color.setHex(0xffe9c9)
          keyLight.intensity = 1.9
          rimLight.color.setHex(0xffb060)
          rimLight.intensity = 2.2
          amberFill.color.setHex(0x9bb8ff)
          amberFill.intensity = 0.8
          renderer.toneMappingExposure = 1.35
          themeMaterials.forEach((mat) => {
            mat.emissive.setHex(0x3a2414)
            mat.emissiveIntensity = 0.35
          })
          shadowMaterial.opacity = 0.18
          canvas.style.filter =
            'drop-shadow(0 0 5px rgba(255,170,90,0.45)) drop-shadow(0 0 14px rgba(255,150,60,0.18))'
        }
      }
      applyTheme(detectTheme())
      if (typeof MutationObserver !== 'undefined' && document.documentElement) {
        themeObserver = new MutationObserver(() => applyTheme(detectTheme()))
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme'],
        })
      }

      // ---- instances -------------------------------------------------------
      const instances = []
      for (let i = 0; i < MAX_INSTANCES; i++) {
        const cloneRoot = SkeletonUtils.clone(template)
        cloneRoot.traverse((obj) => {
          if (obj.isMesh) {
            // Animated skinned bounds move every frame; never cull by the
            // (stale) bind-pose sphere or spiders vanish near screen edges.
            obj.frustumCulled = false
          }
        })

        const centreGroup = new THREE.Group()
        centreGroup.position.copy(measured.centre).multiplyScalar(-1)
        centreGroup.add(cloneRoot)

        const alignGroup = new THREE.Group()
        alignGroup.quaternion.copy(alignQuaternion)
        alignGroup.add(centreGroup)

        const liftGroup = new THREE.Group()
        // Bbox centre sits at ground level after centring; lift so the
        // lowest posed point (feet) rests on Y=0, plus a whisker of clearance.
        liftGroup.position.y = verticalSize * 0.5 + verticalSize * 0.03
        liftGroup.add(alignGroup)

        const yawGroup = new THREE.Group()
        yawGroup.add(liftGroup)

        const shadow = new THREE.Mesh(shadowGeometry, shadowMaterial)
        shadow.rotation.x = -Math.PI / 2
        shadow.position.set(lateralSize * 0.02, 0.015, longitudinalSize * 0.05)
        shadow.scale.set(lateralSize * 0.66, longitudinalSize * 0.6, 1)
        shadow.renderOrder = 1
        shadow.frustumCulled = false
        yawGroup.add(shadow)

        yawGroup.visible = false
        scene.add(yawGroup)

        const mixer = new THREE.AnimationMixer(cloneRoot)
        const actions = {}
        const clipOffsets = {}
        for (const def of CLIP_DEFS) {
          const clip = clipByKey[def.key]
          if (!clip) continue
          const action = mixer.clipAction(clip)
          if (def.loopOnce) {
            action.setLoop(THREE.LoopOnce, 1)
            action.clampWhenFinished = true
          } else {
            action.setLoop(THREE.Repeat, Infinity)
          }
          action.enabled = false
          actions[def.key] = action
          // Random gait phase per spider per clip (attack always from 0).
          clipOffsets[def.key] = def.key === 'attack' ? 0 : Math.random() * Math.max(clip.duration * 0.9, 0)
        }

        instances.push({
          root: yawGroup,
          modelRoot: cloneRoot,
          mixer,
          actions,
          clipOffsets,
          currentClip: null,
          currentAction: null,
          lastSpider: null,
          lastState: null,
          prevX: null,
          prevY: null,
          speedSmooth: 0,
          attackUntilSec: -1,
          attackCooldownUntilSec: -1,
        })
      }

      // ---- viewport / camera sizing ---------------------------------------
      let viewWidth = 1
      let viewHeight = 1
      const resize = () => {
        const w = Math.max(1, Math.round(canvas.clientWidth || window.innerWidth || 1))
        const h = Math.max(1, Math.round(canvas.clientHeight || window.innerHeight || 1))
        viewWidth = w
        viewHeight = h
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR))
        renderer.setSize(w, h, false)
        camera.left = -w / 2
        camera.right = w / 2
        camera.top = h / 2
        camera.bottom = -h / 2
        const distance = Math.max(w, h) * 1.5 + 600
        camera.near = 1
        camera.far = distance * 4 + 3000
        camera.position.copy(cameraDir).multiplyScalar(distance)
        camera.lookAt(0, 0, 0)
        camera.updateProjectionMatrix()
        camera.updateMatrixWorld(true)
      }
      const viewportChanged = () => {
        const w = Math.round(canvas.clientWidth || window.innerWidth || 0)
        const h = Math.round(canvas.clientHeight || window.innerHeight || 0)
        return w !== viewWidth || h !== viewHeight
      }

      // ---- clip picking -----------------------------------------------------
      let reducedMotion = reducedMotionRef.current || prefersReducedMotion()
      reducedMotionRef.current = reducedMotion

      const playClip = (inst, clipKey, timeScale) => {
        const next = inst.actions[clipKey]
        if (!next) return false
        if (inst.currentClip === clipKey && inst.currentAction) {
          inst.currentAction.paused = reducedMotion
          return true
        }
        const previous = inst.currentAction
        next.reset()
        next.time = inst.clipOffsets[clipKey] || 0
        next.enabled = true
        next.paused = reducedMotion
        next.setEffectiveTimeScale(Math.max(timeScale || 1, 0.0001))
        next.play()
        if (reducedMotion) {
          // Mixer time does not advance while paused, so a timed crossfade
          // would freeze mid-blend — cut straight to the static pose.
          if (previous && previous !== next) previous.enabled = false
          next.setEffectiveWeight(1)
        } else if (previous && previous !== next) {
          previous.crossFadeTo(next, CROSSFADE_SEC, false)
        } else {
          next.setEffectiveWeight(1)
        }
        inst.currentAction = next
        inst.currentClip = clipKey
        return true
      }

      const walkVariantFor = (spider) => {
        const size = spiderSize(spider)
        if (size >= 30 && clipByKey.largeWalk) return 'largeWalk'
        if (size <= 17 && clipByKey.walkTight) return 'walkTight'
        return 'walk'
      }

      const pickDesired = (inst, spider, bodyPx, speedPxS, sceneTimeSec) => {
        const state = typeof spider.state === 'string' ? spider.state : ''

        // Brief threat pose when a touch-driven look begins (larger spiders).
        if (
          state === 'look' &&
          inst.lastState !== 'look' &&
          sceneTimeSec >= inst.attackCooldownUntilSec &&
          Number(spider.alertLift || 0) > 0.55 &&
          inst.actions.attack &&
          bodyPx >= 36
        ) {
          inst.attackUntilSec = sceneTimeSec + ATTACK_HOLD_SEC
          inst.attackCooldownUntilSec = sceneTimeSec + 2.5
        }
        if (sceneTimeSec < inst.attackUntilSec && inst.actions.attack) {
          return { clip: 'attack', timeScale: 1 }
        }

        if (state === 'weave' || state === 'repair') {
          return { clip: 'walkTight', timeScale: 0.55 }
        }

        const isMovingState = MOVING_STATES.has(state)
        if (!isMovingState && state !== '') {
          return { clip: 'idle', timeScale: 0.7 }
        }
        if (speedPxS < MOVING_SPEED_EPSILON && state !== 'descend' && state !== 'climb') {
          return { clip: 'idle', timeScale: 0.85 }
        }

        if (state === 'descend' || state === 'climb') {
          return {
            clip: 'walkTight',
            timeScale: clamp(speedPxS / Math.max(bodyPx * STRIDE_BODIES_PER_SEC.walkTight, 1), 0.4, 0.9),
          }
        }

        const fast = state === 'flee' || state === 'retreat' || speedPxS >= RUN_MIN_SPEED_PX_S
        if (fast && speedPxS >= RUN_MIN_SPEED_PX_S && clipByKey.run) {
          return {
            clip: 'run',
            timeScale: clamp(
              speedPxS / Math.max(bodyPx * STRIDE_BODIES_PER_SEC.run, 1),
              1.9,
              RUN_TIME_SCALE_MAX,
            ),
          }
        }

        const variant = walkVariantFor(spider)
        const stride = STRIDE_BODIES_PER_SEC[variant] || STRIDE_BODIES_PER_SEC.walk
        const timeScale = clamp(speedPxS / Math.max(bodyPx * stride, 1), 0.35, WALK_TIME_SCALE_MAX)
        return { clip: variant, timeScale }
      }

      // ---- sync --------------------------------------------------------------
      const raycaster = new THREE.Raycaster()
      const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
      const ndc = new THREE.Vector2()
      const groundHit = new THREE.Vector3()
      let sceneTimeSec = 0
      let lastList = []
      let needsClearRender = true

      const pixelToGround = (x, y, out) => {
        ndc.set((x / viewWidth) * 2 - 1, 1 - (y / viewHeight) * 2)
        raycaster.setFromCamera(ndc, camera)
        return raycaster.ray.intersectPlane(groundPlane, out)
      }

      const sync = (spiders, dtMs) => {
        if (disposed) return false
        if (viewportChanged()) resize()
        const list = Array.isArray(spiders) ? spiders : []
        lastList = list
        if (typeof document !== 'undefined' && document.hidden) return false

        const rawDtSec = Number.isFinite(dtMs) ? dtMs / 1000 : 0
        const dtSec = reducedMotion ? 0 : clamp(rawDtSec, 0, 0.05)
        if (dtSec > 0) sceneTimeSec += dtSec

        const isMobile = viewWidth < MOBILE_BREAKPOINT
        const maxVisible = isMobile ? MAX_INSTANCES_MOBILE : MAX_INSTANCES
        let anyVisible = false

        for (let i = 0; i < instances.length; i++) {
          const inst = instances[i]
          const spider = i < maxVisible ? list[i] : null
          if (
            !spider ||
            !Number.isFinite(spider.x) ||
            !Number.isFinite(spider.y)
          ) {
            inst.root.visible = false
            inst.lastSpider = null
            inst.prevX = null
            inst.prevY = null
            inst.speedSmooth = 0
            continue
          }

          const bodyPx = bodyPxFor(spider, isMobile)
          const spanPx = bodyPx * 2
          const margin = spanPx + 24
          const inViewport =
            spider.x >= -margin &&
            spider.x <= viewWidth + margin &&
            spider.y >= -margin &&
            spider.y <= viewHeight + margin
          if (!inViewport) {
            inst.root.visible = false
            // Keep the motion estimate from spiking when it re-enters.
            inst.prevX = spider.x
            inst.prevY = spider.y
            inst.speedSmooth = 0
            inst.lastSpider = spider
            continue
          }

          // Real screen speed (px/s), smoothed; resets on identity change
          // (colony recreated after a breakpoint-crossing resize).
          if (inst.lastSpider !== spider) {
            inst.prevX = spider.x
            inst.prevY = spider.y
            inst.speedSmooth = 0
            inst.attackUntilSec = -1
            inst.attackCooldownUntilSec = -1
            // Keep currentAction: playClip() crossfades away from it rather
            // than orphaning a still-enabled action in the mixer.
          }
          let speedPxS = 0
          if (dtSec > 0 && inst.prevX !== null) {
            const dx = spider.x - inst.prevX
            const dy = spider.y - inst.prevY
            const rawSpeed = Math.hypot(dx, dy) / dtSec
            const blend = 1 - Math.exp(-dtSec / 0.12)
            inst.speedSmooth = lerp(inst.speedSmooth, rawSpeed, blend)
            speedPxS = inst.speedSmooth
          }
          inst.prevX = spider.x
          inst.prevY = spider.y
          inst.lastSpider = spider

          if (!pixelToGround(spider.x, spider.y, groundHit)) {
            inst.root.visible = false
            continue
          }
          inst.root.visible = true
          anyVisible = true
          inst.root.position.copy(groundHit)

          let angle = Number.isFinite(spider.angle) ? spider.angle : 0
          if (spider.state === 'descend') angle = Math.PI / 2 // head down-screen
          else if (spider.state === 'climb') angle = -Math.PI / 2 // head up-screen
          inst.root.rotation.set(0, MODEL_YAW_OFFSET - angle, 0)
          inst.root.scale.setScalar(spanPx / planarSize)

          const desired = reducedMotion
            ? { clip: 'idle', timeScale: 0 }
            : pickDesired(inst, spider, bodyPx, speedPxS, sceneTimeSec)
          const desiredClip = inst.actions[desired.clip] ? desired.clip : 'idle'
          playClip(inst, desiredClip, reducedMotion ? 1 : desired.timeScale)

          if (inst.currentAction) {
            if (reducedMotion) {
              inst.currentAction.paused = true
              const idleClip = clipByKey.idle
              if (desiredClip === 'idle' && idleClip) {
                const fixed = idleClip.duration * 0.3
                if (Math.abs(inst.currentAction.time - fixed) > 0.001) {
                  inst.currentAction.time = fixed
                }
              }
            } else {
              const current = inst.currentAction.timeScale
              const target = Math.max(desired.timeScale || 1, 0.0001)
              const blend = dtSec > 0 ? 1 - Math.exp(-dtSec / 0.15) : 1
              inst.currentAction.setEffectiveTimeScale(lerp(current, target, blend))
            }
          }
          inst.lastState = typeof spider.state === 'string' ? spider.state : ''

          // Mixers advance only for visible spiders.
          inst.mixer.update(dtSec)
        }

        if (anyVisible) {
          renderer.render(scene, camera)
          needsClearRender = true
        } else if (needsClearRender) {
          // One clear so a freshly emptied layer does not leave ghosts.
          renderer.render(scene, camera)
          needsClearRender = false
        }
        return anyVisible
      }

      // ---- imperative core API ----------------------------------------------
      const coreApi = {
        sync,
        setReducedMotion(value) {
          const next = Boolean(value)
          if (reducedMotion === next) {
            reducedMotionRef.current = next
            return
          }
          reducedMotion = next
          reducedMotionRef.current = next
          // The next sync re-picks clips (playClip unpauses/pauses the
          // current action to match); attacks never survive the switch.
          for (const inst of instances) {
            inst.attackUntilSec = -1
          }
          if (!next) {
            sync(lastList, 16.7)
          } else {
            sync(lastList, 0)
          }
        },
      }

      resize()
      coreApiRef.current = coreApi
      disposeCore = () => {
        disposed = true
        coreApiRef.current = null
        if (themeObserver) themeObserver.disconnect()
        window.removeEventListener('resize', onWindowResize)
        for (const inst of instances) {
          try {
            inst.mixer.stopAllAction()
            inst.mixer.uncacheRoot(inst.modelRoot)
          } catch {
            // Best-effort teardown; resource disposal below still runs.
          }
          if (inst.root.parent) inst.root.parent.remove(inst.root)
        }
        ownedGeometries.forEach((geo) => geo.dispose())
        ownedMaterials.forEach((mat) => mat.dispose())
        ownedTextures.forEach((tex) => tex.dispose())
        // Deliberately no forceContextLoss(): the same <canvas> may be
        // reused by a StrictMode remount in the same document.
        renderer.dispose()
      }

      function onWindowResize() {
        if (disposed) return
        if (viewportChanged()) {
          resize()
          if (reducedMotion && lastList.length) sync(lastList, 0)
        }
      }
      window.addEventListener('resize', onWindowResize, { passive: true })

      if (cancelled) {
        disposeCore()
        return
      }

      // Replay whatever SpiderLayer asked for while the GLB was loading.
      const pending = lastSyncRef.current
      if (pending) {
        coreApi.sync(pending.spiders, reducedMotion ? 0 : pending.dtMs)
      }
    }

    load()

    return () => {
      cancelled = true
      if (disposeCore) {
        const dispose = disposeCore
        disposeCore = null
        dispose()
      }
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      className="spider-layer"
      aria-hidden="true"
      style={{ pointerEvents: 'none' }}
    />
  )
})

/*
 * Measure the posed model once. `scene` is the freshly loaded template at
 * the origin; posing it with the walk clip makes bbox/eye/bone positions
 * reflect on-screen geometry rather than the raw bind pose. Precise
 * Box3 expansion uses each SkinnedMesh's posed vertex positions.
 */
function measureModel(THREE, template, probeClip) {
  let probeMixer = null
  try {
    if (probeClip) {
      probeMixer = new THREE.AnimationMixer(template)
      const probeAction = probeMixer.clipAction(probeClip)
      probeAction.enabled = true
      probeAction.setLoop(THREE.Repeat, Infinity)
      probeAction.play()
      probeMixer.setTime(probeClip.duration * 0.3)
    }
  } catch {
    probeMixer = null
  }

  template.updateMatrixWorld(true)
  // getVertexPosition / precise Box3 read skeleton.boneMatrices, which the
  // renderer normally refreshes per frame — refresh them for the probe pose.
  template.traverse((obj) => {
    if (obj.isSkinnedMesh && obj.skeleton) obj.skeleton.update()
  })

  let box = null
  let size = new THREE.Vector3(2.8, 3.0, 0.65)
  let centre = new THREE.Vector3(0, 0, -0.295)
  try {
    const candidate = new THREE.Box3().setFromObject(template, true)
    if (candidate && !candidate.isEmpty()) {
      box = candidate
      size = box.getSize(new THREE.Vector3())
      centre = box.getCenter(new THREE.Vector3())
    }
  } catch {
    // Keep documented fallback dimensions.
  }

  let eyeCentre = null
  let eyeMesh = null
  template.traverse((obj) => {
    if (eyeMesh || !obj.isSkinnedMesh) return
    const name = `${obj.name || ''} ${(obj.material && obj.material.name) || ''}`
    if (/yeux|eye/i.test(name)) eyeMesh = obj
  })
  if (eyeMesh && eyeMesh.geometry && eyeMesh.geometry.getAttribute('position')) {
    const vertex = new THREE.Vector3()
    const sum = new THREE.Vector3()
    const count = eyeMesh.geometry.getAttribute('position').count
    for (let i = 0; i < count; i++) {
      eyeMesh.getVertexPosition(i, vertex)
      vertex.applyMatrix4(eyeMesh.matrixWorld)
      sum.add(vertex)
    }
    if (count > 0) eyeCentre = sum.multiplyScalar(1 / count)
  }

  const leftSum = new THREE.Vector3()
  const rightSum = new THREE.Vector3()
  let leftCount = 0
  let rightCount = 0
  const bonePos = new THREE.Vector3()
  template.traverse((obj) => {
    if (!obj.isBone) return
    const name = obj.name || ''
    const isLeft = /_L(?:[._]|$)/.test(name)
    const isRight = /_R(?:[._]|$)/.test(name)
    if (!isLeft && !isRight) return
    obj.getWorldPosition(bonePos)
    if (isLeft) {
      leftSum.add(bonePos)
      leftCount++
    } else {
      rightSum.add(bonePos)
      rightCount++
    }
  })

  if (probeMixer) {
    try {
      probeMixer.stopAllAction()
      probeMixer.uncacheRoot(template)
    } catch {
      // Template pose is re-driven by each clone's own mixer.
    }
  }

  return {
    box,
    size,
    centre,
    eyeCentre,
    leftAvg: leftCount ? leftSum.multiplyScalar(1 / leftCount) : null,
    rightAvg: rightCount ? rightSum.multiplyScalar(1 / rightCount) : null,
  }
}

function resolveCalibration(measured) {
  const axes = ['x', 'y', 'z']
  const size = measured.size || {}
  const sortedBySize = axes.slice().sort((a, b) => (size[a] || 0) - (size[b] || 0))
  let verticalAxis = sortedBySize[0] || MODEL_VERTICAL_FALLBACK_AXIS
  let headAxis = MODEL_HEAD_FALLBACK.axis
  let headSign = MODEL_HEAD_FALLBACK.sign
  let dorsalAxis = MODEL_DORSAL_FALLBACK.axis
  let dorsalSign = MODEL_DORSAL_FALLBACK.sign
  let lateralAxis = axes.find((axis) => axis !== headAxis && axis !== verticalAxis) || 'x'
  let leftSign = 1

  const planarAxes = axes.filter((axis) => axis !== verticalAxis)
  const centre = measured.centre
  if (measured.eyeCentre && centre) {
    const offset = {
      x: measured.eyeCentre.x - centre.x,
      y: measured.eyeCentre.y - centre.y,
      z: measured.eyeCentre.z - centre.z,
    }
    const byOffset = planarAxes
      .slice()
      .sort((a, b) => Math.abs(offset[b]) - Math.abs(offset[a]))
    const best = byOffset[0]
    const bestSize = size[best] || 0
    if (best && bestSize > 0 && Math.abs(offset[best]) > bestSize * 0.04) {
      headAxis = best
      headSign = offset[best] >= 0 ? 1 : -1
    }
  }

  lateralAxis = axes.find((axis) => axis !== headAxis && axis !== verticalAxis) || 'x'

  if (measured.leftAvg && measured.rightAvg) {
    const lateralDelta = measured.leftAvg[lateralAxis] - measured.rightAvg[lateralAxis]
    const lateralSize = size[lateralAxis] || 0
    if (lateralSize > 0 && Math.abs(lateralDelta) > lateralSize * 0.03) {
      leftSign = lateralDelta >= 0 ? 1 : -1
    }
  }

  // Manual overrides trump detection (see constants at the top).
  if (MODEL_HEAD_OVERRIDE && axes.includes(MODEL_HEAD_OVERRIDE.axis)) {
    headAxis = MODEL_HEAD_OVERRIDE.axis
    headSign = MODEL_HEAD_OVERRIDE.sign >= 0 ? 1 : -1
    lateralAxis = axes.find((axis) => axis !== headAxis && axis !== dorsalAxis) || lateralAxis
  }
  if (MODEL_DORSAL_OVERRIDE && axes.includes(MODEL_DORSAL_OVERRIDE.axis)) {
    dorsalAxis = MODEL_DORSAL_OVERRIDE.axis
    dorsalSign = MODEL_DORSAL_OVERRIDE.sign >= 0 ? 1 : -1
    lateralAxis = axes.find((axis) => axis !== headAxis && axis !== dorsalAxis) || lateralAxis
  }

  const axisVec = (axis, sign) => {
    const vec = { x: 0, y: 0, z: 0 }
    vec[axis] = sign
    return vec
  }
  const dominantAxis = (vec) => {
    const best = axes.slice().sort((a, b) => Math.abs(vec[b]) - Math.abs(vec[a]))[0]
    return best && Math.abs(vec[best]) > 0.5 ? best : null
  }
  const cross = (a, b) => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  })

  if (MODEL_DORSAL_OVERRIDE && axes.includes(MODEL_DORSAL_OVERRIDE.axis)) {
    // Left = dorsal x head for an anatomical right-handed frame.
    const leftVec = cross(axisVec(dorsalAxis, dorsalSign), axisVec(headAxis, headSign))
    const leftBest = dominantAxis(leftVec)
    if (leftBest) {
      lateralAxis = leftBest
      leftSign = leftVec[leftBest] >= 0 ? 1 : -1
    }
  } else {
    // Dorsal = head x left (right-handed anatomy); this also keeps the
    // resulting axis on the thinnest bbox axis in every consistent case.
    const dorsalVec = cross(axisVec(headAxis, headSign), axisVec(lateralAxis, leftSign))
    const dorsalBest = dominantAxis(dorsalVec)
    if (dorsalBest) {
      dorsalAxis = dorsalBest
      dorsalSign = dorsalVec[dorsalBest] >= 0 ? 1 : -1
    }
  }
  // The cross product of two distinct axes is always the third axis; keep
  // verticalAxis consistent with it for lift/size lookups.
  verticalAxis = dorsalAxis

  return { verticalAxis, headAxis, headSign, lateralAxis, leftSign, dorsalAxis, dorsalSign }
}
