import type { CropSettings, LayerInfo, Vec3 } from "./ViewerEngine.ts";

// 프로젝트 파일(저장 파일)의 모양.
// - id는 실행할 때마다 새로 붙는 번호라서 저장하지 않는다. (Omit = "이 속성만 빼고")
// - 파일 자체(수십~수백 MB)는 넣지 않는다. 배치 정보만 저장하고, 불러올 때 같은 이름의 파일을 다시 올린다.
// - size는 "저장할 때의 파일 크기(바이트)". 불러올 때 다른 파일인지 가늠하는 데 쓴다.
//   예전에 저장한 파일에는 없을 수 있어서, 있어도 없어도 되게 둔다.
// - crop은 LayerInfo 모양(bounds 포함, null 가능) 그대로 저장하지 않는다. 그래서 일단 빼고, 아래에서 다시 정의한다.
//   · bounds는 파일을 올릴 때 엔진이 다시 재니까 저장할 필요가 없다 → CropSettings(enabled, center, size)만 저장
//   · 옛 저장 파일과 glTF 레이어에는 crop이 없으니 "있어도 없어도 되는" 칸(?)으로 둔다
export type ProjectLayer = Omit<LayerInfo, "id" | "crop"> & {
  size?: number;
  crop?: CropSettings;
};

export type ProjectFile = {
  version: 1; // 나중에 저장 형식이 바뀌어도 옛 파일을 구분하려고
  layers: ProjectLayer[];
};

// 화면 상태(LayerInfo[])를 저장용 JSON 글자로 바꾼다.
// 화면도 엔진도 모르는 순수한 변환 함수라서, 불러오기(parseProject)와 짝으로 둔다.
export function serializeProject(layers: LayerInfo[]): string {
  const project: ProjectFile = {
    version: 1,
    // 저장할 속성을 하나씩 직접 적는다. LayerInfo에 새 속성이 생기면 ProjectLayer와 어긋나서 타입 에러로 알려 준다.
    layers: layers.map((layer) => ({
      name: layer.name,
      visible: layer.visible,
      position: layer.position,
      rotation: layer.rotation,
      scale: layer.scale,
      // 크롭이 있는 레이어(스플랫)만 적는다. bounds는 빼고 세 칸만. (불러올 때 엔진이 다시 잰다)
      // 크롭이 없으면(glTF) undefined가 되고, JSON.stringify는 undefined 칸을 아예 안 쓴다.
      crop: layer.crop
        ? { enabled: layer.crop.enabled, center: layer.crop.center, size: layer.crop.size }
        : undefined,
    })),
  };
  return JSON.stringify(project, null, 2); // 2칸 들여쓰기로 사람이 읽기 쉽게
}

// ── 아래는 불러오기: JSON 글자 → ProjectFile ──
// 파일은 밖에서 온 "믿을 수 없는 글자"다. JSON.parse의 결과는 타입이 unknown이라고 보고,
// 모양을 하나씩 검사해서 맞는 것만 통과시킨다. 틀리면 무슨 문제인지 알려 주는 에러를 던진다.

type UnknownRecord = Record<string, unknown>;

// 객체인가? (배열과 null은 객체가 아니라고 본다)
function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 보통 숫자인가? (NaN, Infinity 같은 것은 거른다)
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseVec3(value: unknown, where: string): Vec3 {
  if (!isRecord(value)) throw new Error(`${where}가 {x, y, z} 모양이 아니에요`);
  const { x, y, z } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
    throw new Error(`${where}의 x, y, z가 숫자가 아니에요`);
  }
  return { x, y, z };
}

// 파일에서 읽은 crop이 { enabled, center, size } 모양인지 검사한다.
// size는 상자 길이라 0보다 커야 한다. (0이나 음수면 상자가 없어지거나 뒤집힌다)
function parseCrop(value: unknown, where: string): CropSettings {
  if (!isRecord(value)) throw new Error(`${where}가 객체가 아니에요`);
  const { enabled, center, size } = value;

  if (typeof enabled !== "boolean") {
    throw new Error(`${where}.enabled가 true/false가 아니에요`);
  }
  const parsedSize = parseVec3(size, `${where}.size`);
  if (parsedSize.x <= 0 || parsedSize.y <= 0 || parsedSize.z <= 0) {
    throw new Error(`${where}.size의 x, y, z는 0보다 커야 해요`);
  }

  return {
    enabled,
    center: parseVec3(center, `${where}.center`),
    size: parsedSize,
  };
}

function parseLayer(raw: unknown, index: number): ProjectLayer {
  const where = `layers[${index}]`;
  if (!isRecord(raw)) throw new Error(`${where}가 객체가 아니에요`);

  const { name, visible, position, rotation, scale, size, crop } = raw;
  if (typeof name !== "string" || name === "") {
    throw new Error(`${where}.name이 비어 있거나 글자가 아니에요`);
  }
  if (typeof visible !== "boolean") {
    throw new Error(`${where}.visible이 true/false가 아니에요`);
  }
  if (!isFiniteNumber(scale) || scale <= 0) {
    throw new Error(`${where}.scale이 0보다 큰 숫자가 아니에요`);
  }

  const layer: ProjectLayer = {
    name,
    visible,
    position: parseVec3(position, `${where}.position`),
    rotation: parseVec3(rotation, `${where}.rotation`),
    scale,
  };

  // size는 있을 때만 검사하고 담는다. (옛 저장 파일에는 없다)
  if (size !== undefined) {
    if (!isFiniteNumber(size) || size < 0) {
      throw new Error(`${where}.size가 0 이상의 숫자가 아니에요`);
    }
    layer.size = size;
  }

  // crop도 있을 때만 검사하고 담는다. (옛 저장 파일과 glTF 레이어에는 없다)
  if (crop !== undefined) {
    layer.crop = parseCrop(crop, `${where}.crop`);
  }
  return layer;
}

// JSON 글자를 읽어서 ProjectFile로 돌려준다. 문제가 있으면 에러를 던진다.
export function parseProject(text: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("프로젝트 파일이 올바른 JSON이 아니에요");
  }

  if (!isRecord(raw)) throw new Error("프로젝트 파일의 맨 바깥이 객체가 아니에요");

  const { version, layers } = raw;
  if (version !== 1) {
    throw new Error(`지원하지 않는 프로젝트 버전이에요: ${String(version)}`);
  }
  if (!Array.isArray(layers)) throw new Error("프로젝트 파일에 layers 목록이 없어요");

  return { version: 1, layers: layers.map((layer, i) => parseLayer(layer, i)) };
}
