export const METERS_TO_FEET = 3.280839895013123;
export const FEET_TO_METERS = 1 / METERS_TO_FEET;

export function metersToFeet(value) {
  return Number(value) * METERS_TO_FEET;
}

export function feetToMeters(value) {
  return Number(value) * FEET_TO_METERS;
}
