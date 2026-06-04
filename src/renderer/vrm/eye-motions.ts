// Eye saccade probability distribution for natural eye movement.
// NOTICE: Ported from @proj-airi/stage-ui-three. The probability table
// models human saccade interval timing — clustered around 200-800ms
// with occasional longer fixations up to 3.6s.

const EYE_SACCADE_INT_STEP = 400;
const EYE_SACCADE_INT_P: [number, number][] = [
  [0.075, 800],
  [0.110, 0],
  [0.125, 0],
  [0.140, 0],
  [0.125, 0],
  [0.050, 0],
  [0.040, 0],
  [0.030, 0],
  [0.020, 0],
  [1.000, 0],
];

// NOTICE: Probabilities are cumulative. Each entry's base ms = previous base + 400.
(function buildCumulative(): void {
  for (let i = 1; i < EYE_SACCADE_INT_P.length; i++) {
    EYE_SACCADE_INT_P[i][0] += EYE_SACCADE_INT_P[i - 1][0];
    EYE_SACCADE_INT_P[i][1] = EYE_SACCADE_INT_P[i - 1][1] + EYE_SACCADE_INT_STEP;
  }
})();

export function randomSaccadeInterval(): number {
  const r = Math.random();
  for (let i = 0; i < EYE_SACCADE_INT_P.length; i++) {
    if (r <= EYE_SACCADE_INT_P[i][0]) {
      return EYE_SACCADE_INT_P[i][1] + Math.random() * EYE_SACCADE_INT_STEP;
    }
  }
  const last = EYE_SACCADE_INT_P[EYE_SACCADE_INT_P.length - 1];
  return last[1] + Math.random() * EYE_SACCADE_INT_STEP;
}
