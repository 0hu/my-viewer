// 장면별 카메라 샘플(6개 지점 x 카메라 6종)의 타입. 실제 값은 public/{sceneId}/camera_samples.json에서
// fetch로 받아 온다 (D:\nuscenes-pipeline\scripts\export_camera_sample.py로 장면마다 미리 뽑아 둔 것).
export type CameraSample = {
  id: string;
  pointLabel: string;
  pointIndex: number;
  camera: string;
  cameraLabel: string;
  position: { x: number; y: number; z: number };
  quaternion: { x: number; y: number; z: number; w: number };
  fovYDeg: number;
  aspect: number;
  photoFile: string;
};
