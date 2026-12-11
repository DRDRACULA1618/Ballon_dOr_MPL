import { normalizePersonName } from "./identity.js";

export const BALLON_DOR = "C11";
export const POINTS = Object.freeze([10, 3, 1]);

export function validTrio(choices, nominees) {
  return Array.isArray(choices) && choices.length === POINTS.length
    && new Set(choices).size === POINTS.length
    && choices.every(id => nominees.some(nominee => nominee.id === id));
}

// Keep withdrawn nominations available for historical tallies and the team roster.
export function currentNominations(categories) {
  return categories.map(category => category.id === BALLON_DOR ? {
    ...category,
    nominees: category.nominees.filter(nominee => normalizePersonName(nominee.name) !== 'jojo'),
  } : category);
}
