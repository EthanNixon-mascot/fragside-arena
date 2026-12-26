/**
 * Match format: MR12 — first to 13 round wins, sides switch after round 12.
 * Tied 12–12 → MR3 overtime: first to 4 overtime round wins, sides switch after 3 overtime
 * rounds; if an overtime ends 3–3 another overtime starts. A match can never end in a draw.
 */
export interface MatchFormat {
  regulationHalf: number; // 12
  overtimeHalf: number; // 3
  roundTime: number; // s
  freezeTime: number; // s
  roundEndTime: number; // s (post-round delay)
}

export const DEFAULT_FORMAT: MatchFormat = {
  regulationHalf: 12,
  overtimeHalf: 3,
  roundTime: 60,
  freezeTime: 5,
  roundEndTime: 3,
};

export type TeamIndex = 0 | 1;

export interface RoundResultInfo {
  matchOver: boolean;
  winner: TeamIndex | null;
  /** True if teams swap spawn sides before the next round. */
  sidesSwitched: boolean;
  /** True if the next round starts a new overtime period. */
  overtimeStarted: boolean;
}

export class MatchScore {
  readonly score: [number, number] = [0, 0];
  /** Spawn side of team 0 (team 1 is the opposite). */
  team0Side: 0 | 1 = 0;
  /** 1-based number of the round about to be / being played. */
  round = 1;
  /** 0 = regulation, 1.. = overtime period index. */
  overtime = 0;
  winner: TeamIndex | null = null;
  private readonly format: MatchFormat;

  constructor(format: MatchFormat = DEFAULT_FORMAT) {
    this.format = format;
  }

  get winsNeeded(): number {
    const f = this.format;
    return f.regulationHalf + this.overtime * f.overtimeHalf + 1;
  }

  sideOf(team: TeamIndex): 0 | 1 {
    return (team === 0 ? this.team0Side : 1 - this.team0Side) as 0 | 1;
  }

  /** Records a round win and advances halves/overtime. */
  recordRound(winner: TeamIndex): RoundResultInfo {
    if (this.winner !== null) throw new Error('match already over');
    const f = this.format;
    this.score[winner]++;
    const played = this.score[0] + this.score[1];
    const info: RoundResultInfo = { matchOver: false, winner: null, sidesSwitched: false, overtimeStarted: false };

    if (this.score[winner] >= this.winsNeeded) {
      this.winner = winner;
      info.matchOver = true;
      info.winner = winner;
      return info;
    }

    const regulationTotal = f.regulationHalf * 2;
    if (played < regulationTotal) {
      if (played === f.regulationHalf) info.sidesSwitched = true;
    } else {
      // Overtime bookkeeping
      const otTotal = f.overtimeHalf * 2;
      const intoOt = played - regulationTotal;
      if (intoOt % otTotal === 0) {
        // regulation just ended tied, or an overtime period ended tied → new overtime
        this.overtime++;
        info.overtimeStarted = true;
      } else if (intoOt % otTotal === f.overtimeHalf) {
        info.sidesSwitched = true;
      }
    }
    if (info.sidesSwitched) this.team0Side = (1 - this.team0Side) as 0 | 1;
    this.round = played + 1;
    return info;
  }
}

export interface TimeoutState {
  alive: [number, number];
  hp: [number, number];
  damage: [number, number];
  /** Team that dealt the first damage of the round, if any. */
  firstDamage: TeamIndex | null;
}

/**
 * Round decision when the 60 s timer expires: more players alive → more total HP → more damage
 * dealt → first damage. Returns null when nothing separates the teams (no shots fired at all):
 * the round is replayed so a round can never be drawn either.
 */
export function decideTimeout(s: TimeoutState): TeamIndex | null {
  if (s.alive[0] !== s.alive[1]) return s.alive[0] > s.alive[1] ? 0 : 1;
  if (s.hp[0] !== s.hp[1]) return s.hp[0] > s.hp[1] ? 0 : 1;
  if (s.damage[0] !== s.damage[1]) return s.damage[0] > s.damage[1] ? 0 : 1;
  return s.firstDamage;
}
