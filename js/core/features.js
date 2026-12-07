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

// 单帧特征提取，几何量与姿态角统一过 5 帧中值滤波去抖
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
    const faces = result && result.faceLandmarks;
    if (!faces || !faces.length || !faces[0] || faces[0].length < 468) {
      // 丢脸就把滤波器和上一帧角度清掉，防止重捕获时把断档前后混在一起平滑
      this.reset();
      this.prevTs = ts;
      return { ok: false, ts };
    }

    const lm = faces[0];
    const rawR = eyeAspectRatio(lm, EAR_RIGHT, aspect);
    const rawL = eyeAspectRatio(lm, EAR_LEFT, aspect);
    const earR = this.fEarR.push(rawR);
    const earL = this.fEarL.push(rawL);

    let ear;
    if (Number.isFinite(earL) && Number.isFinite(earR)) {
      ear = (earL + earR) / 2;
    } else {
      ear = Number.isFinite(earL) ? earL : earR;
    }

    const mar = this.fMar.push(mouthAspectRatio(lm, aspect));
    const hp = headPose(result.facialTransformationMatrixes, lm, aspect);
    const pitch = this.fPitch.push(hp.pitch);
    const yaw = this.fYaw.push(hp.yaw);
    const roll = this.fRoll.push(hp.roll);

    // 俯仰角速度（度/秒），后面用来判点头
    let pitchVel = 0;
    if (this.prevPitch !== null && this.prevTs !== null && ts > this.prevTs) {
      pitchVel = ((pitch - this.prevPitch) * 1000) / (ts - this.prevTs);
    }
    this.prevPitch = pitch;
    this.prevTs = ts;

    const bs = readBlendshapes(result.faceBlendshapes);

    return {
      ok: true,
      ts,
      landmarks: lm,
      ear,
      earL,
      earR,
      earRaw: { l: rawL, r: rawR },
      mar,
      pitch,
      yaw,
      roll,
      pitchVel,
      poseSource: hp.source,
      scale: faceScale(lm, aspect),
      gaze: gazeOffset(lm, aspect),
      blend: bs,
      blinkScore: avg2(bs.eyeBlinkLeft, bs.eyeBlinkRight),
      squintScore: avg2(bs.eyeSquintLeft, bs.eyeSquintRight),
      browDown: avg2(bs.browDownLeft, bs.browDownRight),
      jawOpen: bs.jawOpen,
    };
  }
}

// 眼睛纵横比 EAR = (|p2-p6| + |p3-p5|) / (2 * |p1-p4|)
export function eyeAspectRatio(lm, ring, aspect) {
  const w = dist2(lm[ring[0]], lm[ring[3]], aspect);
  if (w < 1e-6) return NaN;
  return (dist2(lm[ring[1]], lm[ring[5]], aspect) + dist2(lm[ring[2]], lm[ring[4]], aspect)) / (2 * w);
}

// 嘴部纵横比 MAR：三条纵向距离均值除以嘴宽
export function mouthAspectRatio(lm, aspect) {
  const w = dist2(lm[MAR_HORIZONTAL[0]], lm[MAR_HORIZONTAL[1]], aspect);
  if (w < 1e-6) return NaN;
  let sum = 0;
  for (let i = 0; i < MAR_VERTICAL.length; i++) {
    const pair = MAR_VERTICAL[i];
    sum += dist2(lm[pair[0]], lm[pair[1]], aspect);
  }
  return sum / (MAR_VERTICAL.length * w);
}

export function faceScale(lm, aspect) {
  return dist2(lm[FACE_SCALE_PAIR[0]], lm[FACE_SCALE_PAIR[1]], aspect);
}

// 头部欧拉角（pitch 俯仰 / yaw 偏航 / roll 滚转），优先直接拆 4x4 变换矩阵
export function headPose(matrixes, lm, aspect) {
  if (matrixes && matrixes.length && matrixes[0] && matrixes[0].data) {
    const e = matrixToEuler(matrixes[0].data);
    return {
      pitch: normalizeAngle(e.pitch),
      yaw: normalizeAngle(e.yaw),
      roll: normalizeAngle(e.roll),
      source: 'matrix',
    };
  }
  // 没给变换矩阵就拿鼻尖/下巴/额头三点粗算，x 轴乘 aspect 补回宽高比畸变
  const nose = lm[NOSE_TIP];
  const chin = lm[CHIN];
  const fore = lm[FOREHEAD];
  const h = dist2(fore, chin, aspect) || 1e-6;
  const p0 = lm[FACE_SCALE_PAIR[0]];
  const p1 = lm[FACE_SCALE_PAIR[1]];
  const cx = (p0.x + p1.x) / 2;
  const cy = (fore.y + chin.y) / 2;
  const yaw = clamp(((nose.x - cx) * aspect) / h, -1, 1) * 90;
  const pitch = clamp((nose.y - cy) / h, -1, 1) * 90;
  const roll = (Math.atan2(p1.y - p0.y, (p1.x - p0.x) * aspect) * 180) / Math.PI;
  return { pitch, yaw, roll, source: 'geometry' };
}

// 虹膜中心相对眼眶中点的偏移（按眼宽归一化）
export function gazeOffset(lm, aspect) {
  if (lm.length <= IRIS_LEFT_CENTER) return { h: NaN, v: NaN };
  const ri = lm[IRIS_RIGHT_CENTER];
  const li = lm[IRIS_LEFT_CENTER];
  const r0 = lm[33];
  const r1 = lm[133];
  const l0 = lm[362];
  const l1 = lm[263];
  const rw = dist2(r0, r1, aspect) || 1e-6;
  const lw = dist2(l0, l1, aspect) || 1e-6;
  const h =
    (((ri.x - (r0.x + r1.x) / 2) * aspect) / rw + ((li.x - (l0.x + l1.x) / 2) * aspect) / lw) / 2;
  const v = ((ri.y - (r0.y + r1.y) / 2) / rw + (li.y - (l0.y + l1.y) / 2) / lw) / 2;
  return { h, v };
}

// 从 MediaPipe 52 项表情系数里挑出闭眼、张嘴、皱眉几项
export function readBlendshapes(blendshapes) {
  const out = {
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
  if (!blendshapes || !blendshapes.length || !blendshapes[0].categories) return out;
  const cats = blendshapes[0].categories;
  for (let i = 0; i < cats.length; i++) {
    const c = cats[i];
    if (c.categoryName in out) out[c.categoryName] = c.score;
  }
  return out;
}

function avg2(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : NaN;
}
