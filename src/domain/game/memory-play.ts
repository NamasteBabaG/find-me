export type Player = 0 | 1;
export type MemoryRound = {
  player: Player;
  picks: number[];
  won: [string[], string[]];
};
export function startMemory(): MemoryRound {
  return { player: 0, picks: [], won: [[], []] };
}

export function revealCard(state: MemoryRound, order: string[], index: number): MemoryRound {
  const id = order[index];
  if (!id || state.picks.length >= 2 || state.picks.includes(index) || state.won.some((side) => side.includes(id)))
    return state;
  return { ...state, picks: [...state.picks, index] };
}

/** The original deal is never compacted. A pair scores one point and keeps the turn. */
export function settleCards(state: MemoryRound, order: string[], two: boolean): MemoryRound {
  if (state.picks.length !== 2) return state;
  const [a, b] = state.picks;
  const id = order[a!];
  if (!id || id !== order[b!]) {
    return { ...state, player: two && state.player === 0 ? 1 : 0, picks: [] };
  }
  const won: MemoryRound["won"] = [...state.won];
  won[state.player] = [id, ...won[state.player]];
  return { ...state, picks: [], won };
}
