import * as THREE from 'three';
import { centeredDice, diceRevealScale, DIE_RADIUS, faces, normals, numbers, simulateThrow, vertices } from './physics';
import { diceBackgrounds, diceThemes, type DiceTheme } from './themes';
import { DEFAULT_DICE_APPEARANCE, type DiceBackground } from '@agentic-dungeons/engine/dice-appearance';
import { trayTexture } from './tray-texture';
import { seededRandom, type ThrowGesture } from './gesture';
import { faceAtlas, faceUvs, type FaceLabel } from './face-atlas';
import { canRenderDice, physicalDice } from './dice-types';
import { makePolyhedralDie } from './polyhedral-die';

/** No remote assets: the numbered faces and subtle stone grain are drawn locally. */
function faceTexture(theme: DiceTheme, result?: FaceLabel): THREE.CanvasTexture {
    const texture = new THREE.CanvasTexture(faceAtlas(theme, result));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
}

function makeDie(theme: DiceTheme, texture: THREE.Texture, value: number) {
    const group = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(DIE_RADIUS, 0),
        new THREE.MeshStandardMaterial({ color: diceThemes[theme].ink, metalness: .55, roughness: .35 }));
    core.castShadow = true; group.add(core);
    const points: number[] = [], uvs: number[] = [];
    faces.forEach((face, i) => {
        const center = face.reduce((v, index) => v.add(vertices[index]), new THREE.Vector3()).divideScalar(3);
        points.push(...face.flatMap(index => vertices[index].clone().lerp(center, .035).addScaledVector(normals[i], .004).toArray()));
        uvs.push(...faceUvs(numbers[i]));
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ map: texture, metalness: .1, roughness: .48 });
    const highlight = material.clone();
    highlight.emissive.set('#ffffff'); highlight.emissiveMap = texture; highlight.emissiveIntensity = 0;
    const resultFace = numbers.indexOf(value), offset = resultFace * 3;
    if (offset) geometry.addGroup(0, offset, 0);
    geometry.addGroup(offset, 3, 1);
    if (offset < 57) geometry.addGroup(offset + 3, 57 - offset, 0);
    const mesh = new THREE.Mesh(geometry, [material, highlight]);
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
    // A narrow gold rim identifies the kept face without obscuring its numeral.
    const face = faces[resultFace];
    const center = face.reduce((v, index) => v.add(vertices[index]), new THREE.Vector3()).divideScalar(3);
    const ring = [.035, .085].map(inset => face.map(index => vertices[index].clone().lerp(center, inset).addScaledVector(normals[resultFace], .01)));
    const border = new THREE.BufferGeometry().setFromPoints(face.flatMap((_, i) => {
        const next = (i + 1) % 3;
        return [ring[0][i], ring[0][next], ring[1][next], ring[0][i], ring[1][next], ring[1][i]];
    }));
    const outline = new THREE.MeshBasicMaterial({ color: '#f4cd84', transparent: true, opacity: 0, depthWrite: false });
    group.add(new THREE.Mesh(border, outline));
    return { group, material, highlight, outline, core: core.material };
}

const newRenderer = () => new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
let activeRenderers = 0;
let spare: { renderer: THREE.WebGLRenderer; release: () => void; timer: ReturnType<typeof setTimeout> } | undefined;

function clearSpare(): void {
    if (!spare) return;
    const old = spare; spare = undefined;
    clearTimeout(old.timer); old.release(); old.renderer.dispose(); old.renderer.forceContextLoss();
}

/** Reuse one context and its shader programs between rolls; retire it when idle. */
function keepRenderer(renderer: THREE.WebGLRenderer, release: () => void): void {
    renderer.domElement.remove();
    if (renderer.getContext().isContextLost()) { release(); renderer.dispose(); return; }
    clearSpare();
    spare = { renderer, release, timer: setTimeout(clearSpare, 30_000) };
}

/** Load artwork and open the graphics context before the first flick, while idle. */
export function prepareDiceAssets(theme: DiceTheme): void {
    faceAtlas(theme);
    if (!spare && !activeRenderers) {
        try { keepRenderer(newRenderer(), () => {}); } catch { /* The roll itself handles unavailable WebGL. */ }
    }
}

const dieImages = new Map<string, string>();

