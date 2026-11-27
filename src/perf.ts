// 성능 측정 도구. 엔진이 매 프레임 frame()을 부르고, 파일을 불러올 때 beginLoad()로 시간을 잰다.
// 숫자는 전부 performance.now() 기준(ms). 0 = 페이지가 열리기 시작한 순간(navigation start).
// React는 이 모듈을 모르고, 엔진의 getPerf()가 돌려주는 사본(PerfSnapshot)만 받는다. (2번 결정과 같은 원칙)

// 파일 하나를 불러오는 데 걸린 시간들. 모두 "불러오기 시작"부터 잰 경과 시간(ms).
export type LoadTiming = {
  name: string;
  bytes: number; // 받은(읽은) 파일 크기
  fetchMs: number | null; // 내려받기(또는 로컬 파일 읽기) 끝
  parseMs: number | null; // 해석 끝 (SplatMesh.initialized / glTF 파싱)
  firstFrameMs: number | null; // 처음으로 점이 화면에 그려진 프레임
  fullQualityMs: number | null; // 그리는 점 개수가 더 이상 안 바뀌고 정렬도 끝난 시점
};

export type PerfSnapshot = {
  fps: number; // 최근 0.5초 평균
  frameMs: number; // 최근 0.5초 평균 프레임 시간
  worstFrameMs: number; // 최근 0.5초 중 가장 오래 걸린 프레임 (끊김은 평균보다 이 값에서 보인다)
  activeSplats: number; // Spark가 지금 실제로 그리는 점 개수
  drawCalls: number; // 마지막 프레임의 draw call 수
  jsHeapMB: number | null; // JS 힙 사용량. Chrome 계열만 알려 준다 (다른 브라우저는 null)
  pageBytes: number; // 페이지가 지금까지 네트워크로 받은 바이트 (HTML·JS·CSS·데이터 전부, 압축된 크기)
  fcpMs: number | null; // 브라우저가 처음 무언가(제목·버튼)를 그린 시각 (First Contentful Paint)
  appReadyMs: number; // 엔진이 첫 프레임을 그린 시각 (페이지 시작 기준)
  loads: LoadTiming[]; // 최근 불러오기 기록 (최신이 앞)
};

// frame()이 Spark에서 읽는 값만 적어 둔 모양. SparkRenderer 전체를 알 필요가 없다.
type SplatRendererState = { activeSplats: number; sorting: boolean; sortDirty: boolean };

// 전체 품질 판단: 점 개수가 이 시간 동안 안 바뀌고 정렬도 쉬고 있으면 "다 그렸다"로 본다.
// (LoD를 쓰면 점이 조금씩 늘어나서, 첫 프레임과 전체 품질이 달라진다)
const SETTLE_MS = 500;
const FPS_WINDOW_MS = 500;
const MAX_LOADS = 5;

// 불러오기 하나를 추적하는 내부 기록. start는 절대 시각, 나머지는 LoadTiming에 경과 시간으로 들어간다.
type LoadTracker = {
  start: number;
  timing: LoadTiming;
  kind: "splat" | "gltf" | null; // 해석이 끝나야 정해진다
  lastActive: number; // 마지막으로 본 activeSplats
  lastChangeAt: number; // activeSplats가 마지막으로 바뀐 시각
};

// 밖(엔진)에 돌려주는 손잡이. 불러오기 단계가 끝날 때마다 부른다.
export type LoadHandle = {
  fetched: (bytes: number) => void;
  parsed: (kind: "splat" | "gltf") => void;
  failed: () => void;
};

export class PerfMonitor {
  private frames = 0;
  private windowStart = performance.now();
  private windowWorst = 0;
  private lastFrameAt = 0;
  private fps = 0;
  private frameMs = 0;
  private worstFrameMs = 0;
  private activeSplats = 0;
  private drawCalls = 0;
  private appReadyMs = 0;
  private readonly loads: LoadTracker[] = [];

