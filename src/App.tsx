import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type {
  ViewerEngine,
  CropSettings,
  LayerCrop,
  LayerInfo,
  Vec3,
} from "./ViewerEngine.ts";
import { parseProject, serializeProject } from "./project.ts";
import { PerfOverlay } from "./PerfOverlay.tsx";

const AXES = ["x", "y", "z"] as const;

// 크롭 슬라이더 묶음. 엔진은 모르고, 받은 crop(사본)을 그리고 바뀐 값을 onChange로 올려 보내기만 한다.
// 슬라이더 범위는 bounds(처음 모델 범위)로 정한다. 모델마다 크기가 달라서 고정 숫자(-10~10)로는 안 맞는다.
function CropControls({
  crop,
  onChange: sendChange,
  onCount,
}: {
  crop: LayerCrop;
  onChange: (next: CropSettings) => void;
  onCount: () => { inside: number; total: number } | null;
}) {
  const { min, max } = crop.bounds;
  const settings: CropSettings = { enabled: crop.enabled, center: crop.center, size: crop.size };

  // 마지막으로 센 결과. 엔진 자료가 아니라 이 화면 조각만의 임시 표시라서 useState로 둔다.
  const [count, setCount] = useState<{ inside: number; total: number } | null>(null);

  // 상자가 바뀌면 예전 개수는 틀린 값이 되니 지운다. 그다음 원래대로 위로 올려 보낸다.
  const onChange = (next: CropSettings) => {
    setCount(null);
    sendChange(next);
  };

  // 한 축만 바꾼 새 Vec3를 만든다. (나머지 두 축은 그대로)
  const withAxis = (v: Vec3, axis: (typeof AXES)[number], value: number): Vec3 => ({
    ...v,
    [axis]: value,
  });

  return (
    <span>
      <label>
        <input
          type="checkbox"
          checked={crop.enabled}
          onChange={(e) => onChange({ ...settings, enabled: e.target.checked })}
        />
        크롭
      </label>
      {/* 꺼져 있으면 슬라이더는 숨긴다 */}
      {crop.enabled && (
        <>
          {" "}중심
          {AXES.map((axis) => {
            const extent = max[axis] - min[axis]; // 이 축의 모델 전체 길이
            return (
              <label key={axis}>
                {axis.toUpperCase()}
                <input
                  type="range"
                  min={min[axis]}
                  max={max[axis]}
                  step={extent / 100 || 0.01}
                  value={crop.center[axis]}
                  onChange={(e) =>
                    onChange({ ...settings, center: withAxis(crop.center, axis, Number(e.target.value)) })
                  }
                />
              </label>
            );
          })}{" "}
          크기
          {AXES.map((axis) => {
            const extent = max[axis] - min[axis];
            return (
              <label key={axis}>
                {axis.toUpperCase()}
                <input
                  type="range"
                  min={extent / 100 || 0.01} // 0이면 상자가 납작해져서 아무것도 안 남으니 아주 작은 값부터
                  max={extent || 1}
                  step={extent / 100 || 0.01}
                  value={crop.size[axis]}
                  onChange={(e) =>
                    onChange({ ...settings, size: withAxis(crop.size, axis, Number(e.target.value)) })
                  }
                />
              </label>
            );
          })}
          {/* 처음 상태(모델 전체를 감싸는 상자)로 되돌리기 */}
          <button
            onClick={() =>
              onChange({
                enabled: true,
                center: {
                  x: (min.x + max.x) / 2,
                  y: (min.y + max.y) / 2,
                  z: (min.z + max.z) / 2,
                },
                size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z },
              })
            }
          >
            크롭 초기화
          </button>{" "}
          {/* 무거운 계산이라 버튼을 눌렀을 때만 센다 */}
          <button onClick={() => setCount(onCount())}>남은 점 세기</button>
          {count && (
            <span>
              {" "}
              {count.inside.toLocaleString()} / {count.total.toLocaleString()}개 남음 (
              {((count.inside / Math.max(count.total, 1)) * 100).toFixed(1)}%)
            </span>
          )}
        </>
      )}
    </span>
  );
}

// 주행 테스트용 경로: 원점을 중심으로 반지름 4인 원을 8개 점으로 나눈 것. (엔진이 부드러운 곡선으로 이어 준다)
const CIRCLE_PATH: Vec3[] = Array.from({ length: 8 }, (_, i) => {
  const angle = (i / 8) * Math.PI * 2;
  return { x: Math.cos(angle) * 4, y: 0, z: Math.sin(angle) * 4 };
});
const DRIVE_SPEED = 2; // 초당 이동 거리

