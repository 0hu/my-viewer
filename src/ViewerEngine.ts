import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  SparkRenderer,
  SplatEdit,
  SplatEditRgbaBlendMode,
  SplatEditSdf,
  SplatEditSdfType,
  SplatMesh,
} from "@sparkjsdev/spark";
import { PerfMonitor, type LoadHandle, type PerfSnapshot } from "./perf.ts";

// 따라가는 카메라: 차의 뒤쪽으로 얼마나 물러나고(거리), 위로 얼마나 올릴지(높이)
const FOLLOW_DISTANCE = 8;
const FOLLOW_HEIGHT = 10;

// 엔진 ↔ React 사이의 약속(사본의 모양). 아직 scene.ts에도 같은 게 있고, App을 옮길 때 이쪽만 남긴다.
export type Vec3 = { x: number; y: number; z: number };
export type LayerInfo = {
  id: string;
  name: string;
  visible: boolean;
  position: Vec3;
  rotation: Vec3; // 각도(도, degree). Three.js 안에서는 라디안이지만 밖에는 사람이 쓰는 도 단위로 내보낸다.
  scale: number; // 전체 크기 배율(1 = 원래 크기). x/y/z를 따로 늘리면 모델이 찌그러져서 하나로 다룬다.
  crop: LayerCrop | null; // 스플랫만 크롭이 있다. glTF는 null.
};

// 크롭 상태의 사본. 모든 값은 레이어 "자기 좌표"(로컬) 기준이다.
// - size는 각 축의 "전체 길이". 사람이 보기 쉬운 값으로 내보내고, 엔진 안에서만 반 길이로 바꾼다.
// - bounds는 처음 불러왔을 때의 모델 범위. 바뀌지 않고, 슬라이더 범위로만 쓴다.
export type LayerCrop = {
  enabled: boolean;
  center: Vec3;
  size: Vec3;
  bounds: { min: Vec3; max: Vec3 };
};

// 바깥에서 바꿀 수 있는 크롭 값. bounds는 엔진이 정하는 거라 빼 둔다.
export type CropSettings = Omit<LayerCrop, "bounds">;

function toVec3(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

// 레이어의 "배치" 네 가지. LayerInfo에서 id·name·crop을 뺀 것과 같다(Pick = "이 속성만 골라서").
// LayerInfo가 바뀌면 이 타입도 따라 바뀌어서, 배치를 입히는 코드가 어긋나면 타입 에러로 알려 준다.
// crop은 프로젝트 파일에서 올 때만 있는 "선택" 칸이다. (옛 파일·glTF에는 없다)
export type LayerLayout = Pick<
  LayerInfo,
  "visible" | "position" | "rotation" | "scale"
> & {
  crop?: CropSettings;
};

// 레이어 하나의 "진짜 자료". 파일 종류(스플랫, glTF)가 달라도 엔진은 이 모양으로만 다룬다.
// - object: 무대(scene)에 올릴 수 있는 물체. SplatMesh도 glTF 장면도 결국 THREE.Object3D다.
//           그래서 visible / position / rotation 코드는 종류와 상관없이 똑같이 쓴다.
// - dispose: 종류마다 메모리 치우는 방법이 달라서, 만든 쪽이 "치우는 법"을 같이 넘겨준다.
type Layer = {
  name: string;
  object: THREE.Object3D;
  dispose: () => void;
  crop?: CropBox; // 스플랫 레이어만 가진다. glTF는 SplatEdit가 안 먹으니까 없다.
};

// 크롭 박스 한 벌. 세 물체가 부모-자식으로 이어져 있다.
//   SplatMesh ─ edit(SplatEdit) ─ box(SplatEditSdf) ─ outline(노란 선)
// - edit: "이 안의 모양들로 스플랫을 고쳐라"라는 규칙 묶음. visible을 끄면 규칙 전체가 꺼진다.
// - box: 실제 상자 모양. position = 중심, scale = 각 축 "반" 길이(half-extent).
// - bounds: 처음 불러왔을 때 모델의 범위(로컬 좌표). 나중에 슬라이더 범위로 쓴다.
type CropBox = {
  edit: SplatEdit;
  box: SplatEditSdf;
  outline: THREE.LineSegments;
  bounds: THREE.Box3;
};

// 스플랫 하나에 크롭 박스를 만들어 붙인다. 처음에는 모델 전체를 감싸고, 꺼진 상태로 시작한다.
function createCropBox(splat: SplatMesh): CropBox {
  const bounds = splat.getBoundingBox(); // SplatMesh 자기 좌표계 기준 범위

  // MULTIPLY: 상자 모양 안쪽 스플랫의 색·불투명도에 sdf의 값(opacity 0)을 곱한다 → 안쪽이 사라진다.
  // invert: true: "안쪽"과 "바깥"을 뒤집는다 → 상자 "바깥"이 사라지고 안쪽만 남는다. = 크롭
  const edit = new SplatEdit({
    rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY,
    invert: true,
  });

  const box = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity: 0 });
  bounds.getCenter(box.position);
  bounds.getSize(box.scale).multiplyScalar(0.5); // 전체 길이 → 반 길이

  // 노란 테두리: 한 변이 2인 상자(-1~+1)의 모서리 선. box의 자식이라 box.scale(반 길이)이 곱해져서
  // -1~+1 × 반 길이 = 딱 크롭 영역과 같은 크기가 된다.
  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)),
    new THREE.LineBasicMaterial({ color: 0xffff00 }),
  );

  box.add(outline);
  edit.add(box);
  splat.add(edit); // SplatMesh의 자식이라 이 스플랫에만 적용되고, 레이어를 옮기면 같이 따라간다

  edit.visible = false; // 크롭 꺼짐 = 규칙도 안 먹고, 테두리도 안 보인다
  return { edit, box, outline, bounds };
}

