const MAX_COLORS = 127;
const BIN_COUNT = 32 * 32 * 32;
const MAX_EXACT_COLORS = 65_536;

type Color = [number, number, number];
type Box = { bins: number[]; axis: number; score: number };

function colorAt(rgba: Uint8ClampedArray, offset: number): number {
  const alpha = rgba[offset + 3];
  if (alpha === 255) return (rgba[offset] << 16) | (rgba[offset + 1] << 8) | rgba[offset + 2];
  const blend = (value: number) => Math.round((value * alpha + 255 * (255 - alpha)) / 255);
  return (blend(rgba[offset]) << 16) | (blend(rgba[offset + 1]) << 8) | blend(rgba[offset + 2]);
}

function binOf(color: number): number {
  return ((color >> 19) << 10) | (((color >> 11) & 31) << 5) | ((color >> 3) & 31);
}

export function makeKapPalette(rgba: Uint8ClampedArray): { colors: Color[]; indexAt: (offset: number) => number } {
  let counts = new Float64Array(BIN_COUNT);
  let totals = [new Float64Array(BIN_COUNT), new Float64Array(BIN_COUNT), new Float64Array(BIN_COUNT)];
  let distinct: Map<number, number> | undefined = new Map();
  for (let offset = 0; offset < rgba.length; offset += 4) {
    const color = colorAt(rgba, offset);
    if (distinct) {
      const count = distinct.get(color);
      if (count !== undefined) distinct.set(color, count + 1);
      else if (distinct.size < MAX_EXACT_COLORS) distinct.set(color, 1);
      else distinct = undefined;
    }
    const bin = binOf(color);
    counts[bin]++;
    totals[0][bin] += color >> 16;
    totals[1][bin] += (color >> 8) & 255;
    totals[2][bin] += color & 255;
  }
  if (distinct && distinct.size <= MAX_COLORS) {
    const indices = new Map([...distinct.keys()].map((color, index) => [color, index + 1]));
    const colors: Color[] = [...indices.keys()].map((color) => [color >> 16, (color >> 8) & 255, color & 255]);
    return { colors, indexAt: (offset) => indices.get(colorAt(rgba, offset))! };
  }

  let colorBins: Map<number, number> | undefined;
  if (distinct) {
    colorBins = new Map();
    counts = new Float64Array(distinct.size);
    totals = [new Float64Array(distinct.size), new Float64Array(distinct.size), new Float64Array(distinct.size)];
    for (const [color, count] of distinct) {
      const bin = colorBins.size;
      colorBins.set(color, bin);
      counts[bin] = count;
      totals[0][bin] = (color >> 16) * count;
      totals[1][bin] = ((color >> 8) & 255) * count;
      totals[2][bin] = (color & 255) * count;
    }
  }
  const makeBox = (bins: number[]): Box => {
    let count = 0;
    const sum = [0, 0, 0];
    const squares = [0, 0, 0];
    for (const bin of bins) {
      const n = counts[bin];
      count += n;
      for (let axis = 0; axis < 3; axis++) {
        const total = totals[axis][bin];
        sum[axis] += total;
        squares[axis] += total * total / n;
      }
    }
    const variance = sum.map((value, axis) => Math.max(0, squares[axis] - value * value / count));
    const axis = variance.indexOf(Math.max(...variance));
    return { bins, axis, score: bins.length > 1 ? variance[axis] : -1 };
  };
  const used = Array.from({ length: counts.length }, (_, index) => index).filter((index) => counts[index] > 0);
  const boxes = [makeBox(used)];
  while (boxes.length < MAX_COLORS) {
    let selected = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].score >= 0 && (selected < 0 || boxes[i].score > boxes[selected].score)) selected = i;
    }
    if (selected < 0) break;
    const { bins, axis } = boxes[selected];
    bins.sort((a, b) => totals[axis][a] / counts[a] - totals[axis][b] / counts[b]);
    const half = bins.reduce((total, bin) => total + counts[bin], 0) / 2;
    let sum = 0;
    let split = 0;
    while (split < bins.length - 1 && sum < half) sum += counts[bins[split++]];
    boxes.splice(selected, 1, makeBox(bins.slice(0, split)), makeBox(bins.slice(split)));
  }
  const colors: Color[] = boxes.map(({ bins }) => {
    const count = bins.reduce((sum, bin) => sum + counts[bin], 0);
    const average = (axis: number) => Math.round(bins.reduce((sum, bin) => sum + totals[axis][bin], 0) / count);
    return [average(0), average(1), average(2)];
  });
  const lookup = new Uint8Array(counts.length);
  for (const bin of used) {
    const r = totals[0][bin] / counts[bin];
    const g = totals[1][bin] / counts[bin];
    const b = totals[2][bin] / counts[bin];
    let best = Infinity;
    for (let i = 0; i < colors.length; i++) {
      const [red, green, blue] = colors[i];
      const distance = (red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2;
      if (distance < best) { best = distance; lookup[bin] = i + 1; }
    }
  }
  const bins = colorBins;
  return { colors, indexAt: (offset) => {
    const color = colorAt(rgba, offset);
    return lookup[bins ? bins.get(color)! : binOf(color)];
  } };
}
