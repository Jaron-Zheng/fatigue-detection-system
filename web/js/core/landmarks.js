// MediaPipe 478 个关键点索引，左右眼按人自身视角算（镜像画面里是反的）
// 顺序对应 EAR 公式 [外角, 上外, 上内, 内角, 下内, 下外]
export const EAR_RIGHT = [33, 160, 158, 133, 153, 144];
export const EAR_LEFT = [362, 385, 387, 263, 373, 380];

// 内唇三组竖向采样点配一对嘴角水平点，比单点测嘴高抗抖一些
export const MAR_VERTICAL = [
  [13, 14],
  [82, 87],
  [312, 317],
];
export const MAR_HORIZONTAL = [78, 308];

export const FACE_SCALE_PAIR = [33, 263];
export const NOSE_TIP = 1;
export const CHIN = 152;
export const FOREHEAD = 10;

// 468 以后是虹膜细分点，仅在 refineLandmarks 开启时存在
export const IRIS_RIGHT_CENTER = 468;
export const IRIS_LEFT_CENTER = 473;
export const IRIS_RIGHT = [469, 470, 471, 472];
export const IRIS_LEFT = [474, 475, 476, 477];

export const CONTOUR_RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
export const CONTOUR_LEFT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
export const CONTOUR_LIPS_OUTER = [
  61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185,
];
export const CONTOUR_LIPS_INNER = [
  78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191,
];
export const CONTOUR_FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
export const CONTOUR_RIGHT_BROW = [46, 53, 52, 65, 55, 70, 63, 105, 66, 107];
export const CONTOUR_LEFT_BROW = [276, 283, 282, 295, 285, 300, 293, 334, 296, 336];

// 隔两个点取一个画稀疏网格，减少 canvas 绘制量
const sparseBuf = [];
let idx = 0;
while (idx < 468) {
  sparseBuf.push(idx);
  idx += 3;
}
export const MESH_SPARSE = sparseBuf;

export const BLENDSHAPE_KEYS = {
  eyeBlinkLeft: 'eyeBlinkLeft',
  eyeBlinkRight: 'eyeBlinkRight',
  eyeSquintLeft: 'eyeSquintLeft',
  eyeSquintRight: 'eyeSquintRight',
  jawOpen: 'jawOpen',
  mouthPucker: 'mouthPucker',
  browDownLeft: 'browDownLeft',
  browDownRight: 'browDownRight',
  browInnerUp: 'browInnerUp',
};
