import { useEffect, useState } from "react";
import type { PerfSnapshot } from "./perf.ts";

// 오른쪽 위 작은 측정 창. 매 프레임이 아니라 0.5초마다 한 번만 읽는다.
// (60fps마다 React 상태를 바꾸면 측정하는 쪽이 오히려 FPS를 깎는다)
export function PerfOverlay({ read }: { read: () => PerfSnapshot | null }) {
  const [snap, setSnap] = useState<PerfSnapshot | null>(null);

  useEffect(() => {
    const id = setInterval(() => setSnap(read()), 500);
    return () => clearInterval(id);
  }, [read]);

  if (!snap) return null;

  const ms = (v: number | null) => (v === null ? "…" : `${Math.round(v)} ms`);
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  const last = snap.loads[0];

  return (
    <pre className="perf">
      {`FPS ${snap.fps.toFixed(0)} (평균 ${snap.frameMs.toFixed(1)} ms, 최악 ${snap.worstFrameMs.toFixed(1)} ms)
그리는 점 ${snap.activeSplats.toLocaleString()} · draw call ${snap.drawCalls}
JS 힙 ${snap.jsHeapMB === null ? "알 수 없음" : `${snap.jsHeapMB.toFixed(0)} MB`}
받은 바이트 ${mb(snap.pageBytes)} · 화면 처음 뜸 ${ms(snap.fcpMs)} · 엔진 첫 프레임 ${ms(snap.appReadyMs)}`}
      {last &&
        `
── ${last.name} (${mb(last.bytes)})
받기 ${ms(last.fetchMs)} → 해석 ${ms(last.parseMs)}
첫 프레임 ${ms(last.firstFrameMs)} · 전체 품질 ${ms(last.fullQualityMs)}`}
    </pre>
  );
}
