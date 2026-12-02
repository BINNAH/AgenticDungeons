import * as THREE from 'three';
import { DIE_RADIUS, faces, normals, numbers, simulateThrow, vertices } from './physics';
import { diceThemes, type DiceTheme } from './themes';
import type { ThrowGesture } from './gesture';

/** No remote assets: the numbered faces and subtle stone grain are drawn locally. */
function faceTexture(value: number, theme: DiceTheme): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const colors = diceThemes[theme];
    ctx.fillStyle = colors.body;
    ctx.fillRect(0, 0, 256, 256);
    const light = ctx.createLinearGradient(0, 0, 256, 256);
    light.addColorStop(0, '#ffffff28'); light.addColorStop(.5, '#ffffff00'); light.addColorStop(1, '#00000035');
    ctx.fillStyle = light; ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1400; i++) {
        ctx.fillStyle = i % 2 ? '#ffffff08' : '#0000000c';
        ctx.fillRect(Math.random() * 256, Math.random() * 256, 1, 1);
    }
    ctx.strokeStyle = `${colors.ink}65`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(128, 22); ctx.lineTo(233, 225); ctx.lineTo(23, 225); ctx.closePath(); ctx.stroke();
    ctx.fillStyle = colors.ink;
    ctx.font = 'bold 83px Georgia, serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(value), 128, 153);
    if (value === 6 || value === 9) { ctx.fillRect(110, 194, 36, 3); }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
}

function makeDie(theme: DiceTheme): THREE.Group {
    const group = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(DIE_RADIUS, 0),
        new THREE.MeshStandardMaterial({ color: diceThemes[theme].ink, metalness: .55, roughness: .35 }));
    core.castShadow = true; group.add(core);
    faces.forEach((face, i) => {
        const center = face.reduce((v, index) => v.add(vertices[index]), new THREE.Vector3()).divideScalar(3);
        const points = face.flatMap(index => vertices[index].clone().lerp(center, .045).addScaledVector(normals[i], .004).toArray());
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
        geometry.setAttribute('uv', new THREE.Float32BufferAttribute([.5, 1, 0, 0, 1, 0], 2));
        geometry.computeVertexNormals();
        const material = new THREE.MeshStandardMaterial({ map: faceTexture(numbers[i], theme), metalness: .18, roughness: .33 });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true; mesh.receiveShadow = true;
        group.add(mesh);
    });
    return group;
}

function feltTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#bbbbbb'; ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 5000; i++) {
        ctx.fillStyle = i % 2 ? '#ffffff12' : '#00000018';
        ctx.fillRect(Math.random() * 128, Math.random() * 128, 1, 2);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(8, 3); texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

interface RendererOptions {
    values: number[]; kept: number; theme: DiceTheme; duration: number;
    gesture?: ThrowGesture;
    onImpact: (strength: number) => void; onLanded: () => void; onError: (error?: unknown) => void;
}

export interface DiceRenderer { dispose(): void; finish(): void }

export function createDiceRenderer(container: HTMLElement, options: RendererOptions): DiceRenderer {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    try { return initializeRenderer(renderer, container, options); }
    catch (error) {
        renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
        throw error;
    }
}

