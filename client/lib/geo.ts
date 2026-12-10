export type Box = [west: number, south: number, east: number, north: number];

export function inBox(lon: number, lat: number, [w, s, e, n]: Box): boolean {
  if (lat < s || lat > n) return false;
  // Boxes that cross the antimeridian have west > east.
  return w <= e ? lon >= w && lon <= e : lon >= w || lon <= e;
}

export function isBox(v: unknown): v is Box {
  return (
    Array.isArray(v) &&
    v.length === 4 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    v[1] >= -90 &&
    v[3] <= 90 &&
    v[1] < v[3]
  );
}

export function boxPolygon([w, s, e, n]: Box): [number, number][][] {
  return [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ];
}

export function boxArea([w, s, e, n]: Box): number {
  return Math.abs(e - w) * Math.abs(n - s);
}
