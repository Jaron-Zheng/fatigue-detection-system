import { dist2, matrixToEuler, normalizeAngle, MedianFilter, clamp } from '../util/math.js';
import {
  EAR_LEFT,
  EAR_RIGHT,
  MAR_VERTICAL,
  MAR_HORIZONTAL,
  FACE_SCALE_PAIR,
  IRIS_LEFT_CENTER,
  IRIS_RIGHT_CENTER,
  NOSE_TIP,
  CHIN,
  FOREHEAD,
} from './landmarks.js';

// 抽单帧特征，几何量和姿态角都走 5 帧中值滤波
export class FeatureExtractor {
  constructor() {
    this.fEarL = new MedianFilter(5);
    this.fEarR = new MedianFilter(5);
    this.fMar = new MedianFilter(5);
    this.fPitch = new MedianFilter(5);
    this.fYaw = new MedianFilter(5);
    this.fRoll = new MedianFilter(5);
    this.prevPitch = null;
    this.prevTs = null;
  }

  reset() {
    this.fEarL.reset();
    this.fEarR.reset();
    this.fMar.reset();
    this.fPitch.reset();
    this.fYaw.reset();
    this.fRoll.reset();
    this.prevPitch = null;
    this.prevTs = null;
  }

  /** @returns {Record<string, any>} */
  extract(result, ts, aspect) {
    const list = result && result.faceLandmarks;
    if (!list || !list.length || !list[0] || list[0].length < 468) {
      // 丢脸直接清滤波器跟上帧 pitch，避免重新抓到脸时跨断档平滑
      this.reset();
      this.prevTs = ts;
      return { ok: false, ts };
    }

    const pts = list[0];
    const rawRight = eyeAspectRatio(pts, EAR_RIGHT, aspect);
    const rawLeft = eyeAspectRatio(pts, EAR_LEFT, aspect);
    const earR = this.fEarR.push(rawRight);
    const earL = this.fEarL.push(rawLeft);

    // 单眼被遮挡算出 NaN 时，退回另一只眼继续跟踪
    const ear =
      Number.isFinite(earL) && Number.isFinite(earR) ? (earL + earR) / 2 : Number.isFinite(earL) ? earL : earR;

    const mar = this.fMar.push(mouthAspectRatio(pts, aspect));
    const pose = headPose(result.facialTransformationMatrixes, pts, aspect);
    const pitch = this.fPitch.push(pose.pitch);
    const yaw = this.fYaw.push(pose.yaw);
    const roll = this.fRoll.push(pose.roll);

    // pitch 角速度 (deg/s)，供点头检测用
    let pitchVel = 0;
    if (this.prevPitch !== null && this.prevTs !== null && ts > this.prevTs) {
      pitchVel = ((pitch - this.prevPitch) * 1000) / (ts - this.prevTs);
    }
    this.prevPitch = pitch;
    this.prevTs = ts;

    const blend = readBlendshapes(result.faceBlendshapes);

    return {
      ok: true,
      ts,
      landmarks: pts,
      ear,
      earL,
      earR,
      earRaw: { l: rawLeft, r: rawRight },
      mar,
      pitch,
      yaw,
      roll,
      pitchVel,
      poseSource: pose.source,
      scale: faceScale(pts, aspect),
      gaze: gazeOffset(pts, aspect),
      blend,
      blinkScore: avg2(blend.eyeBlinkLeft, blend.eyeBlinkRight),
      squintScore: avg2(blend.eyeSquintLeft, blend.eyeSquintRight),
      browDown: avg2(blend.browDownLeft, blend.browDownRight),
      jawOpen: blend.jawOpen,
    };
  }
}

// EAR: (|p2-p6| + |p3-p5|) / (2 * |p1-p4|)
export function eyeAspectRatio(landmarks, ring, aspect) {
  const span = dist2(landmarks[ring[0]], landmarks[ring[3]], aspect);
  if (span < 1e-6) return NaN;
  const v1 = dist2(landmarks[ring[1]], landmarks[ring[5]], aspect);
  const v2 = dist2(landmarks[ring[2]], landmarks[ring[4]], aspect);
  return (v1 + v2) / (2 * span);
}