  beginLoad(name: string): LoadHandle {
    const tracker: LoadTracker = {
      start: performance.now(),
      timing: { name, bytes: 0, fetchMs: null, parseMs: null, firstFrameMs: null, fullQualityMs: null },
      kind: null,
      lastActive: -1,
      lastChangeAt: 0,
    };
    this.loads.unshift(tracker);
    this.loads.length = Math.min(this.loads.length, MAX_LOADS);

    const elapsed = () => performance.now() - tracker.start;
    return {
      fetched: (bytes) => {
        tracker.timing.bytes = bytes;
        tracker.timing.fetchMs = elapsed();
      },
      parsed: (kind) => {
        tracker.kind = kind;
        tracker.timing.parseMs = elapsed();
      },
      failed: () => {
        const index = this.loads.indexOf(tracker);
        if (index !== -1) this.loads.splice(index, 1); // 실패한 기록은 남기지 않는다
      },
    };
  }

  // 렌더 루프에서 render() "다음에" 부른다. 그래야 "이번 프레임에 그려졌다"가 참이 된다.
  frame(now: number, spark: SplatRendererState, drawCalls: number) {
    // ── FPS: 0.5초 동안 프레임 수를 세서 평균을 낸다 ──
    if (this.lastFrameAt > 0) {
      this.windowWorst = Math.max(this.windowWorst, now - this.lastFrameAt);
    } else {
      this.appReadyMs = now; // 엔진이 그린 첫 프레임
    }
    this.lastFrameAt = now;
    this.frames++;
    const windowMs = now - this.windowStart;
    if (windowMs >= FPS_WINDOW_MS) {
      this.fps = (this.frames * 1000) / windowMs;
      this.frameMs = windowMs / this.frames;
      this.worstFrameMs = this.windowWorst;
      this.frames = 0;
      this.windowStart = now;
      this.windowWorst = 0;
    }

    this.activeSplats = spark.activeSplats;
    this.drawCalls = drawCalls;

    // ── 불러오기 중인 파일: 첫 프레임 / 전체 품질 시점 찾기 ──
    for (const load of this.loads) {
      const t = load.timing;
      if (t.parseMs === null || t.fullQualityMs !== null) continue; // 아직 해석 전이거나 이미 끝남

      if (t.firstFrameMs === null) {
        // glTF는 장면에 올린 다음 프레임에 바로 그려진다.
        // 스플랫은 Spark가 첫 정렬을 끝내야 activeSplats가 0보다 커지고, 그때부터 화면에 보인다.
        const drawn = load.kind === "gltf" || spark.activeSplats > 0;
        if (!drawn) continue;
        t.firstFrameMs = now - load.start;
        load.lastActive = spark.activeSplats;
        load.lastChangeAt = now;
        continue;
      }

      if (spark.activeSplats !== load.lastActive) {
        load.lastActive = spark.activeSplats;
        load.lastChangeAt = now;
      }
      const settled = now - load.lastChangeAt >= SETTLE_MS && !spark.sorting && !spark.sortDirty;
      if (load.kind === "gltf" || settled) {
        // 기다린 0.5초는 빼고, "마지막으로 바뀐 순간"을 전체 품질 시점으로 적는다
        t.fullQualityMs = (load.kind === "gltf" ? now : load.lastChangeAt) - load.start;
        console.info(`[perf] ${t.name}`, { ...t });
      }
    }
  }

  snapshot(): PerfSnapshot {
    // performance.memory는 표준이 아니라 타입에 없다. Chrome 계열에만 있다.
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;

    // 브라우저가 기록해 둔 네트워크 요청 목록에서 받은 바이트를 더한다.
    // transferSize = 실제로 네트워크를 탄 크기(헤더 포함, 압축 후). 캐시에서 읽으면 0.
    let pageBytes = 0;
    for (const entry of performance.getEntriesByType("navigation")) {
      pageBytes += (entry as PerformanceNavigationTiming).transferSize;
    }
    for (const entry of performance.getEntriesByType("resource")) {
      pageBytes += (entry as PerformanceResourceTiming).transferSize;
    }

    return {
      fps: this.fps,
      frameMs: this.frameMs,
      worstFrameMs: this.worstFrameMs,
      activeSplats: this.activeSplats,
      drawCalls: this.drawCalls,
      jsHeapMB: memory ? memory.usedJSHeapSize / 1024 / 1024 : null,
      pageBytes,
      fcpMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
      appReadyMs: this.appReadyMs,
      loads: this.loads.map((load) => ({ ...load.timing })),
    };
  }
}
