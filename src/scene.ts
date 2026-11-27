import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";

export type Vec3 = { x: number; y: number; z: number };
export type LayerInfo = {
  id: string;
  name: string;
  visible: boolean;
  position: Vec3;
};

export function startScene(container: HTMLElement) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    0.1,
    1000,
  );
  camera.position.z = 10;

  const renderer = new THREE.WebGLRenderer({ antialias: true });

  renderer.setSize(window.innerWidth, window.innerHeight);
  container.appendChild(renderer.domElement);
  const sparkRenderer = new SparkRenderer({ renderer });
  scene.add(sparkRenderer);

  const butterfly = new SplatMesh({
    url: "https://sparkjs.dev/assets/splats/butterfly.spz",
  });
  butterfly.quaternion.set(1, 0, 0, 0);
  scene.add(butterfly);

  butterfly.initialized
    .then(() => {
      console.log("나비 로딩 완료");
    })
    .catch((error) => {
      console.error("나비 로딩 실패:", error);
    });

  const layers = new Map<string, { name: string; splat: SplatMesh }>();
  let nextLayerId = 1;

  async function loadFile(file: File) {
    const bytes = await file.arrayBuffer();
    const splat = new SplatMesh({ fileBytes: bytes, fileName: file.name });

    try {
      await splat.initialized;
    } catch (error) {
      // 1 실패한 스플랫 정리
      splat.dispose();
      // 2 에러를 다시 던지기
      throw error;
    }

    scene.add(splat);

    const id = `layer-${nextLayerId++}`;
    layers.set(id, { name: file.name, splat });
  }
  // const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  // const material = new THREE.MeshNormalMaterial();
  // const mesh = new THREE.Mesh(boxGeometry, material);
  // scene.add(mesh);

  function getLayers(): LayerInfo[] {
    return Array.from(layers, ([id, layer]) => ({
      id,
      name: layer.name,
      visible: layer.splat.visible,
      position: {
        x: layer.splat.position.x,
        y: layer.splat.position.y,
        z: layer.splat.position.z,
      },
    }));
  }

  function removeLayer(id: string) {
    const layer = layers.get(id);
    if (!layer) return;

    // 무대에서 내리기 → 메모리 돌려주기 → 명단에서 지우기
    scene.remove(layer.splat);
    layer.splat.dispose();
    ``;
    layers.delete(id);
  }

  function setLayerVisible(id: string, visible: boolean) {
    // 1) layers에서 id로 꺼내기 (없으면 return)
    // 2) 꺼낸 레이어의 splat.visible에 visible 대입
    const layer = layers.get(id);
    if (!layer) return;
    layer.splat.visible = visible;
  }

  function setLayerPosition(id: string, position: Vec3) {
    // 1) layers에서 id로 꺼내기 (없으면 return)
    const layer = layers.get(id);
    if (!layer) return;

    layer.splat.position.set(position.x, position.y, position.z);
  }

  const gridHelper = new THREE.GridHelper(10, 10);
  const axesHelper = new THREE.AxesHelper(2);

  scene.add(gridHelper);
  scene.add(axesHelper);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  // 창 크기가 바뀔 때마다 카메라 비율과 캔버스 크기를 새 창에 맞춘다.
  // 이름(onResize)을 붙여 둬야 나중에 "바로 이 함수"를 등록 해제할 수 있다.
  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix(); // aspect를 바꿨으니 투영 행렬 다시 계산
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener("resize", onResize);

  // 브라우저가 화면을 새로 그릴 때마다(보통 1초에 60번) 호출된다.
  renderer.setAnimationLoop(() => {
    // mesh.rotation.x += Math.PI / 180;
    // mesh.rotation.y += Math.PI / 180;

    controls.update(); // 관성 계산 → 카메라 위치 갱신
    renderer.render(scene, camera); // 갱신된 카메라로 찍기
  });

  // 정리 함수: 나중에 이걸 호출하면 startScene이 만든 것들을 모두 치운다.
  function dispose() {
    renderer.setAnimationLoop(null); // 렌더 루프 멈추기
    window.removeEventListener("resize", onResize); // resize 감지 해제
    butterfly.dispose(); // 나비 제거

    for (const { splat } of layers.values()) {
      splat.dispose();
    }
    sparkRenderer.dispose();
    controls.dispose(); // 캔버스에 걸어둔 마우스 감지 해제
    renderer.dispose(); // GPU 메모리 돌려주기
    renderer.domElement.remove(); // 페이지에서 캔버스 떼어내기
  }

  return {
    loadFile,
    getLayers,
    removeLayer,
    setLayerVisible,
    setLayerPosition,
    dispose,
  };
}