/** Photograph the same 3D die used in the tray, without a table or a context per combatant. */
export function renderDieImage(theme: DiceTheme, result: FaceLabel): string {
    return renderSingleDieImage(theme, 20, undefined, result);
}

/** Ready prompts use the same numbered meshes as a throw, without drawing a game result. */
export function renderReadyDieImage(theme: DiceTheme, sides: number, percentile?: 'tens' | 'units'): string {
    return renderSingleDieImage(theme, sides, percentile);
}

function renderSingleDieImage(theme: DiceTheme, sides: number, percentile?: 'tens' | 'units', result?: FaceLabel): string {
    const key = result ? `${theme}:${result.value}:${result.label}:${result.ink}` : `ready:${theme}:${sides}:${percentile ?? ''}`;
    const image = dieImages.get(key);
    if (image) return image;
    if (spare?.renderer.getContext().isContextLost()) clearSpare();
    const cached = spare; spare = undefined;
    if (cached) clearTimeout(cached.timer);
    const renderer = cached?.renderer ?? newRenderer();
    const scene = new THREE.Scene();
    const textures = new Set<THREE.Texture>();
    const release = () => {
        scene.traverse(object => {
            if (!(object instanceof THREE.Mesh)) return;
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.forEach(material => {
                if ('map' in material && material.map) textures.add(material.map as THREE.Texture);
                material.dispose();
            });
        });
        textures.forEach(texture => texture.dispose());
    };
    try {
        renderer.setPixelRatio(1);
        renderer.setSize(192, 192);
        renderer.setClearColor(0x000000, 0);
        renderer.shadowMap.enabled = false;
        const camera = new THREE.OrthographicCamera(-1.12, 1.12, 1.12, -1.12, .1, 50);
        camera.position.set(0, 12, 6); camera.lookAt(0, 0, 0);
        const value = result?.value ?? sides;
        const die = sides === 20 ? makeDie(theme, faceTexture(theme, result), value) : makePolyhedralDie(theme, sides, value, percentile);
        die.group.quaternion.copy(centeredDice([value], camera.quaternion, [sides]).rotations[0]);
        if (result) {
            die.material.color.setScalar(.65);
            // Keep modifier ink true to its color, even on ivory and other light dice.
            die.highlight.color.setScalar(0);
            die.highlight.emissiveIntensity = 1;
        } else {
            // Show adjacent faces so cubes and pyramids read as solids, not flat polygons.
            const tilt = sides === 4
                ? camera.quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(.18, -.9, -.12))).multiply(camera.quaternion.clone().invert())
                : new THREE.Quaternion().setFromEuler(new THREE.Euler(.3, -.4, -.12));
            die.group.quaternion.premultiply(tilt);
        }
        scene.add(die.group, new THREE.HemisphereLight('#e0edff', '#36434b', 1.4));
        const light = new THREE.DirectionalLight('#fff1d5', 3.2);
        light.position.copy(camera.position); scene.add(light);
        renderer.render(scene, camera);
        const snapshot = renderer.domElement.toDataURL('image/png');
        if (renderer.getContext().isContextLost()) throw new Error('Die image context lost');
        dieImages.set(key, snapshot);
        if (dieImages.size > 128) dieImages.delete(dieImages.keys().next().value!);
        cached?.release();
        keepRenderer(renderer, release);
        return snapshot;
    } catch (error) {
        release(); cached?.release();
        renderer.dispose(); renderer.forceContextLoss();
        throw error;
    }
}

interface RendererOptions {
    values: number[]; kept: number; theme: DiceTheme; duration: number; centerDuration: number;
    sides?: number[];
    keptIndices?: number[];
    background?: DiceBackground;
    /** Session rolls share a CSS table with their ready prompt; render only dice and shadows over it. */
    sharedTable?: boolean;
    gesture?: ThrowGesture;
    /** Optional deterministic seed for initial die orientation and button throws. */
    seed?: number;
    onImpact: (strength: number) => void; onLanded: () => void; onError: (error?: unknown) => void;
}

export interface DiceRenderer { dispose(): void; finish(): void; snapshot(): string }

