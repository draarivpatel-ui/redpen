function round3(value) {
  return Math.round(value * 1000) / 1000;
}

export function radarAngle(index, count) {
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 3 || index < 0 || index >= count) {
    throw new Error('radarAngle requires an index inside a category count of at least three');
  }
  return (-Math.PI / 2) + ((Math.PI * 2 * index) / count);
}

export function radarPoint(centerX, centerY, radius, index, count) {
  const angle = radarAngle(index, count);
  return Object.freeze({
    x: round3(centerX + (radius * Math.cos(angle))),
    y: round3(centerY + (radius * Math.sin(angle)))
  });
}

export function clampRadarValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

export function radarPolygonPoints(values, centerX, centerY, radius) {
  if (!Array.isArray(values) || values.length < 3) throw new Error('radarPolygonPoints requires at least three values');
  return values.map((value, index) => {
    const point = radarPoint(centerX, centerY, radius * clampRadarValue(value), index, values.length);
    return `${point.x},${point.y}`;
  }).join(' ');
}

export function radarRingPoints(count, centerX, centerY, radius) {
  if (!Number.isInteger(count) || count < 3) throw new Error('radarRingPoints requires a category count of at least three');
  return Array.from({ length: count }, (_, index) => {
    const point = radarPoint(centerX, centerY, radius, index, count);
    return `${point.x},${point.y}`;
  }).join(' ');
}

export function radarAxisLines(count, centerX, centerY, radius) {
  return Array.from({ length: count }, (_, index) => {
    const end = radarPoint(centerX, centerY, radius, index, count);
    return Object.freeze({ x1: round3(centerX), y1: round3(centerY), x2: end.x, y2: end.y });
  });
}

export function blindSpotSummary(spots) {
  const tested = (spots || []).filter((spot) => !spot.untested);
  if (!tested.length) return 'No catch rate is measured yet. Catch rates appear as cases are revealed.';
  const weakest = tested.slice().sort((a, b) => a.catchRate - b.catchRate)[0];
  const strongest = tested.slice().sort((a, b) => b.catchRate - a.catchRate)[0];
  // A single measured category, or several that share one rate, has no weakest and strongest pair.
  if (strongest.catchRate === weakest.catchRate) {
    if (tested.length === 1) return `${weakest.name} is the only measured category so far, at ${weakest.catchPercent} percent.`;
    return `All ${tested.length} measured categories are tied at ${weakest.catchPercent} percent.`;
  }
  return `${weakest.name} is the weakest measured category at ${weakest.catchPercent} percent. ${strongest.name} is strongest at ${strongest.catchPercent} percent.`;
}