// MAR: 三段竖向均值 / 嘴宽
export function mouthAspectRatio(landmarks, aspect) {
  const mouthWidth = dist2(landmarks[MAR_HORIZONTAL[0]], landmarks[MAR_HORIZONTAL[1]], aspect);
  if (mouthWidth < 1e-6) return NaN;
  let sum = 0;
  for (const [topIdx, bottomIdx] of MAR_VERTICAL) {
    sum += dist2(landmarks[topIdx], landmarks[bottomIdx], aspect);
  }
  return sum / (MAR_VERTICAL.length * mouthWidth);
}

export function faceScale(landmarks, aspect) {
  return dist2(landmarks[FACE_SCALE_PAIR[0]], landmarks[FACE_SCALE_PAIR[1]], aspect);
}

// 头姿欧拉角，有 4x4 矩阵就优先直接解
export function headPose(matrixes, landmarks, aspect) {
  if (matrixes && matrixes.length && matrixes[0] && matrixes[0].data) {
    const angles = matrixToEuler(matrixes[0].data);
    return {
      pitch: normalizeAngle(angles.pitch),
      yaw: normalizeAngle(angles.yaw),
      roll: normalizeAngle(angles.roll),
      source: 'matrix',
    };
  }
  // 无矩阵时退化到鼻/额/下巴三点估算，x 乘 aspect 修正宽高比
  const nose = landmarks[NOSE_TIP];
  const chin = landmarks[CHIN];
  const forehead = landmarks[FOREHEAD];
  const faceHeight = dist2(forehead, chin, aspect) || 1e-6;
  const leftCorner = landmarks[FACE_SCALE_PAIR[0]];
  const rightCorner = landmarks[FACE_SCALE_PAIR[1]];
  const midX = (leftCorner.x + rightCorner.x) / 2;
  const midY = (forehead.y + chin.y) / 2;
  const yaw = clamp(((nose.x - midX) * aspect) / faceHeight, -1, 1) * 90;
  const pitch = clamp((nose.y - midY) / faceHeight, -1, 1) * 90;
  const roll = (Math.atan2(rightCorner.y - leftCorner.y, (rightCorner.x - leftCorner.x) * aspect) * 180) / Math.PI;
  return { pitch, yaw, roll, source: 'geometry' };
}

// 虹膜中心偏离眼眶中点的比例（按眼宽归一）
export function gazeOffset(landmarks, aspect) {
  if (landmarks.length <= IRIS_LEFT_CENTER) return { h: NaN, v: NaN };
  const irisR = landmarks[IRIS_RIGHT_CENTER];
  const irisL = landmarks[IRIS_LEFT_CENTER];
  const r0 = landmarks[33];
  const r1 = landmarks[133];
  const l0 = landmarks[362];
  const l1 = landmarks[263];
  const widthR = dist2(r0, r1, aspect) || 1e-6;
  const widthL = dist2(l0, l1, aspect) || 1e-6;
  const h = (((irisR.x - (r0.x + r1.x) / 2) * aspect) / widthR + ((irisL.x - (l0.x + l1.x) / 2) * aspect) / widthL) / 2;
  const v = ((irisR.y - (r0.y + r1.y) / 2) / widthR + (irisL.y - (l0.y + l1.y) / 2) / widthL) / 2;
  return { h, v };
}

// 从 52 项 blendshape 里筛出用到的几项
export function readBlendshapes(blendshapes) {
  const map = {
    eyeBlinkLeft: NaN,
    eyeBlinkRight: NaN,
    eyeSquintLeft: NaN,
    eyeSquintRight: NaN,
    jawOpen: NaN,
    mouthPucker: NaN,
    browDownLeft: NaN,
    browDownRight: NaN,
    browInnerUp: NaN,
  };
  if (!blendshapes || !blendshapes.length || !blendshapes[0].categories) return map;
  const items = blendshapes[0].categories;
  for (const item of items) {
    if (item.categoryName in map) map[item.categoryName] = item.score;
  }
  return map;
}

function avg2(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return (a + b) / 2;
}
