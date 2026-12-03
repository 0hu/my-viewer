// nuScenes-mini 10개 장면 전부 학습 완료 (D:\nuscenes-pipeline\scripts\train_all_scenes.py).
// 각 장면의 splat.ply/ego_path.json/camera_samples.json/카메라 샘플 사진은 public/{id}/ 아래에 있다.
export type SceneInfo = { id: string; label: string };

export const SCENES: SceneInfo[] = [
  { id: "scene-0655", label: "scene-0655" },
  { id: "scene-0061", label: "scene-0061" },
  { id: "scene-0103", label: "scene-0103" },
  { id: "scene-0553", label: "scene-0553" },
  { id: "scene-0757", label: "scene-0757" },
  { id: "scene-0796", label: "scene-0796" },
  { id: "scene-0916", label: "scene-0916" },
  { id: "scene-1077", label: "scene-1077 (야간)" },
  { id: "scene-1094", label: "scene-1094 (야간)" },
  { id: "scene-1100", label: "scene-1100 (야간)" },
];