function initializeRenderer(renderer: THREE.WebGLRenderer, container: HTMLElement, options: RendererOptions): DiceRenderer {
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera();
    camera.position.set(0, 12, 6); camera.lookAt(0, .3, 0);
    const aspect = Math.max(1, container.clientWidth / Math.max(1, container.clientHeight));
    const width = Math.max(6, Math.min(18, aspect * 6 - 1));
    const recording = simulateThrow(options.values, width, Math.random, options.gesture);
    const { depth } = recording;
    const floor = new THREE.Mesh(new THREE.BoxGeometry(width + .3, .18, depth + .3),
        new THREE.MeshStandardMaterial({ color: '#101e24', map: feltTexture(), roughness: .95 }));
    floor.position.y = -.09; floor.receiveShadow = true; scene.add(floor);
    for (const [x, z, w, d] of [[0, -depth / 2 - .09, width + .35, .18], [0, depth / 2 + .09, width + .35, .18],
        [-width / 2 - .09, 0, .18, depth], [width / 2 + .09, 0, .18, depth]]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(w, .3, d), new THREE.MeshStandardMaterial({ color: '#947046', roughness: .48, metalness: .4 }));
        rail.position.set(x, .05, z); rail.castShadow = true; rail.receiveShadow = true; scene.add(rail);
    }
    scene.add(new THREE.HemisphereLight('#e0edff', '#36434b', 2.6));
    const light = new THREE.DirectionalLight('#fff1d5', 3.2);
    light.position.set(-3, 8, 3); light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    Object.assign(light.shadow.camera, { left: -11, right: 11, top: 6, bottom: -6 });
    light.shadow.bias = -.001; light.shadow.normalBias = .025; scene.add(light);
    const fill = new THREE.DirectionalLight('#84bbf6', 1.8); fill.position.set(5, 3, -4); scene.add(fill);
    const dice = options.values.map((_, i) => {
        const die = makeDie(options.theme);
        die.position.copy(recording.frames[0].positions[i]);
        die.quaternion.copy(recording.frames[0].rotations[i]).multiply(recording.orientations[i]);
        scene.add(die); return die;
    });
    container.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    const resize = () => {
        const w = container.clientWidth, h = container.clientHeight;
        if (!w || !h) return; // Minimized trays keep their settled canvas and camera.
        const halfHeight = Math.max(2.8, (width + 1) / (w / h) / 2);
        Object.assign(camera, { left: -halfHeight * w / h, right: halfHeight * w / h, top: halfHeight, bottom: -halfHeight, near: .1, far: 50 });
        camera.updateProjectionMatrix(); renderer.setSize(w, h); renderer.render(scene, camera);
    };
    resize();
    const observer = new ResizeObserver(resize); observer.observe(container);
    let disposed = false, animation = 0, lastFrame = -1, lastSound = -100, landed = false;
    const start = performance.now();
    const animate = (now: number) => {
        if (disposed) return;
        try {
            const progress = Math.max(0, Math.min(1, (now - start) / options.duration));
            const cursor = progress * (recording.frames.length - 1);
            const index = Math.floor(cursor), fraction = cursor - index;
            const frame = recording.frames[index], next = recording.frames[Math.min(index + 1, recording.frames.length - 1)];
            dice.forEach((die, i) => {
                die.position.copy(frame.positions[i]).lerp(next.positions[i], fraction);
                die.quaternion.copy(frame.rotations[i]).slerp(next.rotations[i], fraction).multiply(recording.orientations[i]);
            });
            let strength = 0;
            for (let i = lastFrame + 1; i <= index; i++) strength = Math.max(strength, recording.frames[i].impact);
            if (strength > .5 && now - lastSound > 45) { options.onImpact(strength); lastSound = now; }
            lastFrame = index;
            renderer.render(scene, camera);
            if (progress < 1) animation = requestAnimationFrame(animate);
            else if (!landed) {
                landed = true;
                dice.forEach((die, i) => {
                    if (i === options.kept) {
                        const top = die.children[numbers.indexOf(options.values[i]) + 1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
                        top.material.emissive.set(diceThemes[options.theme].ink).multiplyScalar(.12);
                        return;
                    }
                    die.traverse(obj => { if (obj instanceof THREE.Mesh) obj.material.color.multiplyScalar(.4); });
                });
                renderer.render(scene, camera);
                options.onLanded();
            }
        } catch (error) { options.onError(error); }
    };
    const lost = (event: Event) => { event.preventDefault(); options.onError(); };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    animation = requestAnimationFrame(animate);
    const dispose = () => {
        disposed = true; cancelAnimationFrame(animation); observer.disconnect();
        renderer.domElement.removeEventListener('webglcontextlost', lost);
        scene.traverse(object => {
            if (!(object instanceof THREE.Mesh)) return;
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of materials) { if ('map' in material) (material.map as THREE.Texture | null)?.dispose(); material.dispose(); }
        });
        light.shadow.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    };
    return { dispose, finish: () => { if (!disposed && !landed) { cancelAnimationFrame(animation); animate(start + options.duration); } } };
}