// 크롭 값(켜짐·중심·전체 길이)을 진짜 상자에 입힌다. 전체 길이 → 반 길이 변환은 여기 한 곳에서만 한다.
// (setLayerCrop과 applyLayout이 같이 쓴다)
function applyCropSettings(crop: CropBox, settings: CropSettings) {
  crop.edit.visible = settings.enabled;
  crop.box.position.set(
    settings.center.x,
    settings.center.y,
    settings.center.z,
  );
  crop.box.scale.set(
    settings.size.x / 2,
    settings.size.y / 2,
    settings.size.z / 2,
  );
}

// glTF 장면 안의 모든 메시를 돌면서 GPU 메모리(지오메트리, 재질, 텍스처)를 돌려준다.
function disposeObject3D(root: THREE.Object3D) {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;

    child.geometry.dispose();
    const materials = Array.isArray(child.material)
      ? child.material
      : [child.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

// rotation은 "도" 단위로 받는다. 도 → 라디안으로 바꿔서 Three.js에 넘긴다.
// (변환 코드를 한 곳에 두려고 밖으로 뺐다. setLayerRotation과 applyLayout이 같이 쓴다.)
function setRotationInDegrees(object: THREE.Object3D, rotation: Vec3) {
  object.rotation.set(
    THREE.MathUtils.degToRad(rotation.x),
    THREE.MathUtils.degToRad(rotation.y),
    THREE.MathUtils.degToRad(rotation.z),
  );
}

// 레이어 하나에 배치(보이기·위치·회전·크기 + 있으면 크롭)를 입힌다.
// "알림(notify)"은 하지 않는다. 부른 쪽이 필요할 때 한 번만 한다.
// 크롭 상자(layer.crop)까지 닿아야 해서 물체(object)가 아니라 레이어(layer)를 받는다.
function applyLayout(layer: Layer, layout: LayerLayout) {
  const object = layer.object;
  object.visible = layout.visible;
  object.position.set(layout.position.x, layout.position.y, layout.position.z);
  setRotationInDegrees(object, layout.rotation);
  object.scale.setScalar(layout.scale);

  // 저장된 크롭이 있고, 이 레이어에 크롭 상자도 있을 때만 (glTF는 상자가 없으니 무시)
  if (layout.crop && layer.crop) {
    applyCropSettings(layer.crop, layout.crop);
  }
}

// 경로 주행 한 건의 상태. 레이어 하나가 "닫힌 곡선(루프)" 위를 일정한 속도로 달린다.
// - curve: 지나갈 점들을 부드럽게 이은 곡선. 마지막 점에서 첫 점으로 다시 이어진다.
// - length: 곡선 전체 길이(월드 단위). 한 바퀴가 몇 칸인지 알아야 "속도 → 진행 비율"로 바꿀 수 있다.
// - speed: 초당 몇 칸을 가는지.
// - distance: 지금까지 달린 거리. 매 프레임 speed × 경과 시간만큼 늘어난다.
// - yawOffset: 모델의 "앞"이 +Z가 아닐 때 맞추는 보정 각도(라디안).
type PathAnim = {
  curve: THREE.CatmullRomCurve3;
  length: number;
  speed: number;
  distance: number;
  yawOffset: number;
};

// 클로저(startScene) 대신 클래스로 만든 엔진.
// 기본 무대 + 레이어 관리.
export class ViewerEngine {
  // ── 필드: startScene 안에 흩어져 있던 지역 변수들. 이제 이 목록이 목차다. ──
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sparkRenderer: SparkRenderer;
  private readonly controls: OrbitControls;
  private readonly perf = new PerfMonitor(); // FPS·불러오기 시간 측정 (perf.ts)

  // 레이어: 진짜 자료(칠판). 밖에는 getLayers()로 사본(종이)만 내보낸다.
  private readonly layers = new Map<string, Layer>();
  private nextLayerId = 1; // 한 번 쓴 번호는 다시 쓰지 않는다

  // 프로젝트에는 있는데 아직 안 올라온 파일의 배치. 이름별 대기열이고, 올라오면 하나씩 꺼내 쓴다.
  private readonly pendingLayouts = new Map<string, LayerLayout[]>();

  // 구독자 명단: "레이어가 바뀌면 알려 주세요" 하고 등록한 함수들.
  // Set은 같은 함수를 두 번 넣어도 한 번만 들어간다.
  private readonly listeners = new Set<() => void>();

  // 경로를 달리는 중인 레이어들(레이어 id → 주행 상태).
  private readonly paths = new Map<string, PathAnim>();
  private lastTime = 0; // 지난 프레임 시각(ms). 이번 시각과의 차이가 "경과 시간(dt)"이다.

  // 카메라가 따라가는 레이어의 id. null이면 평소처럼 마우스로 돌리는 자유 시점.
  private followId: string | null = null;

  // "이 사진 위치에서 보기"로 카메라를 특정 포즈에 고정한 상태인지. true면 followId처럼 controls.update()를 건너뛴다.
  private cameraSnapped = false;
  private readonly defaultFov: number;

  // 이벤트 함수는 "화살표 함수 필드"로 만든다.
  // 화살표 함수는 만들어진 자리의 this(= 이 엔진)를 기억해서,
  // window가 나중에 불러도 this가 엔진으로 유지된다.
  private readonly onResize = () => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix(); // aspect를 바꿨으니 투영 행렬 다시 계산
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };

  // new ViewerEngine(container) 할 때 한 번 실행된다. (startScene을 호출하던 자리)
  constructor(container: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(
      75,
      window.innerWidth / window.innerHeight,
      0.1,
      1000,
    );
    this.camera.position.z = 10;
    this.defaultFov = this.camera.fov;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    container.appendChild(this.renderer.domElement);

    this.sparkRenderer = new SparkRenderer({ renderer: this.renderer });
    this.scene.add(this.sparkRenderer);

    this.scene.add(new THREE.GridHelper(10, 10));
    this.scene.add(new THREE.AxesHelper(2));

    // glTF 모델은 빛이 있어야 보인다. (스플랫은 스스로 색이 있어서 빛이 필요 없다.)
    this.scene.add(new THREE.AmbientLight(0xffffff, 1));
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(5, 10, 7);
    this.scene.add(sun);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    window.addEventListener("resize", this.onResize);

    // 브라우저가 화면을 새로 그릴 때마다(보통 1초에 60번) 호출된다.
    // time = 이번 프레임 시각(ms, performance.now()와 같은 기준)
    this.renderer.setAnimationLoop((time) => {
      // 경과 시간(초). 첫 프레임은 0, 탭을 오래 떠났다 돌아온 경우엔 순간이동하지 않게 0.1초로 제한한다.
      const dt = this.lastTime
        ? Math.min((time - this.lastTime) / 1000, 0.1)
        : 0;
      this.lastTime = time;
      this.updatePaths(dt); // 경로를 달리는 레이어들 움직이기
      this.updateFollowCamera(); // 따라가는 중이면 카메라를 차 뒤로 옮기기

      // 따라가는 중이거나 카메라를 특정 포즈에 고정한 중에는 건너뛴다.
      // (안 그러면 컨트롤이 카메라를 자기 타깃 쪽으로 도로 돌려 버린다)
      if (!this.followId && !this.cameraSnapped) this.controls.update(); // 관성 계산 → 카메라 위치 갱신
      this.renderer.render(this.scene, this.camera); // 갱신된 카메라로 찍기
      // 그린 "다음에" 잰다. 그래야 "이 프레임에 화면에 나왔다"가 맞는 말이 된다.
      this.perf.frame(
        time,
        this.sparkRenderer,
        this.renderer.info.render.calls,
      );
    });
  }

  // 파일을 읽어서 레이어로 추가한다. 로딩이 성공한 뒤에만 등록하고, 실패하면 에러를 위로 던진다.
  async loadFile(file: File) {
    const load = this.perf.beginLoad(file.name);
    try {
      const bytes = await file.arrayBuffer();
      load.fetched(bytes.byteLength);
      await this.addLayerFromBytes(file.name, bytes, load);
    } catch (error) {
      load.failed();
      throw error;
    }
  }

  // 주소(URL)에서 내려받아 레이어로 추가한다. 샘플(같은 사이트의 ./butterfly.spz)용.
  // loadFile과 다른 건 "바이트를 어디서 얻느냐"뿐이다. 그다음은 addLayerFromBytes가 똑같이 한다.
  async loadUrl(url: string) {
    const name = url.split("/").pop() || url;
    const load = this.perf.beginLoad(name);
    try {
      const response = await fetch(url);
      // fetch는 404여도 에러를 던지지 않는다. 직접 확인해야 한다.
      if (!response.ok)
        throw new Error(
          `내려받기 실패: ${response.status} ${response.statusText}`,
        );
      const bytes = await response.arrayBuffer();
      load.fetched(bytes.byteLength);
      await this.addLayerFromBytes(name, bytes, load);
    } catch (error) {
      load.failed();
      throw error;
    }
  }

  // 지금 측정값의 사본. React가 0.5초마다 한 번씩 읽어 간다.
  getPerf(): PerfSnapshot {
    return this.perf.snapshot();
  }

  // 바이트 → 레이어 → 무대에 올리기. loadFile과 loadUrl이 같이 쓴다.
  private async addLayerFromBytes(
    name: string,
    bytes: ArrayBuffer,
    load: LoadHandle,
  ) {
    // 파일 종류에 따라 "읽는 방법"만 다르다. 결과는 둘 다 같은 Layer 모양이다. (어댑터)
    const isGltf = /\.(glb|gltf)$/i.test(name);
    const layer = isGltf
      ? await this.createGltfLayer(name, bytes)
      : await this.createSplatLayer(name, bytes);
    load.parsed(isGltf ? "gltf" : "splat"); // 여기부터 "첫 프레임"은 렌더 루프의 perf.frame()이 찾는다

    // 여기부터는 종류와 상관없이 똑같다.
    this.scene.add(layer.object);

    // 불러온 프로젝트가 이 이름의 배치를 기다리고 있었다면, 하나 꺼내서 입힌다.
    const queue = this.pendingLayouts.get(layer.name);
    const waiting = queue?.shift();
    if (waiting) applyLayout(layer, waiting);
    if (queue && queue.length === 0) this.pendingLayouts.delete(layer.name);

    const id = `layer-${this.nextLayerId++}`;
    this.layers.set(id, layer);
    this.notify(); // 알림은 여전히 한 번
  }

  // 프로젝트의 배치를 적용한다. 이름이 같은 레이어가 이미 있으면 바로 입히고(올린 순서대로),
  // 없으면 대기열에 적어 둔다. 아직 못 입힌 이름 목록을 돌려준다.
  loadProject(items: ReadonlyArray<{ name: string } & LayerLayout>): string[] {
    this.pendingLayouts.clear(); // 이전 프로젝트의 대기는 버린다

    const claimed = new Set<string>(); // 이번 불러오기에서 이미 짝지은 레이어 id
    const missing: string[] = [];

    for (const item of items) {
      const layout: LayerLayout = {
        visible: item.visible,
        position: item.position,
        rotation: item.rotation,
        scale: item.scale,
        crop: item.crop, // 없으면 undefined 그대로
      };

      let matchedId: string | null = null;
      for (const [id, layer] of this.layers) {
        if (layer.name === item.name && !claimed.has(id)) {
          matchedId = id;
          break;
        }
      }

      if (matchedId) {
        claimed.add(matchedId);
        applyLayout(this.layers.get(matchedId)!, layout);
      } else {
        const queue = this.pendingLayouts.get(item.name) ?? [];
        queue.push(layout);
        this.pendingLayouts.set(item.name, queue);
        missing.push(item.name);
      }
    }

    this.notify(); // 몇 개를 입혔든 한 번
    return missing;
  }

  private async createSplatLayer(
    name: string,
    bytes: ArrayBuffer,
  ): Promise<Layer> {
    const splat = new SplatMesh({ fileBytes: bytes, fileName: name });

    try {
      await splat.initialized;
    } catch (error) {
      splat.dispose(); // 실패한 스플랫 정리
      throw error; // 부른 쪽(App)이 알 수 있게 다시 던지기
    }

    const crop = createCropBox(splat);

    return {
      name,
      object: splat,
      crop,
      dispose: () => {
        // 테두리 선은 보통 Three.js 물체라 GPU 메모리를 직접 돌려줘야 한다
        crop.outline.geometry.dispose();
        (crop.outline.material as THREE.Material).dispose();
        splat.dispose();
      },
    };
  }

  private async createGltfLayer(
    name: string,
    bytes: ArrayBuffer,
  ): Promise<Layer> {
    // 읽기에 실패하면 여기서 에러가 던져진다. 아직 아무것도 만들어 두지 않았으니 치울 것도 없다.
    const gltf = await new GLTFLoader().parseAsync(bytes, "");
    const root = gltf.scene;

    return { name, object: root, dispose: () => disposeObject3D(root) };
  }

  // 구독: listener를 명단에 올리고, "구독 취소" 함수를 돌려준다.
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // 명단에 있는 모두에게 "바뀌었어요"를 알린다. 엔진 안에서만 쓴다.
  private notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  // 사본(종이) 만들기: Object3D 같은 무거운 객체는 빼고 평범한 값만 옮겨 적는다.
  getLayers(): LayerInfo[] {
    return Array.from(this.layers, ([id, layer]) => ({
      id,
      name: layer.name,
      visible: layer.object.visible,
      position: {
        x: layer.object.position.x,
        y: layer.object.position.y,
        z: layer.object.position.z,
      },
      // 라디안 → 도: 안쪽(Three.js)은 라디안, 바깥(React)은 도
      rotation: {
        x: THREE.MathUtils.radToDeg(layer.object.rotation.x),
        y: THREE.MathUtils.radToDeg(layer.object.rotation.y),
        z: THREE.MathUtils.radToDeg(layer.object.rotation.z),
      },
      scale: layer.object.scale.x, // 세 값이 항상 같게만 바꾸니까 x 하나만 읽으면 된다
      crop: layer.crop
        ? {
            enabled: layer.crop.edit.visible,
            center: toVec3(layer.crop.box.position),
            // 반 길이 → 전체 길이: 안쪽(Spark)은 반 길이, 바깥(React)은 전체 길이
            size: toVec3(layer.crop.box.scale.clone().multiplyScalar(2)),
            bounds: {
              min: toVec3(layer.crop.bounds.min),
              max: toVec3(layer.crop.bounds.max),
            },
          }
        : null,
    }));
  }

  // 크롭 상자 안에 남는 스플랫 개수를 JS로 직접 센다. (Spark가 GPU에서 하는 안/밖 판단을 똑같이 따라 함)
  // 점이 수십만 개라 무겁다. 슬라이더마다 부르지 말고, 필요할 때(버튼) 한 번만 부른다.
  countSplatsInCrop(id: string): { inside: number; total: number } | null {
    const layer = this.layers.get(id);
    if (!layer?.crop || !(layer.object instanceof SplatMesh)) return null;
    const { box } = layer.crop;

    // 1) "상자 좌표 → 스플랫 좌표" 행렬을 만든다. 위치·회전만 넣고 크기는 1.
    //    (크기 = 반 길이는 아래에서 따로 비교한다. Spark도 똑같이 크기를 떼어 놓는다.)
    //    edit는 위치·회전이 없는(항등) 중간 부모라서, box의 행렬만 보면 된다.
    const boxToSplat = new THREE.Matrix4().compose(
      box.position,
      box.quaternion,
      new THREE.Vector3(1, 1, 1),
    );
    // 2) 역행렬 = "스플랫 좌표 → 상자 좌표". 이걸로 점을 옮기면 상자가 원점의 반듯한 상자가 된다.
    const splatToBox = boxToSplat.invert();
    const half = box.scale; // 반 길이

    // 3) 점마다: 상자 좌표로 옮기고 → 세 축 모두 |p'| ≤ 반 길이면 안쪽
    //    forEachSplat의 center는 스플랫 "자기 좌표"다. 상자도 스플랫의 자식이니 같은 좌표계에서 비교된다.
    //    (그래서 레이어의 위치·회전·크기는 신경 쓸 필요가 없다)
    const p = new THREE.Vector3(); // 수십만 번 new 하지 않도록 하나를 재사용
    let inside = 0;
    let total = 0;
    layer.object.forEachSplat((_index, center) => {
      total++;
      p.copy(center).applyMatrix4(splatToBox);
      if (
        Math.abs(p.x) <= half.x &&
        Math.abs(p.y) <= half.y &&
        Math.abs(p.z) <= half.z
      ) {
        inside++;
      }
    });
    return { inside, total };
  }

  // 크롭 켜기/끄기 + 상자 중심·크기. size는 "전체 길이"로 받아서 반 길이로 바꿔 넣는다.
  setLayerCrop(id: string, crop: CropSettings) {
    const layer = this.layers.get(id);
    if (!layer?.crop) return; // 레이어가 없거나 glTF면 할 일이 없다

    applyCropSettings(layer.crop, crop); // 켜기/끄기 + 중심 + 크기(전체 → 반)
    this.notify();
  }

  removeLayer(id: string) {
    const layer = this.layers.get(id);
    if (!layer) return;

    // 무대에서 내리기 → 메모리 돌려주기 → 명단에서 지우기
    this.scene.remove(layer.object);
    layer.dispose();
    this.layers.delete(id);
    this.paths.delete(id); // 주행 중이었다면 같이 멈춘다
    if (this.followId === id) this.setFollowCamera(null); // 따라가던 레이어면 자유 시점으로 돌아간다
    this.notify();
  }

  setLayerVisible(id: string, visible: boolean) {
    const layer = this.layers.get(id);
    if (!layer) return;
    layer.object.visible = visible;
    this.notify();
  }

  setLayerPosition(id: string, position: Vec3) {
    const layer = this.layers.get(id);
    if (!layer) return;
    layer.object.position.set(position.x, position.y, position.z);
    this.notify();
  }

  // rotation은 "도" 단위로 받는다. (도 → 라디안 변환은 setRotationInDegrees가 한다)
  setLayerRotation(id: string, rotation: Vec3) {
    const layer = this.layers.get(id);
    if (!layer) return;
    setRotationInDegrees(layer.object, rotation);
    this.notify();
  }

  // 크기: setScalar는 x/y/z 세 값을 한 번에 같은 값으로 넣는다.
  setLayerScale(id: string, scale: number) {
    const layer = this.layers.get(id);
    if (!layer) return;
    layer.object.scale.setScalar(scale);
    this.notify();
  }

  // 배치 네 가지(보이기·위치·회전·크기)를 한 번에 입힌다. 알림은 마지막에 딱 한 번만 보낸다.
  // (프로젝트 불러오기에서 쓴다. 슬라이더는 한 속성씩 바꾸니까 위의 개별 메서드를 그대로 쓴다.)
  setLayerLayout(id: string, layout: LayerLayout) {
    const layer = this.layers.get(id);
    if (!layer) return;
    applyLayout(layer, layout);
    this.notify();
  }

  // 레이어를 경로 위에서 달리게 한다. points는 지나갈 점들(3개 이상), 마지막 점에서 첫 점으로 이어지는 루프다.
  // speed는 초당 이동 거리, yawOffsetDeg는 모델의 "앞"이 +Z 방향이 아닐 때 맞추는 보정(도).
  startLayerPath(id: string, points: Vec3[], speed: number, yawOffsetDeg = 0) {
    const layer = this.layers.get(id);
    if (!layer || points.length < 3) return;

    // 두 번째 인자 true = 닫힌 곡선. 점들을 부드럽게 지나가는 Catmull-Rom 곡선을 만든다.
    const curve = new THREE.CatmullRomCurve3(
      points.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
      true,
    );
    this.paths.set(id, {
      curve,
      length: curve.getLength(),
      speed,
      distance: 0,
      yawOffset: THREE.MathUtils.degToRad(yawOffsetDeg),
    });
  }

  stopLayerPath(id: string) {
    this.paths.delete(id);
  }

  // 매 프레임 호출: 달리는 레이어마다 거리를 늘리고, 그 지점의 위치와 진행 방향을 입힌다.
  // 위치가 프레임마다 바뀌지만 notify는 하지 않는다. (초당 60번 React를 다시 그리게 되니까)
  private updatePaths(dt: number) {
    for (const [id, anim] of this.paths) {
      const layer = this.layers.get(id);
      if (!layer) {
        this.paths.delete(id); // 레이어가 사라졌으면 주행 상태도 치운다
        continue;
      }

      anim.distance += anim.speed * dt;
      // 곡선 위 비율(0~1). % 1로 한 바퀴를 돌면 처음으로 돌아간다.
      const u = (anim.distance / anim.length) % 1;

      // getPointAt/getTangentAt은 "거리 기준"이라 점 간격이 달라도 일정한 속도로 간다.
      const position = anim.curve.getPointAt(u);
      const tangent = anim.curve.getTangentAt(u); // 진행 방향(길이 1)

      layer.object.position.copy(position);
      // 모델의 +Z가 "앞"이라고 가정하고, +Z를 진행 방향으로 돌리는 y축 회전각을 구한다.
      layer.object.rotation.y =
        Math.atan2(tangent.x, tangent.z) + anim.yawOffset;
    }
  }

  // 지금 카메라가 따라가는 레이어 id. 자유 시점이면 null. (App의 버튼 표시용)
  getFollowId(): string | null {
    return this.followId;
  }

  // 지금 카메라를 특정 포즈(실제 카메라 샘플 등)에 고정한 상태인지. (App의 버튼 표시용)
  isCameraSnapped(): boolean {
    return this.cameraSnapped;
  }

  // 카메라를 정확한 위치·방향(쿼터니언)·수직 화각으로 고정한다. "이 사진 위치에서 보기" 기능용.
  // 따라가기(followId)와 마찬가지로 OrbitControls.update()를 건너뛰게 한다.
  snapCameraToPose(
    position: Vec3,
    quaternion: { x: number; y: number; z: number; w: number },
    fovYDeg: number,
  ) {
    this.setFollowCamera(null); // 따라가는 중이었다면 먼저 풀기 (두 모드가 같이 카메라를 움직이면 안 된다)
    this.camera.position.set(position.x, position.y, position.z);
    this.camera.quaternion.set(
      quaternion.x,
      quaternion.y,
      quaternion.z,
      quaternion.w,
    );
    this.camera.fov = fovYDeg;
    this.camera.updateProjectionMatrix();
    this.cameraSnapped = true;
    this.notify();
  }

  // 카메라 고정을 풀고 마우스로 돌리는 자유 시점으로 돌아간다. 컨트롤의 회전 중심(target)을
  // "카메라가 보던 방향으로 조금 앞"으로 옮겨서, 다음 update()가 카메라를 홱 돌리지 않게 한다.
  releaseCameraSnap() {
    if (!this.cameraSnapped) return;
    this.cameraSnapped = false;
    this.camera.fov = this.defaultFov;
    this.camera.updateProjectionMatrix();

    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
      this.camera.quaternion,
    );
    this.controls.target.copy(this.camera.position).addScaledVector(forward, 5);
    this.notify();
  }

  // 카메라가 따라갈 레이어를 정한다. null이면 마우스로 돌리는 자유 시점으로 돌아간다.
  setFollowCamera(id: string | null) {
    if (id !== null && !this.layers.has(id)) return; // 없는 레이어는 무시
    if (id !== null) this.cameraSnapped = false; // 따라가기 시작하면 사진 포즈 고정은 해제
    const prevId = this.followId;
    this.followId = id;

    // 자유 시점으로 돌아갈 때: 컨트롤의 회전 중심(target)을 방금까지 보던 차로 옮긴다.
    // 따라가는 동안 controls.update()를 건너뛰어서 target이 옛 자리에 남아 있다.
    // 그대로 두면 다음 update()가 카메라를 그 옛 target 쪽으로 홱 돌려 버린다.
    if (id === null && prevId) {
      const prev = this.layers.get(prevId);
      if (prev) this.controls.target.copy(prev.object.position);
    }
    this.notify(); // 버튼 표시(따라가기/자유 시점)가 바뀌어야 하니 한 번만 알린다
  }

  // 매 프레임 호출: 따라가는 중이면 카메라를 차 뒤쪽 위로 옮기고 차를 바라보게 한다.
  private updateFollowCamera() {
    if (!this.followId) return; // 자유 시점이면 할 일 없음
    const layer = this.layers.get(this.followId);
    if (!layer) return;

    const car = layer.object.position;
    // 차가 실제로 달리는 방향의 각도. yawOffset은 "모델을 돌려 준 각도"일 뿐 진행 방향이 아니라서 뺀다.
    // (주행 중이 아니면 보정이 없으니 0)
    const yaw =
      layer.object.rotation.y - (this.paths.get(this.followId)?.yawOffset ?? 0);

    // ① yaw로 차의 앞 방향(수평, 길이 1)을 만든다. Ry(yaw)를 (0,0,1)에 곱한 결과.
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));

    // ② 카메라가 있을 자리 = 차에서 "앞의 반대"로 FOLLOW_DISTANCE, 위로 FOLLOW_HEIGHT.
    // 레이어의 "크기" 배율만큼 같이 줄여/늘려서, 차를 축소한 장면(예: 실제 스케일 splat)에서도
    // 카메라가 차 크기에 비례한 거리를 유지한다.
    const scale = layer.object.scale.x;
    const desired = car.clone();

    desired.addScaledVector(forward, -FOLLOW_DISTANCE * scale); // 뒤로 물러나기 (x, z 동시에)
    desired.y += FOLLOW_HEIGHT * scale;
    this.camera.position.copy(desired);

    // ③ 차를 바라보게 한다. lookAt은 카메라의 회전을 "이 점을 향하도록" 바로 계산해 준다.
    this.camera.lookAt(car);

    // ③ 빈칸: 카메라가 차를 바라보게 하는 한 줄.
    this.camera.lookAt(car);
  }

  // 정리: 만든 것의 반대 순서로 치운다.
  dispose() {
    this.renderer.setAnimationLoop(null); // 렌더 루프 멈추기
    window.removeEventListener("resize", this.onResize); // resize 감지 해제

    for (const layer of this.layers.values()) {
      layer.dispose(); // 남아 있는 레이어 전부 정리 (종류별 치우는 법은 레이어가 알고 있다)
    }
    this.layers.clear();
    this.paths.clear();
    this.listeners.clear(); // 구독자 명단도 비우기
    this.pendingLayouts.clear();

    this.sparkRenderer.dispose();
    this.controls.dispose(); // 캔버스에 걸어둔 마우스 감지 해제
    this.renderer.dispose(); // GPU 메모리 돌려주기
    this.renderer.domElement.remove(); // 페이지에서 캔버스 떼어내기
  }
}