function App() {
  // 캔버스를 붙일 <div>를 가리키는 손잡이. 처음엔 아직 div가 없으니 null.
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ViewerEngine | null>(null);
  const [layers, setLayers] = useState<LayerInfo[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // 프로젝트에는 있는데 아직 안 올라온 파일 이름들. (같은 이름이 여러 번 나올 수 있다)
  const [missingNames, setMissingNames] = useState<string[]>([]);
  const projectInputRef = useRef<HTMLInputElement>(null); // 숨겨 둔 JSON 선택창을 가리키는 손잡이

  useEffect(() => {
    const container = containerRef.current; // (가) 손잡이가 가리키는 실제 div 꺼내기
    if (!container) return; // 혹시 없으면 아무것도 안 함

    // 무거운 엔진(Three.js + Spark, 번들의 대부분)은 화면이 먼저 뜬 뒤에 따로 내려받는다. (코드 분할)
    // import()는 "나중에 파일을 받아 오는" 약속(Promise)을 돌려준다.
    // 받는 사이 컴포넌트가 사라질 수 있어서(StrictMode는 개발 중 일부러 한 번 지웠다 다시 만든다) cancelled로 확인한다.
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    import("./ViewerEngine.ts").then(({ ViewerEngine }) => {
      if (cancelled) return;

      const viewer = new ViewerEngine(container);
      viewerRef.current = viewer;

      // 엔진이 "바뀌었어요" 하고 알릴 때마다 사본 목록을 다시 받아 React 상태에 넣는다.
      const unsubscribe = viewer.subscribe(() => setLayers(viewer.getLayers()));

      // 테스트 자동화가 숫자를 읽을 수 있게 window.__viewerPerf를 열어 둔다.
      (window as unknown as { __viewerPerf?: () => unknown }).__viewerPerf = () => viewer.getPerf();
      // 주소에 ?sample 이 붙어 있으면 같은 사이트의 샘플(나비)을 바로 불러온다. 측정을 매번 똑같이 시작하려는 용도.
      if (new URLSearchParams(location.search).has("sample")) {
        viewer.loadUrl("./butterfly.spz").catch((error) => {
          setErrorMessage(`샘플: ${error instanceof Error ? error.message : String(error)}`);
        });
      }

      cleanup = () => {
        unsubscribe();
        viewer.dispose();
        viewerRef.current = null;
      };
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  async function handleChangeInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;

    const viewer = viewerRef.current;
    if (!viewer) return;

    setErrorMessage(null); // 새 선택이 시작되면 이전 에러를 먼저 지운다

    for (const file of files) {
      try {
        await viewer.loadFile(file); // 성공하면 엔진이 알아서 구독자에게 알린다
        // 올라온 파일은 "아직 안 올린 목록"에서 한 번 뺀다. (같은 이름이면 하나만)
        setMissingNames((prev) => {
          const index = prev.indexOf(file.name);
          return index === -1 ? prev : prev.filter((_, i) => i !== index);
        });
      } catch (error) {
        // 실패: 이 파일만 건너뛰고 다음 파일로 계속
        const message = error instanceof Error ? error.message : String(error);
        setErrorMessage(`${file.name}: ${message}`);
      }
    }

    event.target.value = "";
  }

  async function handleLoadSample() {
    const viewer = viewerRef.current;
    if (!viewer) return;
    setErrorMessage(null);
    try {
      await viewer.loadUrl("./butterfly.spz");
    } catch (error) {
      setErrorMessage(`샘플: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function handleRemove(id: string) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.removeLayer(id);
  }

  function handleToggleVisible(id: string, visible: boolean) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.setLayerVisible(id, visible);
  }

  function handleChangePosition(id: string, position: Vec3) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.setLayerPosition(id, position);
  }

  function handleChangeRotation(id: string, rotation: Vec3) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.setLayerRotation(id, rotation);
  }

  function handleChangeScale(id: string, scale: number) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.setLayerScale(id, scale);
  }

  function handleStartDrive(id: string) {
    viewerRef.current?.startLayerPath(id, CIRCLE_PATH, DRIVE_SPEED);
  }

  function handleStopDrive(id: string) {
    viewerRef.current?.stopLayerPath(id);
  }

  // 토글: 이미 이 레이어를 따라가는 중이면 자유 시점으로, 아니면 이 레이어를 따라가게 한다.
  function handleToggleFollow(id: string) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.setFollowCamera(viewer.getFollowId() === id ? null : id);
  }

  function handleChangeCrop(id: string, crop: CropSettings) {
    const viewer = viewerRef.current;
    if (!viewer) return;

    viewer.setLayerCrop(id, crop);
  }

  // 고른 project.json을 읽어서 검사하고, 통과하면 엔진에 배치를 넘긴다.
  async function handleLoadProject(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // 같은 파일을 다시 골라도 onChange가 일어나도록 비운다
    if (!file) return;

    const viewer = viewerRef.current;
    if (!viewer) return;

    setErrorMessage(null);
    try {
      const project = parseProject(await file.text()); // 틀리면 여기서 에러가 던져진다
      setMissingNames(viewer.loadProject(project.layers));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setErrorMessage(`${file.name}: ${message}`);
    }
  }

  // 현재 배치를 project.json 파일로 내려받는다.
  function handleSaveProject() {
    const json = serializeProject(layers);

    // 글자를 "파일처럼 보이는 임시 주소"로 만들고, 보이지 않는 링크를 눌러서 다운로드시킨다.
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "project.json";
    link.click();
    URL.revokeObjectURL(url); // 임시 주소는 다 쓰면 치운다
  }

  return (
    <>
      <div ref={containerRef} className="viewer" />
      <PerfOverlay read={() => viewerRef.current?.getPerf() ?? null} />
      <h1>My Viewer</h1>
      {errorMessage && (
        <p style={{ position: "relative", color: "salmon" }}>{errorMessage}</p>
      )}
      <input
        type="file"
        multiple
        accept=".ply,.spz,.splat,.ksplat,.glb,.gltf"
        onChange={handleChangeInput}
        style={{ position: "relative" }}
      />
      <button onClick={handleLoadSample} style={{ position: "relative" }}>
        샘플 불러오기
      </button>
      <button
        onClick={handleSaveProject}
        disabled={layers.length === 0}
        style={{ position: "relative" }}
      >
        프로젝트 저장
      </button>
      <button onClick={() => projectInputRef.current?.click()} style={{ position: "relative" }}>
        프로젝트 불러오기
      </button>
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleLoadProject}
        style={{ display: "none" }}
      />
      {missingNames.length > 0 && (
        <p style={{ position: "relative", color: "khaki" }}>
          아직 올리지 않은 파일: {missingNames.join(", ")} (올리면 저장된 배치가 적용돼요)
        </p>
      )}
      <ul style={{ position: "relative" }}>
        {layers.map((layer) => (
          <li key={layer.id}>
            <input
              type="checkbox"
              checked={layer.visible}
              onChange={(e) => handleToggleVisible(layer.id, e.target.checked)}
            />
            {layer.name}{" "}
            {(["x", "y", "z"] as const).map((axis) => (
              <label key={axis}>
                {axis.toUpperCase()}
                <input
                  type="range"
                  min={-10}
                  max={10}
                  step={0.1}
                  value={layer.position[axis]}
                  onChange={(e) =>
                    handleChangePosition(layer.id, {
                      ...layer.position,
                      [axis]: Number(e.target.value),
                    })
                  }
                />
              </label>
            ))}{" "}
            회전
            {(["x", "y", "z"] as const).map((axis) => (
              <label key={axis}>
                {axis.toUpperCase()}
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={layer.rotation[axis]}
                  onChange={(e) =>
                    handleChangeRotation(layer.id, {
                      ...layer.rotation,
                      [axis]: Number(e.target.value),
                    })
                  }
                />
              </label>
            ))}
            <button onClick={() => handleChangeRotation(layer.id, { x: 0, y: 0, z: 0 })}>
              초기화
            </button>{" "}
            <label>
              크기
              <input
                type="range"
                min={0.1}
                max={5}
                step={0.1}
                value={layer.scale}
                onChange={(e) => handleChangeScale(layer.id, Number(e.target.value))}
              />
            </label>{" "}
            {/* crop이 null(glTF)이면 아무것도 안 그린다 */}
            {layer.crop && (
              <CropControls
                crop={layer.crop}
                onChange={(next) => handleChangeCrop(layer.id, next)}
                onCount={() => viewerRef.current?.countSplatsInCrop(layer.id) ?? null}
              />
            )}{" "}
            {/* crop이 없는 레이어(glTF = 차량)만 주행 버튼을 보여 준다 */}
            {!layer.crop && (
              <>
                <button onClick={() => handleStartDrive(layer.id)}>주행 시작</button>
                <button onClick={() => handleStopDrive(layer.id)}>주행 멈춤</button>{" "}
                <button onClick={() => handleToggleFollow(layer.id)}>
                  {viewerRef.current?.getFollowId() === layer.id ? "자유 시점" : "따라가기"}
                </button>{" "}
              </>
            )}
            <button onClick={() => handleRemove(layer.id)}>삭제</button>
          </li>
        ))}
      </ul>
    </>
  );
}

export default App;
