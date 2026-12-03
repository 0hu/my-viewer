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
import { type CameraSample } from "./cameraSample.ts";
import { SCENES } from "./scenes.ts";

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

// 주행 경로: nuScenes scene-0655의 실제 ego pose (egoPath.ts, DECISIONS.md 43~46번).
// 원형 테스트 경로(CIRCLE_PATH)는 더 이상 안 쓴다 — 실제 경로로 교체 완료.
const DRIVE_SPEED = 0.3; // 초당 이동 거리. 경로 스케일이 원형(반지름 4)보다 훨씬 작아져서(약 ±1) 속도도 비례해 낮췄다.

function App() {
  // 캔버스를 붙일 <div>를 가리키는 손잡이. 처음엔 아직 div가 없으니 null.
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ViewerEngine | null>(null);
  const [layers, setLayers] = useState<LayerInfo[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // 프로젝트에는 있는데 아직 안 올라온 파일 이름들. (같은 이름이 여러 번 나올 수 있다)
  const [missingNames, setMissingNames] = useState<string[]>([]);
  const projectInputRef = useRef<HTMLInputElement>(null); // 숨겨 둔 JSON 선택창을 가리키는 손잡이
  // "이 사진 위치에서 보기" 중일 때 와이프 경계선 위치(0=전부 복원 화면, 100=전부 실사 사진).
  // 왼쪽(0~wipePosition%)엔 실사 사진을, 오른쪽엔 복원(splat) 화면을 그대로 보여준다.
  const [wipePosition, setWipePosition] = useState(50);
  // 지금 고른 장면과, 그 장면의 실제 ego 경로·카메라 샘플. 장면마다 다르므로
  // public/{sceneId}/ego_path.json, camera_samples.json을 fetch로 받아 온다.
  const [sceneId, setSceneId] = useState(SCENES[0].id);
  const [egoPath, setEgoPath] = useState<Vec3[]>([]);
  const [cameraSamples, setCameraSamples] = useState<CameraSample[]>([]);
  // 어느 지점·카메라를 보고 있는지. cameraSamples는 "지점 x 카메라 6종" 전부를 가진 평평한 배열이라,
  // 둘을 각각 고르고 찾아서(find) 쓴다.
  const [pointIndex, setPointIndex] = useState(0);
  const [cameraName, setCameraName] = useState("");
  const points = Array.from(new Set(cameraSamples.map((s) => s.pointIndex))).map((index) => ({
    index,
    label: cameraSamples.find((s) => s.pointIndex === index)!.pointLabel,
  }));
  const cameraOptions = Array.from(new Set(cameraSamples.map((s) => s.camera))).map((camera) => ({
    camera,
    label: cameraSamples.find((s) => s.camera === camera)!.cameraLabel,
  }));
  const currentSample =
    cameraSamples.find((s) => s.pointIndex === pointIndex && s.camera === cameraName) ??
    cameraSamples[0];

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
      // 그게 아니면 드롭다운의 첫 장면을 바로 불러온다.
      if (new URLSearchParams(location.search).has("sample")) {
        viewer.loadUrl("./butterfly.spz").catch((error) => {
          setErrorMessage(`샘플: ${error instanceof Error ? error.message : String(error)}`);
        });
      } else {
        loadScene(viewer, sceneId);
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

  // 장면 하나를 통째로 불러온다: 기존 레이어를 다 지우고, 그 장면의 splat과
  // 실제 ego 경로·카메라 샘플(public/{id}/*.json)을 받아 온다.
  async function loadScene(viewer: ViewerEngine, id: string) {
    setErrorMessage(null);
    try {
      const [pathRes, samplesRes] = await Promise.all([
        fetch(`./${id}/ego_path.json`),
        fetch(`./${id}/camera_samples.json`),
      ]);
      const path: Vec3[] = await pathRes.json();
      const samples: CameraSample[] = await samplesRes.json();
      setEgoPath(path);
      setCameraSamples(samples);
      setPointIndex(samples[0]?.pointIndex ?? 0);
      setCameraName(samples[0]?.camera ?? "");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setErrorMessage(`${id} 경로/카메라 샘플: ${message}`);
    }

    viewer.releaseCameraSnap();
    for (const layer of viewer.getLayers()) viewer.removeLayer(layer.id);
    try {
      await viewer.loadUrl(`./${id}/splat.ply`);
      // nuScenes splat은 전부 같은 체인(46번 결정)으로 export돼서 X축 -90도가 기본값이다.
      const splatLayer = viewer.getLayers().find((layer) => layer.name === "splat.ply");
      if (splatLayer) viewer.setLayerRotation(splatLayer.id, { x: -90, y: 0, z: 0 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setErrorMessage(`${id} splat: ${message}`);
    }
  }

  function handleChangeScene(id: string) {
    setSceneId(id);
    const viewer = viewerRef.current;
    if (!viewer) return;
    loadScene(viewer, id);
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
    viewerRef.current?.startLayerPath(id, egoPath, DRIVE_SPEED);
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

  // 실제 scene-0655의 카메라 샘플 포즈로 카메라를 고정한다. (4단계: 실사/복원 비교)
  function handleViewFromSample(sample: CameraSample) {
    viewerRef.current?.snapCameraToPose(sample.position, sample.quaternion, sample.fovYDeg);
  }

  function handleReleaseCameraSnap() {
    viewerRef.current?.releaseCameraSnap();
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
      {/* 4단계: 실사/복원 비교. 카메라를 실제 샘플 위치에 고정한 동안에만 보여준다.
          와이프: 사진을 clip-path로 왼쪽 wipePosition%만 잘라 보여줘서, 오른쪽은 그 아래의 splat 렌더링이 그대로 비친다. */}
      {viewerRef.current?.isCameraSnapped() && currentSample && (
        <>
          <img
            src={`./${sceneId}/${currentSample.photoFile}`}
            alt={`실제 ${currentSample.cameraLabel} 사진`}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
              clipPath: `inset(0 ${100 - wipePosition}% 0 0)`,
              pointerEvents: "none",
            }}
          />
          {/* 경계선: 사진과 splat 화면이 갈리는 자리를 눈으로 보여준다 */}
          <div
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: `${wipePosition}%`,
              width: 2,
              background: "white",
              pointerEvents: "none",
            }}
          />
        </>
      )}
      <PerfOverlay read={() => viewerRef.current?.getPerf() ?? null} />
      <h1>My Viewer</h1>
      <label style={{ position: "relative" }}>
        장면
        <select value={sceneId} onChange={(e) => handleChangeScene(e.target.value)}>
          {SCENES.map((scene) => (
            <option key={scene.id} value={scene.id}>
              {scene.label}
            </option>
          ))}
        </select>
      </label>{" "}
      <label style={{ position: "relative" }}>
        지점
        <select
          value={pointIndex}
          onChange={(e) => {
            const index = Number(e.target.value);
            setPointIndex(index);
            if (viewerRef.current?.isCameraSnapped()) {
              const sample = cameraSamples.find(
                (s) => s.pointIndex === index && s.camera === cameraName,
              );
              if (sample) handleViewFromSample(sample);
            }
          }}
        >
          {points.map((point) => (
            <option key={point.index} value={point.index}>
              {point.label}
            </option>
          ))}
        </select>
      </label>{" "}
      <label style={{ position: "relative" }}>
        카메라
        <select
          value={cameraName}
          onChange={(e) => {
            const camera = e.target.value;
            setCameraName(camera);
            if (viewerRef.current?.isCameraSnapped()) {
              const sample = cameraSamples.find(
                (s) => s.pointIndex === pointIndex && s.camera === camera,
              );
              if (sample) handleViewFromSample(sample);
            }
          }}
        >
          {cameraOptions.map((option) => (
            <option key={option.camera} value={option.camera}>
              {option.label}
            </option>
          ))}
        </select>
      </label>{" "}
      <button
        onClick={
          viewerRef.current?.isCameraSnapped()
            ? handleReleaseCameraSnap
            : () => currentSample && handleViewFromSample(currentSample)
        }
        disabled={!currentSample}
        style={{ position: "relative" }}
      >
        {viewerRef.current?.isCameraSnapped() ? "자유 시점으로" : "이 사진 위치에서 보기"}
      </button>
      {viewerRef.current?.isCameraSnapped() && (
        <label style={{ position: "relative" }}>
          {" "}와이프
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={wipePosition}
            onChange={(e) => setWipePosition(Number(e.target.value))}
          />
        </label>
      )}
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
                {layer.rotation[axis]}°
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
              {layer.scale}x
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