export function createDiceRenderer(container: HTMLElement, options: RendererOptions): DiceRenderer {
    if (!canRenderDice(options.values, options.sides)) throw new Error('Unsupported dice result');
    if (spare?.renderer.getContext().isContextLost()) clearSpare();
    const cached = spare; spare = undefined;
    if (cached) clearTimeout(cached.timer);
    const renderer = cached?.renderer ?? newRenderer();
    activeRenderers++;
    try {
        const result = initializeRenderer(renderer, container, options);
        // The new materials have acquired their shared shader programs by now.
        cached?.release();
        return result;
    }
    catch (error) {
        activeRenderers--; cached?.release();
        renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
        throw error;
    }
}

function initializeRenderer(renderer: THREE.WebGLRenderer, container: HTMLElement, options: RendererOptions): DiceRenderer {
    const compact = container.clientWidth <= 480;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, compact ? 1.5 : 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera();
    camera.position.set(0, 12, 6); camera.lookAt(0, .3, 0);
    const aspect = Math.max(1, container.clientWidth / Math.max(1, container.clientHeight));
    const physical = physicalDice(options.values, options.sides, options.keptIndices ?? [options.kept]);
    const values = physical.map(d => d.value), sides = physical.map(d => d.sides);
    const columns = Math.min(5, physical.length), rows = Math.ceil(physical.length / columns);
    const revealScale = diceRevealScale(physical.length);
    const width = Math.max(6, columns * 2.2 + .4, Math.min(18, aspect * (compact ? 5.6 : 6) - 1));
    const random = options.seed !== undefined ? seededRandom(options.seed) : Math.random;
    const recording = simulateThrow(values, width, random, options.gesture, sides);
    const centered = centeredDice(values, camera.quaternion, sides);
    const resting = recording.frames.at(-1)!;
    const restingRotations = resting.rotations.map((rotation, i) => rotation.clone().multiply(recording.orientations[i]));
    const { depth } = recording;
    const background = options.background ?? DEFAULT_DICE_APPEARANCE.background;
    const tray = diceBackgrounds[background];
    const floor = new THREE.Mesh(new THREE.BoxGeometry(width + .3, .18, depth + .3),
        options.sharedTable ? new THREE.ShadowMaterial({ opacity: .25 })
            : new THREE.MeshStandardMaterial({ color: tray.floor, map: trayTexture(background), roughness: background === 'marble' ? .4 : .95 }));
    floor.position.y = -.09; floor.receiveShadow = true; scene.add(floor);
    for (const [x, z, w, d] of options.sharedTable ? [] : [[0, -depth / 2 - .09, width + .35, .18], [0, depth / 2 + .09, width + .35, .18],
        [-width / 2 - .09, 0, .18, depth], [width / 2 + .09, 0, .18, depth]]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(w, .3, d), new THREE.MeshStandardMaterial({ color: tray.rail, roughness: .48, metalness: .4 }));
        rail.position.set(x, .05, z); rail.castShadow = true; rail.receiveShadow = true; scene.add(rail);
    }
    const ambient = new THREE.HemisphereLight('#e0edff', '#36434b', 2.6); scene.add(ambient);
    const light = new THREE.DirectionalLight('#fff1d5', 3.2);
    light.position.set(-3, 8, 3); light.castShadow = true;
    const throwLightPosition = light.position.clone();
    const revealLightPosition = camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-14);
    light.shadow.mapSize.set(compact ? 512 : 1024, compact ? 512 : 1024);
    Object.assign(light.shadow.camera, { left: -11, right: 11, top: 6, bottom: -6 });
    light.shadow.bias = -.001; light.shadow.normalBias = .025; scene.add(light);
    const fill = new THREE.DirectionalLight('#84bbf6', 1.8); fill.position.set(5, 3, -4); scene.add(fill);
    const texture = physical.some(d => d.sides === 20) ? faceTexture(options.theme) : undefined;
    const dice = physical.map(({ value, sides, percentile }, i) => {
        const die = sides === 20 ? makeDie(options.theme, texture!, value) : makePolyhedralDie(options.theme, sides, value, percentile);
        die.group.position.copy(recording.frames[0].positions[i]);
        die.group.quaternion.copy(recording.frames[0].rotations[i]).multiply(recording.orientations[i]);
        scene.add(die.group); return die;
    });
    container.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    const resize = () => {
        const w = container.clientWidth, h = container.clientHeight;
        if (!w || !h) return; // Minimized trays keep their settled canvas and camera.
        const halfHeight = Math.max(2.8, (width + 1) / (w / h) / 2,
            physical.length > 1 ? columns * 2.2 * revealScale / (w / h) / 2 + .3 : 0,
            rows * 2.2 * revealScale / 2 + .3);
        Object.assign(camera, { left: -halfHeight * w / h, right: halfHeight * w / h, top: halfHeight, bottom: -halfHeight, near: .1, far: 50 });
        camera.updateProjectionMatrix(); renderer.setSize(w, h); renderer.render(scene, camera);
    };
    resize();
    const observer = new ResizeObserver(resize); observer.observe(container);
    let disposed = false, animation = 0, lastFrame = -1, lastSound = -100, landed = false;
    const start = performance.now();
    const centerStart = options.duration + 120;
    const end = centerStart + options.centerDuration;
    const animate = (now: number) => {
        if (disposed) return;
        try {
            const progress = Math.max(0, Math.min(1, (now - start) / options.duration));
            const cursor = progress * (recording.frames.length - 1);
            const index = Math.floor(cursor), fraction = cursor - index;
            const frame = recording.frames[index], next = recording.frames[Math.min(index + 1, recording.frames.length - 1)];
            dice.forEach(({ group: die }, i) => {
                die.position.copy(frame.positions[i]).lerp(next.positions[i], fraction);
                die.quaternion.copy(frame.rotations[i]).slerp(next.rotations[i], fraction).multiply(recording.orientations[i]);
            });
            const centering = Math.max(0, Math.min(1, (now - start - centerStart) / options.centerDuration));
            if (centering > 0) {
                const eased = centering * centering * (3 - 2 * centering);
                // Bring the key light square to the result face and fade the side
                // fill with the same easing as the dice, so adjacent faces recede.
                light.position.copy(throwLightPosition).lerp(revealLightPosition, eased);
                fill.intensity = 1.8 * (1 - eased);
                ambient.intensity = 2.6 - 1.2 * eased;
                dice.forEach(({ group: die, material, highlight, outline, core }, i) => {
                    die.position.copy(resting.positions[i]).lerp(centered.positions[i], eased);
                    die.quaternion.copy(restingRotations[i]).slerp(centered.rotations[i], eased);
                    die.scale.setScalar(1 + (revealScale - 1) * eased);
                    const kept = physical[i].kept;
                    material.color.setScalar(1 - (kept ? .25 : .6) * eased);
                    highlight.color.setScalar(1 - (kept ? 0 : .6) * eased);
                    highlight.emissiveIntensity = kept ? .65 * eased : 0;
                    outline.opacity = kept ? .9 * eased : 0;
                    core.color.set(diceThemes[options.theme].ink).multiplyScalar(1 - (kept ? 0 : .6) * eased);
                });
            }
            let strength = 0;
            for (let i = lastFrame + 1; i <= index; i++) strength = Math.max(strength, recording.frames[i].impact);
            if (strength > .5 && now - lastSound > 45) { options.onImpact(strength); lastSound = now; }
            lastFrame = index;
            renderer.render(scene, camera);
            if (centering < 1) animation = requestAnimationFrame(animate);
            else if (!landed) {
                landed = true;
                options.onLanded();
            }
        } catch (error) { options.onError(error); }
    };
    const lost = (event: Event) => { event.preventDefault(); options.onError(); };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    animation = requestAnimationFrame(animate);
    const release = () => {
        const textures = new Set<THREE.Texture>();
        scene.traverse(object => {
            if (!(object instanceof THREE.Mesh)) return;
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of materials) {
                if ('map' in material && material.map) textures.add(material.map as THREE.Texture);
                material.dispose();
            }
        });
        textures.forEach(texture => texture.dispose());
        light.shadow.dispose();
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true; cancelAnimationFrame(animation); observer.disconnect();
        renderer.domElement.removeEventListener('webglcontextlost', lost);
        activeRenderers--;
        keepRenderer(renderer, release);
    };
    return {
        dispose,
        finish: () => { if (!disposed && !landed) { cancelAnimationFrame(animation); animate(start + end); } },
        snapshot: () => {
            // Render immediately before capture; WebGL's drawing buffer is not preserved.
            renderer.render(scene, camera);
            return renderer.domElement.toDataURL('image/png');
        },
    };
}
