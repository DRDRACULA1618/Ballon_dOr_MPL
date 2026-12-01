export const BALLON_DOR = "C11";
export const POINTS = Object.freeze([10, 5, 1]);

export function validTrio(choices, nominees) {
  return Array.isArray(choices) && choices.length === POINTS.length
    && new Set(choices).size === POINTS.length
    && choices.every(id => nominees.some(nominee => nominee.id === id));
}
